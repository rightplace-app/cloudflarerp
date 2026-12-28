// The DNS records of one zone, edited like a spreadsheet. Nothing typed here reaches Cloudflare: changes
// are kept beside the records until the person has read them in the review and sends them in one call.

import { useCallback, useMemo, useState } from "react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { Button, Modal, Textarea } from "@rightplace/ui";
import { ClipboardPaste, History, Trash2, Undo2, Waypoints } from "lucide-react";
import { CfDetails, CfFacts, CfSection, DeleteButton, EditButton } from "../../cloudflare/components/CfDrawer.js";
import { CfRecordsView } from "../../cloudflare/components/CfRecordsView.js";
import { DASH, formatDate, pickColumn, textColumn } from "../../cloudflare/components/columns.js";
import type { CfList } from "../../cloudflare/components/useCfData.js";
import type { CfMethods } from "../../cloudflare/components/useCfMethods.js";
import { useDnsDraft, type SentChanges } from "../../cloudflare/components/useDnsDraft.js";
import type { DraftGuard } from "../../cloudflare/components/useDraftGuard.js";
import {
  RECORD_TYPES, add, changesOf, conflicts, dataOf, edit, fieldsOf, fullName, readPasted, rebase, remove, restore, reviewLines, rowsOf, ttlOf, undoOf,
  type DnsField, type DnsFields, type DnsRow, type ReviewLine,
} from "../../cloudflare/lib/dnsDraft.js";
import { cfErrorMessage } from "../../cloudflare/lib/formatError.js";
import type { CfDnsRecord, CfZone } from "../../cloudflare/lib/types.js";
import DnsRecordForm, { type DnsRecordFormInput } from "./DnsRecordForm.js";

const DNS = "@rightplace/cloudflare-dns";
const BEM = "comp-cloudflare-dns";
const PROXIED = "proxied";
const DNS_ONLY = "DNS only";

const proxyLabel = (r: Pick<CfDnsRecord, "proxied">) => (r.proxied ? PROXIED : DNS_ONLY);
const ttlLabel = (ttl: number) => (ttl === 1 ? "auto" : String(ttl));
const changesWord = (n: number) => `${n} ${n === 1 ? "change" : "changes"}`;
const STATE_WORDS = { same: null, edited: "Edited", new: "New", deleted: "Deleted" } as const;

/** What was typed or pasted into a cell, as the field's value. What makes no sense stays and is named in the review. */
function valueOf(field: DnsField, value: unknown, zone: string): Partial<DnsFields> {
  const text = String(value ?? "").trim();
  switch (field) {
    case "name": return { name: text && fullName(text, zone) };
    case "type": return { type: text.toUpperCase() };
    case "proxied": return { proxied: /^(proxied|true|yes|on)$/i.test(text) };
    case "ttl": return { ttl: ttlOf(text) ?? -1 };
    case "priority": return { priority: text === "" ? undefined : /^\d+$/.test(text) ? Number(text) : -1 };
    case "comment": return { comment: text };
    case "content": return { content: text };
  }
}

/** The form gives SRV and CAA in parts; a row holds them as Cloudflare writes them. */
function fieldsOfForm({ data, ...input }: DnsRecordFormInput, zone: string): DnsFields {
  const name = fullName(input.name, zone);
  if (!data) return { ...input, content: input.content ?? "", name };
  return input.type === "SRV"
    ? { ...input, name, content: `${data.weight} ${data.port} ${data.target}`, priority: Number(data.priority) }
    : { ...input, name, content: `${data.flags} ${data.tag} "${data.value}"` };
}

export function DnsRecords({ ctx, resourceId, call, zone, records, busy, runAction, guard, clearError }: {
  ctx: AppletCtx;
  resourceId: string;
  call: CfMethods["call"];
  zone: CfZone;
  records: CfList<CfDnsRecord>;
  busy: boolean;
  runAction: (fn: () => Promise<void>) => Promise<void>;
  guard: DraftGuard;
  clearError: () => void;
}) {
  const pending = useDnsDraft(ctx, zone.id);
  const { draft, update, count, current } = pending;
  const [open, setOpen] = useState<"review" | "paste" | "sent" | null>(null);
  const [resetKey, setResetKey] = useState(0);

  const rows = useMemo(() => rowsOf(records.rows, draft, zone.name), [records.rows, draft, zone.name]);
  const list = useMemo<CfList<DnsRow>>(() => ({ ...records, rows, ready: records.ready && pending.ready, replace: () => {} }), [records, rows, pending.ready]);
  const recordOf = useCallback((id: string) => records.rows.find((r) => r.id === id), [records.rows]);

  const onEdit = useCallback((changes: Array<{ id: string; field: string; value: unknown }>) => {
    update((now) => changes.reduce((next, { id, field, value }) => {
      // Cloudflare does not turn a record into another type: only a new row chooses one.
      if (field === "type" && !id.startsWith("new:")) return next;
      return edit(next, { id }, valueOf(field as DnsField, value, zone.name), recordOf(id));
    }, now));
    // The table shows our rows again, not the text as it was typed.
    setResetKey((n) => n + 1);
  }, [update, recordOf, zone.name]);

  const columns = useMemo(() => {
    const marked = (field: DnsField, show: (row: DnsRow) => string) => ({ row }: { row: DnsRow }) => {
      const text = show(row);
      if (!row.changed.includes(field)) return text || <span className="opacity-70">{DASH}</span>;
      const base = draft.edits[row.id]?.base;
      return <span className={`${BEM}__edited rounded bg-amber-500/20 px-1`} title={base && `Now at Cloudflare: ${show({ ...row, ...fieldsOf(base) }) || "nothing"}`}>{text || DASH}</span>;
    };
    return [
      textColumn<DnsRow>("name", "Name", (r) => r.name, { width: 260, minWidth: 160, cell: marked("name", (r) => r.name) }),
      pickColumn("type", "Type", rows, (r) => r.type, { width: 90, editType: "select", editOptions: RECORD_TYPES }),
      textColumn<DnsRow>("content", "Content", (r) => r.content, { width: 300, cell: marked("content", (r) => r.content) }),
      pickColumn("proxied", "Proxy", rows, proxyLabel, { width: 110, editType: "select", editOptions: [PROXIED, DNS_ONLY], cell: marked("proxied", proxyLabel) }),
      textColumn<DnsRow>("ttl", "TTL", (r) => ttlLabel(r.ttl), { width: 90, cell: marked("ttl", (r) => (r.ttl < 0 ? "?" : ttlLabel(r.ttl))) }),
      textColumn<DnsRow>("priority", "Priority", (r) => r.priority?.toString(), { width: 110, cell: marked("priority", (r) => r.priority?.toString() ?? "") }),
      textColumn<DnsRow>("comment", "Comment", (r) => r.comment, { width: 180, cell: marked("comment", (r) => r.comment ?? "") }),
      pickColumn("state", "Change", rows, (r) => STATE_WORDS[r.state], {
        width: 200, editable: false,
        cell: ({ row }) => (row.problems.length
          ? <span className={`${BEM}__problem text-destructive`} title={row.problems.join("\n")}>{row.problems[0]}</span>
          : STATE_WORDS[row.state] ?? ""),
      }),
    ].map((column) => ({ ...column, fillBehavior: "copy" as const })); // an address is copied down, never counted up
  }, [rows, draft]);

  const lines = useMemo(() => reviewLines(rows, draft, zone.name), [rows, draft, zone.name]);
  const wrong = rows.filter((row) => row.problems.length > 0).length;

  const send = async () => {
    const sending = current();
    const fresh = (await call<CfDnsRecord[]>(`${DNS}.listDnsRecords`, { zoneId: zone.id })) ?? [];
    const moved = conflicts(sending, fresh).length;
    if (moved) {
      update((now) => rebase(now, fresh));
      await records.reload();
      throw new Error(`${moved === 1 ? "A record was" : `${moved} records were`} changed at Cloudflare since. Nothing was sent. The list below is up to date now: read it again, then send.`);
    }
    const { deletes, patches, posts } = changesOf(sending, zone.name);
    const done = await call<{ posts?: CfDnsRecord[]; patches?: CfDnsRecord[] } | null>(`${DNS}.changeDnsRecords`, {
      zoneId: zone.id, ...(deletes.length && { deletes }), ...(patches.length && { patches }), ...(posts.length && { posts }),
    });
    pending.markSent(lines.map((line) => (line.kind === "change" ? line.text : `${line.kind === "add" ? "Added" : "Deleted"} ${line.text}`)), undoOf(sending, done ?? {}));
    setResetKey((n) => n + 1);
    setOpen(null);
    await records.reload();
  };

  const change = (next: Parameters<typeof update>[0]) => { update(next); setResetKey((n) => n + 1); };

  return (
    <>
      <CfRecordsView<DnsRow>
        ctx={ctx}
        bem={`${BEM}__records`}
        rpType="cloudflare.dns-record"
        resourceId={resourceId}
        storageKey={`table:records:${zone.id}`}
        viewLabel="All records"
        icon={Waypoints}
        list={list}
        rowKey="id"
        rowLabel={(r) => `${r.type} ${r.name}`}
        columns={columns}
        emptyText="No DNS records in this zone."
        busy={busy}
        runAction={runAction}
        draft={guard}
        clearError={clearError}
        onRefresh={() => void records.reload()}
        editing={{ onEdit, resetKey }}
        rowClass={(r) => (r.state === "deleted" ? "line-through opacity-70" : r.state === "new" ? "bg-emerald-500/10" : "")}
        rowAction={{
          of: (r) => (r.state === "same" ? { label: "Delete", icon: Trash2 } : { label: "Take back", icon: Undo2 }),
          run: (r) => change((now) => (r.state === "same" ? remove(now, r.id, recordOf(r.id)) : restore(now, r.id))),
        }}
        tools={
          <>
            {pending.sent.length > 0 && (
              <Button size="sm" variant="outline" className={`${BEM}__sent gap-1.5`} onClick={() => setOpen("sent")}><History size={14} /> Sent</Button>
            )}
            <Button size="sm" variant="outline" className={`${BEM}__paste gap-1.5`} onClick={() => setOpen("paste")}><ClipboardPaste size={14} /> Paste records</Button>
          </>
        }
        bar={count > 0 && (
          <div role="status" className={`${BEM}__pending flex shrink-0 flex-wrap items-center gap-2 border-b-[0.5px] border-header-border bg-amber-500/10 px-3 py-1.5`}>
            <span className="font-medium">{changesWord(count)} not sent yet</span>
            <span className="opacity-70">{pending.notKept ? "They could not be kept on this computer: send them before you leave this page." : "Nothing has changed at Cloudflare."}</span>
            <div className="flex-1" />
            <Button size="sm" variant="outline" className={`${BEM}__discard`} disabled={busy} onClick={() => change(() => ({ edits: {}, added: [], deleted: {} }))}>Discard</Button>
            <Button size="sm" className={`${BEM}__review`} disabled={busy} onClick={() => setOpen("review")}>Review and send</Button>
          </div>
        )}
        add={{
          label: "Add record",
          title: "Add DNS record",
          render: (done) => <DnsRecordForm draft={guard} onDone={done} onSubmit={async (input) => change((now) => add(now, [fieldsOfForm(input, zone.name)]))} />,
        }}
        renderDetail={(r) => (
          <RecordDetail
            row={r}
            busy={busy}
            guard={guard}
            onKeep={(input) => change((now) => edit(now, r, fieldsOfForm(input, zone.name), recordOf(r.id)))}
            onDelete={() => change((now) => remove(now, r.id, recordOf(r.id)))}
            onTakeBack={() => change((now) => restore(now, r.id))}
          />
        )}
      />
      {open === "review" && <ReviewModal lines={lines} count={count} wrong={wrong} zone={zone.name} onSend={send} onClose={() => setOpen(null)} />}
      {open === "paste" && <PasteModal onAdd={(given) => { change((now) => add(now, given.map((f) => ({ ...f, name: fullName(f.name, zone.name) })))); setOpen(null); }} onClose={() => setOpen(null)} />}
      {open === "sent" && (
        <SentModal sent={pending.sent} blocked={count > 0} onClose={() => setOpen(null)} onUndo={(one) => { pending.takeBack(one); setResetKey((n) => n + 1); setOpen("review"); }} />
      )}
    </>
  );
}

const KIND_WORDS = { delete: "Delete", change: "Change", add: "Add" } as const;
const KIND_TONES = { delete: "text-destructive", change: "text-amber-600", add: "text-emerald-600" } as const;

function ReviewModal({ lines, count, wrong, zone, onSend, onClose }: {
  lines: ReviewLine[]; count: number; wrong: number; zone: string; onSend: () => Promise<void>; onClose: () => void;
}) {
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    setSending(true);
    setError(null);
    try { await onSend(); } catch (e) { setError(cfErrorMessage(e)); setSending(false); }
  };
  const deletes = lines.some((line) => line.kind === "delete");
  return (
    <Modal open onClose={sending ? () => {} : onClose} size="lg" className="comp-cloudflare-dns-review">
      <Modal.Header>Review {changesWord(count)} to {zone}</Modal.Header>
      <Modal.Body>
        <ul className="comp-cloudflare-dns-review__lines max-h-[50vh] space-y-2 overflow-y-auto">
          {lines.map((line, i) => (
            <li key={`${line.id}:${i}`} className="comp-cloudflare-dns-review__line flex gap-3">
              <span className={`w-16 shrink-0 font-medium ${KIND_TONES[line.kind]}`}>{KIND_WORDS[line.kind]}</span>
              <span className="min-w-0 select-text break-words">
                {line.text}
                {line.problems.map((problem) => <span key={problem} className="comp-cloudflare-dns-review__problem block text-destructive">{problem}</span>)}
              </span>
            </li>
          ))}
        </ul>
        <p className="mt-4 opacity-70">
          {deletes ? "This can break live traffic. " : ""}Cloudflare makes all of these changes or none. You can take them back later under Sent.
        </p>
        {wrong > 0 && <p role="alert" className="mt-2 text-destructive">{wrong === 1 ? "One record needs" : `${wrong} records need`} a correction before you can send.</p>}
        {error && <p role="alert" className="comp-cloudflare-dns-review__error mt-2 break-words rounded-md bg-destructive/10 px-3 py-2 text-destructive">{error}</p>}
      </Modal.Body>
      <Modal.Footer>
        <Button variant="outline" size="lg" className="flex-1" onClick={onClose} disabled={sending}>Back to editing</Button>
        <Button variant={deletes ? "destructive" : undefined} size="lg" className="flex-1" onClick={() => void submit()} disabled={sending || wrong > 0 || count === 0}>
          {sending ? "Sending..." : `Send ${changesWord(count)}`}
        </Button>
      </Modal.Footer>
    </Modal>
  );
}

function PasteModal({ onAdd, onClose }: { onAdd: (rows: DnsFields[]) => void; onClose: () => void }) {
  const [text, setText] = useState("");
  const { rows, unread } = useMemo(() => readPasted(text), [text]);
  return (
    <Modal open onClose={onClose} size="lg" className="comp-cloudflare-dns-paste">
      <Modal.Header>Paste records</Modal.Header>
      <Modal.Body>
        <p className="mb-3 opacity-70">Paste the table a hosting or mail company gave you, rows of a spreadsheet, or a zone file. One record a line.</p>
        <Textarea aria-label="Records" autoFocus rows={8} value={text} onChange={(e) => setText(e.target.value)} placeholder={"Type\tName\tContent\tTTL\nA\twww\t192.0.2.1\tauto"} />
        {text.trim() !== "" && (
          <div className="comp-cloudflare-dns-paste__read mt-3 max-h-48 space-y-1 overflow-y-auto">
            {rows.map((r, i) => <p key={i} className="break-words">{r.type} {r.name} → {r.content}{r.priority !== undefined ? ` (priority ${r.priority})` : ""}</p>)}
            {unread.map((line, i) => <p key={`u${i}`} className="comp-cloudflare-dns-paste__unread break-words text-destructive">Not a record: {line}</p>)}
          </div>
        )}
      </Modal.Body>
      <Modal.Footer>
        <Button variant="outline" size="lg" className="flex-1" onClick={onClose}>Cancel</Button>
        <Button size="lg" className="flex-1" disabled={rows.length === 0} onClick={() => onAdd(rows)}>{rows.length ? `Add ${rows.length} ${rows.length === 1 ? "record" : "records"} to the table` : "Add to the table"}</Button>
      </Modal.Footer>
    </Modal>
  );
}

const LINES_SHOWN = 4;
function SentModal({ sent, blocked, onUndo, onClose }: { sent: SentChanges[]; blocked: boolean; onUndo: (one: SentChanges) => void; onClose: () => void }) {
  return (
    <Modal open onClose={onClose} size="lg" className="comp-cloudflare-dns-sent">
      <Modal.Header>Sent from this computer</Modal.Header>
      <Modal.Body>
        <p className="mb-3 opacity-70">{blocked ? "Send or discard your present changes first, then take one of these back." : "Undo prepares the opposite changes. You read them before they are sent."}</p>
        <ul className="max-h-[50vh] space-y-3 overflow-y-auto">
          {sent.map((one) => (
            <li key={one.at} className="comp-cloudflare-dns-sent__item flex items-start gap-3 rounded-md border p-3">
              <div className="min-w-0 flex-1 space-y-1">
                <p className="font-medium">{formatDate(new Date(one.at).toISOString())}</p>
                {one.lines.slice(0, LINES_SHOWN).map((line, i) => <p key={i} className="select-text break-words opacity-70">{line}</p>)}
                {one.lines.length > LINES_SHOWN && <p className="opacity-70">and {one.lines.length - LINES_SHOWN} more</p>}
              </div>
              <Button size="sm" variant="outline" disabled={blocked} onClick={() => onUndo(one)}><Undo2 size={14} className="mr-1" /> Undo</Button>
            </li>
          ))}
        </ul>
      </Modal.Body>
      <Modal.Footer><Button variant="outline" size="lg" className="flex-1" onClick={onClose}>Close</Button></Modal.Footer>
    </Modal>
  );
}

function RecordDetail({ row, busy, guard, onKeep, onDelete, onTakeBack }: {
  row: DnsRow; busy: boolean; guard: DraftGuard; onKeep: (input: DnsRecordFormInput) => void; onDelete: () => void; onTakeBack: () => void;
}) {
  const [editing, setEditing] = useState(false);
  if (editing) return <DnsRecordForm record={{ ...row, data: dataOf(row) ?? row.data }} draft={guard} onDone={() => setEditing(false)} onSubmit={async (input) => onKeep(input)} />;
  return (
    <CfDetails>
      <CfSection
        title="Record"
        actions={
          <>
            {row.state !== "same" && <Button size="sm" variant="ghost" className={`${BEM}__take-back gap-1.5`} onClick={onTakeBack}><Undo2 size={14} /> Take back</Button>}
            {row.state !== "deleted" && <EditButton disabled={busy} onClick={() => setEditing(true)} />}
            {row.state !== "deleted" && row.state !== "new" && <DeleteButton disabled={busy} onClick={onDelete} />}
          </>
        }
      >
        {row.state !== "same" && <p className="mb-2 opacity-70">{STATE_WORDS[row.state]}, not sent yet.</p>}
        {row.problems.map((problem) => <p key={problem} className="mb-2 text-destructive">{problem}</p>)}
        <CfFacts
          facts={[
            ["Type", row.type],
            ["Name", row.name],
            ["Content", row.content],
            ["Proxy", proxyLabel(row)],
            ["TTL", ttlLabel(row.ttl)],
            ["Priority", row.priority],
            ["Comment", row.comment],
            ["Modified", formatDate(row.modified_on)],
          ]}
        />
      </CfSection>
    </CfDetails>
  );
}

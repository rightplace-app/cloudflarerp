// The files of one R2 bucket, folder by folder: look, upload, copy the public address, delete.

import { useCallback, useMemo, useState } from "react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { Button, Modal } from "@rightplace/ui";
import { Check, Copy, Files, Folder, Loader2, Upload, X } from "lucide-react";
import { CfDetails, CfFacts, CfSection, DeleteButton } from "../../cloudflare/components/CfDrawer.js";
import { CfRecordsView } from "../../cloudflare/components/CfRecordsView.js";
import { dateColumn, formatDate, numberColumn, textColumn, DASH } from "../../cloudflare/components/columns.js";
import { useCfDetail, useCfList } from "../../cloudflare/components/useCfData.js";
import type { CfMethods } from "../../cloudflare/components/useCfMethods.js";
import type { DraftGuard } from "../../cloudflare/components/useDraftGuard.js";
import { useR2Upload, type UploadState } from "../../cloudflare/components/useR2Upload.js";
import { addressOf, rowsOf, sizeOf, stepsOf, type R2Address, type R2Folder, type R2Row } from "../../cloudflare/lib/r2Files.js";

const ST = "@rightplace/cloudflare-storage";
const BEM = "comp-cloudflare-storage";
/** The page stops at this many entries of one folder and says so. */
const MOST = 5000;

const COLUMNS = [
  textColumn<R2Row>("name", "Name", (f) => f.name, {
    width: 340, minWidth: 180,
    cell: ({ row }) => (row.folder ? <span className="inline-flex items-center gap-1.5"><Folder size={13} className="shrink-0 opacity-70" />{row.name}</span> : row.name),
  }),
  numberColumn<R2Row>("size", "Size", (f) => f.size, { cell: ({ row }) => (row.folder ? DASH : sizeOf(row.size)) }),
  textColumn<R2Row>("type", "Type", (f) => (f.folder ? "Folder" : f.contentType), { width: 160 }),
  dateColumn<R2Row>("modified", "Modified", (f) => f.modified),
];

export function R2Files({ ctx, resourceId, call, bucket, busy, runAction, guard, clearError }: {
  ctx: AppletCtx; resourceId: string; call: CfMethods["call"]; bucket: string; busy: boolean;
  runAction: (fn: () => Promise<void>) => Promise<void>; guard: DraftGuard; clearError: () => void;
}) {
  const [prefix, setPrefix] = useState("");
  const load = useMemo(() => async () => {
    const all: R2Row[] = [];
    let cursor: string | undefined;
    do {
      const page: R2Folder = await call<R2Folder>(`${ST}.listObjects`, { bucket, ...(prefix && { prefix }), ...(cursor && { cursor }) });
      all.push(...rowsOf(page, prefix));
      cursor = page.cursor;
    } while (cursor && all.length < MOST);
    return all;
  }, [call, bucket, prefix]);
  const files = useCfList(ctx, load);
  const { data: addresses } = useCfDetail(ctx, useCallback(async () => (await call<{ addresses: R2Address[] }>(`${ST}.listBucketAddresses`, { bucket })).addresses, [call, bucket]));
  const upload = useR2Upload(ctx, call, bucket, prefix, files.reload);
  const addressFor = (key: string) => addressOf(addresses ?? [], key);
  const go = (next: string) => guard.guard(() => { clearError(); setPrefix(next); });

  return (
    <div className={`${BEM}__files flex h-full min-h-0 flex-col`}>
      {prefix && (
        <nav aria-label="Folders" className={`${BEM}__path flex shrink-0 flex-wrap items-center gap-1 border-b-[0.5px] border-header-border px-3 py-1`}>
          <Button size="sm" variant="ghost" onClick={() => go("")}>{bucket}</Button>
          {stepsOf(prefix).map((step) => (
            <span key={step.prefix} className="flex items-center gap-1">
              <span className="opacity-70">/</span>
              <Button size="sm" variant="ghost" disabled={step.prefix === prefix} onClick={() => go(step.prefix)}>{step.name}</Button>
            </span>
          ))}
        </nav>
      )}
      {files.error && <p role="alert" className="mx-3 my-2 shrink-0 break-words rounded-md bg-destructive/10 px-3 py-2 text-destructive">{files.error}</p>}
      <div className="min-h-0 flex-1">
        <CfRecordsView<R2Row>
          key={bucket}
          ctx={ctx}
          bem={`${BEM}__objects`}
          rpType="cloudflare.r2-object"
          resourceId={resourceId}
          storageKey={`table:r2-files:${bucket}`}
          viewLabel={files.rows.length >= MOST ? `First ${files.rows.length} files` : "All files"}
          icon={Files}
          list={files}
          rowKey="key"
          rowLabel={(f) => f.name}
          columns={COLUMNS}
          emptyText="No files here. Drop some, or press Upload."
          busy={busy}
          runAction={runAction}
          draft={guard}
          clearError={clearError}
          onRefresh={() => void files.reload()}
          enter={{ is: (f) => f.folder, go: (f) => go(f.key) }}
          keeps={(f) => f.folder}
          remove={(f) => ({
            title: `Delete ${f.name}`,
            message: `Delete ${f.key} from ${bucket}? This cannot be undone.`,
            run: async () => {
              const { failed } = await call<{ failed: Array<{ message: string }> }>(`${ST}.deleteObjects`, { bucket, keys: [f.key] });
              if (failed.length) throw new Error(failed[0].message);
              await files.reload();
            },
          })}
          tools={
            <Button size="sm" className={`${BEM}__upload gap-1.5`} disabled={["choosing", "asking", "sending"].includes(upload.state.step)} onClick={() => void upload.start()}>
              <Upload size={14} /> Upload
            </Button>
          }
          bar={<UploadBar state={upload.state} error={upload.error} addressFor={addressFor} onDismiss={upload.dismiss} />}
          renderDetail={(f, { askRemove }) => {
            const address = addressFor(f.key);
            return (
              <CfDetails>
                <CfSection title="File" actions={<DeleteButton disabled={busy} onClick={askRemove} />}>
                  <CfFacts facts={[["Path", f.key], ["Size", sizeOf(f.size)], ["Type", f.contentType], ["Modified", formatDate(f.modified)], ["Storage class", f.storageClass]]} />
                </CfSection>
                <CfSection title="Public address" actions={address ? <CopyButton text={address} label="Copy address" /> : undefined}>
                  {address
                    ? <p className={`${BEM}__address select-text break-all`}>{address}</p>
                    : <p className="opacity-70">{addresses ? "This bucket has no public address." : "The bucket's address could not be read yet."}</p>}
                </CfSection>
              </CfDetails>
            );
          }}
        />
      </div>
      {upload.state.step === "asking" && (
        <Modal open onClose={upload.cancel} size="sm" className="comp-cloudflare-r2-replace">
          <Modal.Header>{upload.state.there.length === 1 ? "A file is there already" : `${upload.state.there.length} files are there already`}</Modal.Header>
          <Modal.Body>
            <ul className="max-h-48 space-y-1 overflow-y-auto">{upload.state.there.map((name) => <li key={name} className="break-words">{name}</li>)}</ul>
            <p className="mt-3 opacity-70">Replacing loses the old content. This cannot be undone.</p>
            {upload.state.files.length > upload.state.there.length && (
              <Button variant="ghost" size="sm" className="mt-2" onClick={upload.skip}>Upload only the other {upload.state.files.length - upload.state.there.length}</Button>
            )}
          </Modal.Body>
          <Modal.Footer>
            <Button variant="outline" size="lg" className="flex-1" onClick={upload.cancel}>Cancel</Button>
            <Button variant="destructive" size="lg" className="flex-1" onClick={upload.replace}>Replace</Button>
          </Modal.Footer>
        </Modal>
      )}
    </div>
  );
}

const filesWord = (n: number) => `${n} ${n === 1 ? "file" : "files"}`;

function UploadBar({ state, error, addressFor, onDismiss }: { state: UploadState; error: string | null; addressFor: (key: string) => string | null; onDismiss: () => void }) {
  if (!error && state.step !== "choosing" && state.step !== "sending" && state.step !== "done") return null;
  const addresses = state.step === "done" ? state.keys.map(addressFor).filter((one): one is string => one !== null) : [];
  return (
    <div role="status" className={`${BEM}__upload-bar flex shrink-0 flex-wrap items-center gap-2 border-b-[0.5px] border-header-border px-3 py-1.5`}>
      {error ? <span className="min-w-0 flex-1 break-words text-destructive">{error}</span>
        : state.step === "choosing" ? <><Loader2 size={14} className="animate-spin" /><span className="flex-1">Preparing the files</span></>
        : state.step === "sending" ? <><Loader2 size={14} className="animate-spin" /><span className="min-w-0 flex-1 truncate">Uploading {state.at} of {state.of}: {state.name}</span></>
        : state.step === "done" && (
          <div className="min-w-0 flex-1 space-y-1">
            {state.keys.length > 0 && <p className="font-medium">{filesWord(state.keys.length)} uploaded</p>}
            {state.refused.map((one) => <p key={one.name} className="break-words text-destructive">{one.name}: {one.message}</p>)}
          </div>
        )}
      {addresses.length > 0 && <CopyButton text={addresses.join("\n")} label={addresses.length === 1 ? "Copy address" : `Copy ${addresses.length} addresses`} />}
      {(error || state.step === "done") && <Button size="sm" variant="ghost" aria-label="Dismiss" title="Dismiss" onClick={onDismiss}><X size={14} /></Button>}
    </div>
  );
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setCopied("yes"); } catch { setCopied("no"); }
    setTimeout(() => setCopied(null), 2000);
  };
  return (
    <Button size="sm" variant="outline" className={`${BEM}__copy gap-1.5`} onClick={() => void copy()}>
      {copied === "yes" ? <Check size={14} /> : <Copy size={14} />} {copied === "yes" ? "Copied" : copied === "no" ? "Could not copy" : label}
    </Button>
  );
}

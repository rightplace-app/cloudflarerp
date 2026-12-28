// DNS changes that were made in the table and are not sent yet. Nothing here talks to Cloudflare: a draft is
// laid over the records for the table, checked, put into words for the review, and turned into one call.

import type { CfDnsRecord } from "./types.js";

export interface DnsFields {
  type: string;
  name: string;
  content: string;
  proxied: boolean;
  ttl: number;
  priority?: number;
  comment?: string;
}
export type DnsField = keyof DnsFields;

/** A record as it was when it was first touched: what an undo goes back to, and how a change by somebody else is noticed. */
type Base = CfDnsRecord;

export interface DnsDraft {
  edits: Record<string, { base: Base; to: Partial<DnsFields> }>;
  added: Array<{ key: string; fields: DnsFields; tags?: string[] }>;
  deleted: Record<string, Base>;
}

export const emptyDraft = (): DnsDraft => ({ edits: {}, added: [], deleted: {} });
export const countChanges = (d: DnsDraft) => Object.keys(d.edits).length + d.added.length + Object.keys(d.deleted).length;

export type RowState = "same" | "edited" | "new" | "deleted";
export interface DnsRow extends CfDnsRecord {
  state: RowState;
  /** Fields that differ from Cloudflare. */
  changed: DnsField[];
  problems: string[];
}

export const RECORD_TYPES = ["A", "AAAA", "CNAME", "TXT", "MX", "NS", "SRV", "CAA", "PTR"];
const PROXIABLE = new Set(["A", "AAAA", "CNAME"]);
export const canProxy = (type: string) => PROXIABLE.has(type);

/** `www` and `@` as Cloudflare writes them: with the domain. */
export function fullName(name: string, zone: string): string {
  const plain = name.trim().replace(/\.$/, "").toLowerCase();
  if (plain === "" || plain === "@") return plain && zone;
  return plain === zone || plain.endsWith(`.${zone}`) ? plain : `${plain}.${zone}`;
}

export const fieldsOf = (r: CfDnsRecord): DnsFields => ({
  type: r.type, name: r.name, content: r.content, proxied: !!r.proxied, ttl: r.ttl ?? 1,
  ...(r.priority !== undefined && r.priority !== null && { priority: r.priority }), ...(r.comment && { comment: r.comment }),
});

const same = (a: unknown, b: unknown) => (a ?? "") === (b ?? "");

// ── Making a draft ───────────────────────────────────────────────────

/** One or more fields of a row were given a value. A value that is back to what it was is no change. */
export function edit(draft: DnsDraft, row: { id: string }, given: Partial<DnsFields>, record: CfDnsRecord | undefined): DnsDraft {
  const added = draft.added.findIndex((a) => a.key === row.id);
  if (added >= 0) return { ...draft, added: draft.added.map((a, i) => (i === added ? { ...a, fields: { ...a.fields, ...given } } : a)) };
  const base = draft.edits[row.id]?.base ?? record;
  if (!base || draft.deleted[row.id]) return draft;
  const was = fieldsOf(base);
  const to = Object.fromEntries(Object.entries({ ...draft.edits[row.id]?.to, ...given }).filter(([key, value]) => !same(value, was[key as DnsField]))) as Partial<DnsFields>;
  const { [row.id]: _, ...rest } = draft.edits;
  return { ...draft, edits: Object.keys(to).length ? { ...rest, [row.id]: { base, to } } : rest };
}

let made = 0;
const newKey = () => `new:${Date.now().toString(36)}-${(made++).toString(36)}`;
export function add(draft: DnsDraft, rows: Array<DnsFields & { tags?: string[] }>): DnsDraft {
  return { ...draft, added: [...draft.added, ...rows.map(({ tags, ...fields }) => ({ key: newKey(), fields, ...(tags?.length && { tags }) }))] };
}

/** A record is marked; a row that was never sent just goes. */
export function remove(draft: DnsDraft, id: string, record: CfDnsRecord | undefined): DnsDraft {
  if (id.startsWith("new:")) return { ...draft, added: draft.added.filter((a) => a.key !== id) };
  const base = draft.edits[id]?.base ?? record;
  if (!base) return draft;
  const { [id]: _, ...edits } = draft.edits;
  return { ...draft, edits, deleted: { ...draft.deleted, [id]: base } };
}

/** Takes back everything done to one row. */
export function restore(draft: DnsDraft, id: string): DnsDraft {
  const { [id]: _e, ...edits } = draft.edits;
  const { [id]: _d, ...deleted } = draft.deleted;
  return { edits, deleted, added: draft.added.filter((a) => a.key !== id) };
}

// ── Showing it ───────────────────────────────────────────────────────

/** The records with the draft laid over them: new rows first, deleted ones still there and marked. */
export function rowsOf(records: CfDnsRecord[], draft: DnsDraft, zone: string): DnsRow[] {
  const plain = (r: CfDnsRecord, state: RowState, changed: DnsField[] = []): DnsRow => ({ ...r, state, changed, problems: [] });
  const rows: DnsRow[] = [
    ...draft.added.map(({ key, fields }) => plain({ id: key, zone_id: "", proxiable: canProxy(fields.type), ...fields }, "new")),
    ...records.map((r) => {
      if (draft.deleted[r.id]) return plain(r, "deleted");
      const to = draft.edits[r.id]?.to;
      return to ? plain({ ...r, ...to }, "edited", Object.keys(to) as DnsField[]) : plain(r, "same");
    }),
  ];
  const live = rows.filter((row) => row.state !== "deleted");
  const byName = new Map<string, DnsRow[]>();
  for (const row of live) {
    const name = fullName(row.name, zone);
    byName.set(name, [...(byName.get(name) ?? []), row]);
  }
  // Only what the person touched is judged: Cloudflare took the rest.
  for (const row of live) if (row.state !== "same") row.problems = problemsOf(row, byName.get(fullName(row.name, zone)) ?? []);
  return rows;
}

const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?!$)|$)){4}$/;
function isIpv6(text: string): boolean {
  if (!/^[0-9a-f:.]+$/i.test(text) || !text.includes(":")) return false;
  try { return new URL(`http://[${text}]/`).hostname.length > 2; } catch { return false; }
}

type Judged = Omit<DnsFields, "comment">;
export function problemsOf(row: Judged, sameName: Judged[]): string[] {
  const out: string[] = [];
  const content = row.content.trim();
  if (!row.name.trim()) out.push("The name is missing");
  if (!content) out.push("The content is missing");
  else if (row.type === "A" && !IPV4.test(content)) out.push("Not an IPv4 address");
  else if (row.type === "AAAA" && !isIpv6(content)) out.push("Not an IPv6 address");
  else if (dataOf(row) === null) out.push(row.type === "SRV" ? "Write weight, port and target: 5 5060 sip.example.com" : 'Write flags, tag and value: 0 issue "letsencrypt.org"');
  if ((row.type === "MX" || row.type === "SRV") && !isWhole(row.priority, 0, 65535)) out.push("The priority is missing");
  if (!isWhole(row.ttl, 1, 86400) || (row.ttl !== 1 && row.ttl < 30)) out.push("The TTL is 1 (auto) or 30 to 86400 seconds");
  if (row.proxied && !canProxy(row.type)) out.push(`${row.type} records cannot be proxied`);
  const others = sameName.filter((other) => other !== row);
  if (others.some((other) => other.type === "CNAME") || (row.type === "CNAME" && others.length > 0)) out.push("A CNAME must be the only record of its name");
  if (others.some((other) => other.type === row.type && other.content.trim() === content && content)) out.push("The same record is there twice");
  return out;
}
const isWhole = (n: number | undefined, least: number, most: number) => typeof n === "number" && Number.isInteger(n) && n >= least && n <= most;

/** SRV and CAA are sent in parts. Undefined for other types, null when the content cannot be taken apart. */
export function dataOf(row: Pick<DnsFields, "type" | "content" | "priority">): Record<string, string | number> | undefined | null {
  const content = row.content.trim();
  if (row.type === "SRV") {
    const m = /^(\d+)\s+(\d+)\s+(\S+)$/.exec(content);
    return m && { priority: row.priority ?? 0, weight: Number(m[1]), port: Number(m[2]), target: m[3] };
  }
  if (row.type === "CAA") {
    const m = /^(\d+)\s+([a-z0-9]+)\s+"?([^"]*)"?$/i.exec(content);
    return m && m[3] ? { flags: Number(m[1]), tag: m[2], value: m[3] } : null;
  }
  return undefined;
}

// ── The review ───────────────────────────────────────────────────────

const ttlWord = (ttl: number) => (ttl === 1 ? "auto" : `${ttl} s`);
const FIELD_WORDS: Record<DnsField, [string, (value: never) => string]> = {
  type: ["type", String], name: ["name", String], content: ["content", String], comment: ["comment", (v: never) => String(v || "none")],
  priority: ["priority", (v: never) => String(v ?? "none")], ttl: ["TTL", ttlWord as (v: never) => string],
  proxied: ["proxy", ((on: boolean) => (on ? "on" : "off")) as (v: never) => string],
};
const inWords = (r: DnsFields) => `${r.type} ${r.name} → ${r.content}${r.priority !== undefined ? ` (priority ${r.priority})` : ""}${r.proxied ? ", proxied" : ""}`;

export interface ReviewLine { id: string; kind: "delete" | "change" | "add"; text: string; problems: string[] }

/** What will be sent, a line each, deletions first: the words an agent's approval uses too. */
export function reviewLines(rows: DnsRow[], draft: DnsDraft, zone: string): ReviewLine[] {
  const row = new Map(rows.map((r) => [r.id, r]));
  return [
    ...Object.entries(draft.deleted).map(([id, base]): ReviewLine => ({ id, kind: "delete", text: inWords(fieldsOf(base)), problems: [] })),
    ...Object.entries(draft.edits).flatMap(([id, { base, to }]) => {
      const was = fieldsOf(base);
      return (Object.keys(to) as DnsField[]).map((field, i): ReviewLine => {
        const [word, say] = FIELD_WORDS[field];
        return { id, kind: "change", text: `${base.type} ${base.name}: ${word} ${say(was[field] as never)} → ${say(to[field] as never)}`, problems: i === 0 ? row.get(id)?.problems ?? [] : [] };
      });
    }),
    ...draft.added.map(({ key, fields }): ReviewLine => ({ id: key, kind: "add", text: inWords({ ...fields, name: fullName(fields.name, zone) }), problems: row.get(key)?.problems ?? [] })),
  ];
}

/** Records somebody else changed or deleted since they were touched here. */
export function conflicts(draft: DnsDraft, records: CfDnsRecord[]): string[] {
  const now = new Map(records.map((r) => [r.id, r]));
  const differs = (id: string, base: Base) => {
    const there = now.get(id);
    return !there || JSON.stringify(fieldsOf(there)) !== JSON.stringify(fieldsOf(base));
  };
  return [...Object.entries(draft.edits).map(([id, e]) => [id, e.base] as const), ...Object.entries(draft.deleted)].filter(([id, base]) => differs(id, base)).map(([id]) => id);
}

/** After the records were read again: changes stay, laid over the records as they are now. */
export function rebase(draft: DnsDraft, records: CfDnsRecord[]): DnsDraft {
  let next: DnsDraft = { ...draft, edits: {}, deleted: {} };
  for (const record of records) {
    if (draft.deleted[record.id]) next = { ...next, deleted: { ...next.deleted, [record.id]: record } };
    else if (draft.edits[record.id]) next = edit(next, record, draft.edits[record.id].to, record);
  }
  return next;
}

// ── Sending and taking back ──────────────────────────────────────────

type Sent = Record<string, unknown>;
export interface DnsChanges { deletes: Array<{ id: string }>; patches: Sent[]; posts: Sent[] }

function written(fields: DnsFields, zone: string, tags?: string[]): Sent {
  const data = dataOf(fields);
  const { type, content, proxied, ttl, priority, comment } = fields;
  return {
    type, name: fullName(fields.name, zone), ttl, proxied: proxied && canProxy(type),
    ...(data ? { data } : { content: content.trim(), ...(type === "MX" && { priority }) }), ...(comment && { comment }), ...(tags?.length && { tags }),
  };
}

export function changesOf(draft: DnsDraft, zone: string): DnsChanges {
  return {
    deletes: Object.keys(draft.deleted).map((id) => ({ id })),
    patches: Object.entries(draft.edits).map(([id, { base, to }]) => {
      const { name, content, priority, ...rest } = to;
      const data = content !== undefined || priority !== undefined ? dataOf({ ...fieldsOf(base), ...to }) : undefined;
      return {
        id, ...rest, ...(rest.comment === undefined && "comment" in to && { comment: "" }), ...(name !== undefined && { name: fullName(name, zone) }),
        ...(data ? { data } : { ...(content !== undefined && { content: content.trim() }), ...(priority !== undefined && { priority }) }),
      };
    }),
    posts: draft.added.map(({ fields, tags }) => written(fields, zone, tags)),
  };
}

/** The draft that takes a sent one back. `done` are the records Cloudflare answered. */
export function undoOf(draft: DnsDraft, done: { posts?: CfDnsRecord[]; patches?: CfDnsRecord[] }): DnsDraft {
  const undo = emptyDraft();
  for (const record of done.posts ?? []) undo.deleted[record.id] = record;
  for (const [id, { base, to }] of Object.entries(draft.edits)) {
    const was = fieldsOf(base);
    undo.edits[id] = { base: done.patches?.find((record) => record.id === id) ?? { ...base, ...to }, to: Object.fromEntries((Object.keys(to) as DnsField[]).map((field) => [field, was[field] ?? (field === "comment" ? "" : undefined)])) };
  }
  return add(undo, Object.values(draft.deleted).map((base) => ({ ...fieldsOf(base), tags: (base as { tags?: string[] }).tags })));
}

// ── Pasting a table of records ───────────────────────────────────────

const TYPE_AT = new Set([...RECORD_TYPES, "TLSA", "SPF"]);
const COLUMN_WORDS: Array<[keyof DnsFields, RegExp]> = [
  ["type", /^(record )?type$/i], ["name", /^(name|host|hostname|host name|record|subdomain)$/i],
  ["content", /^(content|value|data|answer|target|points to|address|destination)$/i], ["ttl", /^ttl/i], ["priority", /^(priority|prio|pref|preference)$/i], ["comment", /^(comment|note)s?$/i],
];

/** Seconds; 1 for "auto", nothing for what is no time. */
export function ttlOf(text: string): number | undefined {
  const t = text.trim().toLowerCase();
  if (t === "" || t === "auto" || t === "automatic" || t === "default") return 1;
  const m = /^(\d+)\s*(s|sec|seconds?|m|min|minutes?|h|hr|hours?|d|days?)?$/.exec(t);
  return m ? Number(m[1]) * ({ m: 60, h: 3600, d: 86400 }[m[2]?.[0] ?? "s"] ?? 1) : undefined;
}

function cellsOf(line: string): string[] {
  if (line.includes("\t")) return line.split("\t").map((c) => c.trim());
  if (/^"?[^",]*"?,/.test(line) && !/^\S+\s+(?:\d+\s+)?(?:IN\s+)?[A-Z]+\s/.test(line)) return (line.match(/("(?:[^"]|"")*"|[^,]*)(,|$)/g) ?? []).map((c) => c.replace(/,$/, "").trim().replace(/^"(.*)"$/, "$1").replace(/""/g, '"')).slice(0, line.endsWith(",") ? undefined : -1);
  if (/\s{2,}/.test(line)) return line.split(/\s{2,}/).map((c) => c.trim());
  return line.split(/\s+/);
}

/** Reads what a hosting company, a spreadsheet or a zone file gives: one record a line. */
export function readPasted(text: string): { rows: DnsFields[]; unread: string[] } {
  const rows: DnsFields[] = [];
  const unread: string[] = [];
  let order: Array<keyof DnsFields | null> | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s+$/, "");
    if (!line.trim() || /^\s*[;$]/.test(line)) continue;
    const cells = cellsOf(line.trim());
    const heads = cells.map((cell) => COLUMN_WORDS.find(([, word]) => word.test(cell))?.[0] ?? null);
    if (heads.includes("type") && heads.includes("content")) { order = heads; continue; }
    const row = (order && cells.length > 1 ? byOrder(cells, order) : null) ?? byType(cells);
    if (row) rows.push(row);
    else unread.push(line.trim());
  }
  return { rows, unread };
}

const finish = (type: string, name: string, content: string, ttl: number | undefined, priority: number | undefined, comment?: string): DnsFields | null => {
  const kind = type.toUpperCase() === "SPF" ? "TXT" : type.toUpperCase();
  if (!TYPE_AT.has(type.toUpperCase()) || !name || !content) return null;
  // "10 mail.example.com": the priority stands before the content.
  const led = (kind === "MX" && /^(\d+)\s+(\S+)$/.exec(content)) || (kind === "SRV" && /^(\d+)\s+(\d+\s+\d+\s+\S+)$/.exec(content));
  return {
    type: kind, name, content: led ? led[2] : content, ttl: ttl ?? 1, proxied: false,
    ...((led || priority !== undefined) && { priority: led ? Number(led[1]) : priority }), ...(comment && { comment }),
  };
};

function byOrder(cells: string[], order: Array<keyof DnsFields | null>): DnsFields | null {
  const at = (field: keyof DnsFields) => { const i = order.indexOf(field); return i < 0 ? "" : cells[i] ?? ""; };
  const priority = /^\d+$/.test(at("priority")) ? Number(at("priority")) : undefined;
  return finish(at("type"), at("name") || "@", at("content"), ttlOf(at("ttl")), priority, at("comment"));
}

function byType(cells: string[]): DnsFields | null {
  const i = cells.findIndex((cell) => TYPE_AT.has(cell.toUpperCase()));
  if (i < 0 || i > 3) return null;
  const before = cells.slice(0, i).filter((cell) => cell.toUpperCase() !== "IN");
  const after = cells.slice(i + 1);
  if (i > 0) {
    // A zone file: name, perhaps the TTL, the type, and everything else is the content.
    return finish(cells[i], before[0], after.join(" "), before[1] === undefined ? undefined : ttlOf(before[1]), undefined);
  }
  // Type first: name, content, then a priority and a TTL in either order as far as they are there.
  const [name = "", ...rest] = after;
  const type = cells[0].toUpperCase();
  const tail: string[] = [];
  while (rest.length > 1 && ttlOf(rest[rest.length - 1]) !== undefined && rest[rest.length - 1] !== "" && tail.length < 2) tail.unshift(rest.pop() as string);
  const wantsPriority = type === "MX" || type === "SRV";
  const priority = wantsPriority && tail.length && /^\d+$/.test(tail[0]) ? Number(tail.shift()) : undefined;
  return finish(type, name, rest.join(" "), tail.length ? ttlOf(tail[tail.length - 1]) : undefined, priority);
}

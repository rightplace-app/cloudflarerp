// A new DNS record, or another content for one, in the drawer. It joins the changes that are sent together.

import { useState } from "react";
import { Input, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Switch } from "@rightplace/ui";
import { CfField, CfForm } from "../../cloudflare/components/CfDrawer.js";
import type { DraftGuard } from "../../cloudflare/components/useDraftGuard.js";
import type { CfDnsRecord } from "../../cloudflare/lib/types.js";

const RECORD_TYPES = ["A", "AAAA", "CNAME", "TXT", "MX", "NS", "SRV", "CAA", "PTR"];

/** Records that Cloudflare takes in parts: it makes their content from these. */
const PARTS: Record<string, { key: string; label: string; number?: boolean; placeholder?: string }[]> = {
  SRV: [
    { key: "priority", label: "Priority", number: true, placeholder: "10" },
    { key: "weight", label: "Weight", number: true, placeholder: "5" },
    { key: "port", label: "Port", number: true, placeholder: "5060" },
    { key: "target", label: "Target", placeholder: "sip.example.com" },
  ],
  CAA: [
    { key: "flags", label: "Flags", number: true, placeholder: "0" },
    { key: "tag", label: "Tag", placeholder: "issue, issuewild or iodef" },
    { key: "value", label: "Value", placeholder: "letsencrypt.org" },
  ],
};

export interface DnsRecordFormInput {
  type: string;
  name: string;
  content?: string;
  data?: Record<string, string | number>;
  ttl: number;
  proxied: boolean;
  priority?: number;
  comment?: string;
}

export default function DnsRecordForm({ record, draft, onDone, onSubmit }: {
  record?: CfDnsRecord;
  draft: DraftGuard;
  onDone: () => void;
  onSubmit: (input: DnsRecordFormInput) => Promise<void>;
}) {
  const now = {
    type: record?.type ?? "A",
    name: record?.name ?? "",
    content: record?.content ?? "",
    ttl: record?.ttl ?? 1,
    proxied: record?.proxied ?? false,
    priority: record?.priority,
    comment: record?.comment ?? "",
    parts: Object.fromEntries((PARTS[record?.type ?? ""] ?? []).map(({ key }) => [key, String(record?.data?.[key] ?? "")])),
  };
  // The record as it was when the form opened: a newer copy does not overwrite what is typed.
  const [initial] = useState(now);
  const [type, setType] = useState(initial.type);
  const [name, setName] = useState(initial.name);
  const [content, setContent] = useState(initial.content);
  const [ttl, setTtl] = useState(initial.ttl);
  const [proxied, setProxied] = useState(initial.proxied);
  const [priority, setPriority] = useState<number | undefined>(initial.priority);
  const [parts, setParts] = useState<Record<string, string>>(initial.parts);
  const [comment, setComment] = useState(initial.comment);
  const fields = PARTS[type];

  const needsPriority = type === "MX";
  const valid = name.trim() !== ""
    && (fields ? fields.every(({ key, number }) => number ? /^\d+$/.test((parts[key] ?? "").trim()) : (parts[key] ?? "").trim() !== "") : content.trim() !== "")
    && (!needsPriority || priority !== undefined);
  const dirty = type !== initial.type || name !== initial.name || content !== initial.content
    || ttl !== initial.ttl || proxied !== initial.proxied || priority !== initial.priority || comment !== initial.comment
    || !!fields?.some(({ key }) => (parts[key] ?? "") !== (initial.parts[key] ?? ""));
  const types = RECORD_TYPES.includes(type) ? RECORD_TYPES : [...RECORD_TYPES, type];

  return (
    <CfForm
      submitLabel={record ? "Keep change" : "Add to changes"}
      valid={valid}
      dirty={dirty}
      draft={draft}
      changedElsewhere={JSON.stringify(now) !== JSON.stringify(initial) && "record"}
      onSubmit={() => onSubmit(fields
        ? { type, name: name.trim(), data: Object.fromEntries(fields.map(({ key, number }) => [key, number ? Number(parts[key]) : parts[key].trim()])), ttl, proxied: false, comment: comment.trim() }
        : { type, name: name.trim(), content: content.trim(), ttl, proxied, priority, comment: comment.trim() })}
      onDone={onDone}
    >
      <CfField label="Type">
        <Select value={type} onValueChange={setType} disabled={!!record}>
          <SelectTrigger className="comp-cloudflare-dns__type-select">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {types.map((t) => (
              <SelectItem key={t} value={t}>{t}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </CfField>
      <CfField label="Name">
        <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="www (or @ for root)" autoFocus />
      </CfField>
      {fields ? fields.map(({ key, label, placeholder }) => (
        <CfField key={key} label={label}>
          <Input value={parts[key] ?? ""} onChange={(e) => setParts({ ...parts, [key]: e.target.value })} placeholder={placeholder} />
        </CfField>
      )) : (
        <CfField label="Content">
          <Input
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder={type === "A" ? "192.0.2.1" : type === "CNAME" ? "target.example.com" : "value"}
          />
        </CfField>
      )}
      <div className="flex items-end gap-3">
        <CfField label="TTL (1 = auto)">
          <Input value={String(ttl)} onChange={(e) => setTtl(Number(e.target.value) || 1)} />
        </CfField>
        {needsPriority && (
          <CfField label="Priority">
            <Input
              value={priority === undefined ? "" : String(priority)}
              onChange={(e) => setPriority(e.target.value === "" ? undefined : Number(e.target.value))}
            />
          </CfField>
        )}
      </div>
      <CfField label="Comment">
        <Input value={comment} onChange={(e) => setComment(e.target.value)} placeholder="What this record is for" />
      </CfField>
      {!fields && (
        <label className="comp-cloudflare-dns__proxied flex items-center gap-2">
          <Switch checked={proxied} onCheckedChange={setProxied} />
          <span>Proxied</span>
        </label>
      )}
    </CfForm>
  );
}

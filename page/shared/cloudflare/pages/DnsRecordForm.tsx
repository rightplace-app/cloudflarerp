// Create / edit a DNS record, in the drawer.

import { useState } from "react";
import { Input, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Switch } from "@rightplace/ui";
import { CfField, CfForm } from "../../cloudflare/components/CfDrawer.js";
import type { DraftGuard } from "../../cloudflare/components/useDraftGuard.js";
import type { CfDnsRecord } from "../../cloudflare/lib/types.js";

const RECORD_TYPES = ["A", "AAAA", "CNAME", "TXT", "MX", "NS", "SRV", "CAA", "PTR"];

export interface DnsRecordFormInput {
  type: string;
  name: string;
  content: string;
  ttl: number;
  proxied: boolean;
  priority?: number;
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
  };
  // The record as it was when the form opened: a newer copy does not overwrite what is typed.
  const [initial] = useState(now);
  const [type, setType] = useState(initial.type);
  const [name, setName] = useState(initial.name);
  const [content, setContent] = useState(initial.content);
  const [ttl, setTtl] = useState(initial.ttl);
  const [proxied, setProxied] = useState(initial.proxied);
  const [priority, setPriority] = useState<number | undefined>(initial.priority);

  const needsPriority = type === "MX" || type === "SRV";
  const valid = name.trim() !== "" && content.trim() !== "" && (!needsPriority || priority !== undefined);
  const dirty = type !== initial.type || name !== initial.name || content !== initial.content
    || ttl !== initial.ttl || proxied !== initial.proxied || priority !== initial.priority;
  const types = RECORD_TYPES.includes(type) ? RECORD_TYPES : [...RECORD_TYPES, type];

  return (
    <CfForm
      submitLabel={record ? "Save" : "Create"}
      valid={valid}
      dirty={dirty}
      draft={draft}
      changedElsewhere={JSON.stringify(now) !== JSON.stringify(initial) && "record"}
      onSubmit={() => onSubmit({ type, name: name.trim(), content: content.trim(), ttl, proxied, priority })}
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
      <CfField label="Content">
        <Input
          value={content}
          onChange={(e) => setContent(e.target.value)}
          placeholder={type === "A" ? "192.0.2.1" : type === "CNAME" ? "target.example.com" : "value"}
        />
      </CfField>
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
      <label className="comp-cloudflare-dns__proxied flex items-center gap-2">
        <Switch checked={proxied} onCheckedChange={setProxied} />
        <span>Proxied</span>
      </label>
    </CfForm>
  );
}

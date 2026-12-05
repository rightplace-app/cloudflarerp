// Create / edit a DNS record.

import { useState } from "react";
import {
  Button,
  Input,
  Label,
  Modal,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
} from "@rightplace/ui";
import type { CfDnsRecord } from "@shared/cloudflare/lib/types.js";

const RECORD_TYPES = ["A", "AAAA", "CNAME", "TXT", "MX", "NS", "SRV", "CAA", "PTR"];

export interface DnsRecordFormInput {
  type: string;
  name: string;
  content: string;
  ttl: number;
  proxied: boolean;
  priority?: number;
}

interface Props {
  record?: CfDnsRecord;
  busy: boolean;
  onClose: () => void;
  onSubmit: (input: DnsRecordFormInput) => void;
}

export default function DnsRecordModal({ record, busy, onClose, onSubmit }: Props) {
  const [type, setType] = useState(record?.type ?? "A");
  const [name, setName] = useState(record?.name ?? "");
  const [content, setContent] = useState(record?.content ?? "");
  const [ttl, setTtl] = useState(record?.ttl ?? 1);
  const [proxied, setProxied] = useState(record?.proxied ?? false);
  const [priority, setPriority] = useState<number | undefined>(record?.priority);

  const needsPriority = type === "MX" || type === "SRV";
  const valid = name.trim() !== "" && content.trim() !== "" && (!needsPriority || priority !== undefined);

  return (
    <Modal open onClose={onClose} size="md" className="comp-cloudflare-dns__record-modal">
      <Modal.Header>{record ? "Edit DNS record" : "Add DNS record"}</Modal.Header>
      <Modal.Body>
        <div className="flex gap-3">
          <div className="w-32 space-y-1.5">
            <Label>Type</Label>
            <Select value={type} onValueChange={setType} disabled={!!record}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {RECORD_TYPES.map((t) => (
                  <SelectItem key={t} value={t}>
                    {t}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex-1 space-y-1.5">
            <Label>Name</Label>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="www (or @ for root)" autoFocus />
          </div>
        </div>
        <div className="space-y-1.5">
          <Label>Content</Label>
          <Input
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder={type === "A" ? "192.0.2.1" : type === "CNAME" ? "target.example.com" : "value"}
          />
        </div>
        <div className="flex items-end gap-3">
          <div className="w-32 space-y-1.5">
            <Label>TTL (1 = auto)</Label>
            <Input value={String(ttl)} onChange={(e) => setTtl(Number(e.target.value) || 1)} />
          </div>
          {needsPriority && (
            <div className="w-32 space-y-1.5">
              <Label>Priority</Label>
              <Input
                value={priority === undefined ? "" : String(priority)}
                onChange={(e) => setPriority(e.target.value === "" ? undefined : Number(e.target.value))}
              />
            </div>
          )}
          <label className="flex items-center gap-2 pb-2">
            <Switch checked={proxied} onCheckedChange={setProxied} />
            <span>Proxied</span>
          </label>
        </div>
      </Modal.Body>
      <Modal.Footer>
        <Button variant="outline" size="lg" className="flex-1" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button
          size="lg"
          className="flex-1"
          disabled={busy || !valid}
          onClick={() => onSubmit({ type, name: name.trim(), content: content.trim(), ttl, proxied, priority })}
        >
          {record ? "Save" : "Create"}
        </Button>
      </Modal.Footer>
    </Modal>
  );
}

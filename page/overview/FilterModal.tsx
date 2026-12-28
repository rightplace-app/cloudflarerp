// What a dashboard, or one metric on it, is about.

import { useState } from "react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { Button, Input, Label, Modal } from "@rightplace/ui";
import { FilterValues } from "../shared/cloudflare/components/FilterValues.js";
import { tidy, type Filter, type FilterField } from "../shared/cloudflare/lib/dashboards.js";

export function FilterModal({ ctx, title, note, fields, filter, name, busy, error, onSubmit, onClose }: {
  ctx: AppletCtx;
  title: string;
  note?: string;
  fields: FilterField[];
  filter: Filter | undefined;
  /** For one metric: its own name, and the one it has without. */
  name?: { own: string; plain: string };
  busy?: boolean;
  error?: string | null;
  onSubmit: (filter: Filter, name: string) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<Filter>(() => tidy(filter));
  const [text, setText] = useState(name?.own ?? "");
  return (
    <Modal open onClose={onClose} size="md" className="comp-cloudflare-filter">
      <Modal.Header>{title}</Modal.Header>
      <Modal.Body className="flex max-h-[65vh] flex-col gap-4 overflow-y-auto">
        {note && <p className="opacity-70">{note}</p>}
        {name && (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="cloudflare-metric-name">Name</Label>
            <Input id="cloudflare-metric-name" maxLength={60} placeholder={name.plain} value={text} onChange={(event) => setText(event.target.value)} />
          </div>
        )}
        {fields.map((field) => <FilterValues key={field} ctx={ctx} field={field} values={draft[field] ?? []} onChange={(values) => setDraft((now) => ({ ...now, [field]: values }))} />)}
        {error && <p role="alert" className="text-destructive">{error}</p>}
      </Modal.Body>
      <Modal.Footer>
        <Button variant="ghost" size="lg" className="flex-1" disabled={busy || Object.keys(tidy(draft)).length === 0} onClick={() => setDraft({})}>Clear</Button>
        <Button variant="outline" size="lg" className="flex-1" disabled={busy} onClick={onClose}>Cancel</Button>
        <Button size="lg" className="flex-1" disabled={busy} onClick={() => onSubmit(tidy(draft), text.trim())}>Apply</Button>
      </Modal.Footer>
    </Modal>
  );
}

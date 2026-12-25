// The parts of the drawer beside a table: its frame, the facts of an item, and the form that adds
// or edits one. The look follows People's person panel.

import { Children, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { Button, Input, Label } from "@rightplace/ui";
import { Check, Loader2, LocateFixed, Pencil, Trash2, X, type LucideIcon } from "lucide-react";
import { cfErrorMessage } from "../lib/formatError.js";
import { useDraft, type DraftGuard } from "./useDraftGuard.js";

export function CfDrawer({ icon: Icon, title, onLocate, onClose, children }: {
  icon: LucideIcon;
  title: string;
  /** Shows the item's row in the table. */
  onLocate?: () => void;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <div className="comp-cloudflare-drawer flex h-full flex-col bg-background">
      <div
        className="comp-cloudflare-drawer__header flex shrink-0 items-center gap-2 border-b-[0.5px] border-header-border px-3"
        style={{ height: "var(--toolbar-height)" }}
      >
        <Icon size={14} className="shrink-0 opacity-70" />
        <h2 className="comp-cloudflare-drawer__title min-w-0 truncate font-semibold tracking-tight" title={title}>{title}</h2>
        {onLocate && (
          <button
            type="button"
            title="Find in table"
            aria-label="Find in table"
            onClick={onLocate}
            className="comp-cloudflare-drawer__locate flex h-5 w-5 shrink-0 items-center justify-center rounded hover:bg-foreground/10"
          >
            <LocateFixed size={13} className="opacity-70" />
          </button>
        )}
        <div className="flex-1" />
        <button
          type="button"
          title="Close details"
          aria-label="Close details"
          onClick={onClose}
          className="comp-cloudflare-drawer__close flex h-6 w-6 shrink-0 items-center justify-center rounded-md hover:bg-foreground/5"
        >
          <X size={14} className="opacity-70" />
        </button>
      </div>
      {children}
    </div>
  );
}

/** The scrolling body of an item that is shown, not edited. */
export function CfDetails({ children }: { children: ReactNode }) {
  return <div className="comp-cloudflare-drawer__details min-h-0 flex-1 overflow-y-auto">{children}</div>;
}

export function CfSection({ title, actions, children }: { title?: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="comp-cloudflare-drawer__section space-y-2 border-b-[0.5px] border-header-border px-4 py-3">
      {(title || actions) && (
        <div className="flex min-h-6 items-center gap-2">
          {title && <h3 className="font-medium">{title}</h3>}
          <div className="flex-1" />
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

/** Names and values. What Cloudflare did not send is left out. */
export function CfFacts({ facts }: { facts: Array<[label: string, value: ReactNode]> }) {
  return (
    <dl className="comp-cloudflare-drawer__facts space-y-2">
      {facts
        .filter(([, value]) => value !== undefined && value !== null && value !== "")
        .map(([label, value]) => (
          <div key={label} className="comp-cloudflare-drawer__fact flex gap-3">
            <dt className="w-28 shrink-0 opacity-70">{label}</dt>
            <dd className="min-w-0 flex-1 select-text whitespace-pre-wrap break-words">{value}</dd>
          </div>
        ))}
    </dl>
  );
}

export function EditButton({ disabled, onClick }: { disabled?: boolean; onClick: () => void }) {
  return (
    <Button type="button" variant="ghost" size="sm" className="comp-cloudflare-drawer__edit" aria-label="Edit details" title="Edit details" disabled={disabled} onClick={onClick}>
      <Pencil size={14} />
    </Button>
  );
}

export function DeleteButton({ label = "Delete", disabled, onClick }: { label?: string; disabled?: boolean; onClick: () => void }) {
  return (
    <Button type="button" variant="ghost" size="sm" className="comp-cloudflare-drawer__delete" aria-label={label} title={label} disabled={disabled} onClick={onClick}>
      <Trash2 size={14} />
    </Button>
  );
}

/** A form that fills the drawer. While `dirty`, the drawer is not left without asking. `onSubmit`
 *  throws to stay open with the reason. */
export function CfForm({ submitLabel, valid, dirty, draft, changedElsewhere, onSubmit, onDone, children }: {
  submitLabel: string;
  valid: boolean;
  dirty: boolean;
  draft: DraftGuard;
  /** What was changed by somebody else since the form opened, e.g. "record". */
  changedElsewhere?: string | false;
  onSubmit: () => Promise<void>;
  /** Leaves the form: after Cancel, and after it was saved. */
  onDone: () => void;
  children: ReactNode;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useDraft(draft, dirty, saving);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving || !valid) return;
    setSaving(true);
    setError(null);
    try {
      await onSubmit();
      onDone();
    } catch (e) {
      setError(cfErrorMessage(e));
      setSaving(false);
    }
  };

  return (
    <form className="comp-cloudflare-drawer__form flex min-h-0 flex-1 flex-col" onSubmit={(event) => void submit(event)}>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4">
        {children}
        {changedElsewhere && !saving && <CfChangedElsewhere what={changedElsewhere} />}
        {error && <p role="alert" className="comp-cloudflare-drawer__error break-words rounded-md bg-destructive/10 px-3 py-2 text-destructive">{error}</p>}
      </div>
      <div className="comp-cloudflare-drawer__footer flex shrink-0 gap-2 border-t border-border/40 px-4 py-3">
        <Button type="button" variant="outline" size="lg" className="flex-1" onClick={onDone} disabled={saving}>Cancel</Button>
        <Button type="submit" size="lg" className="flex-1" disabled={saving || !valid}>
          {saving ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
          {saving ? "Saving..." : submitLabel}
        </Button>
      </div>
    </form>
  );
}

export function CfField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="comp-cloudflare-drawer__field space-y-1.5">
      <Label>{label}</Label>
      {children}
    </div>
  );
}

/** Adds something that only needs a name: a bucket, a database, a namespace, a queue, a tunnel. */
export function CfNameForm({ label, placeholder, draft, onSubmit, onDone }: {
  label: string;
  placeholder: string;
  draft: DraftGuard;
  onSubmit: (name: string) => Promise<void>;
  onDone: () => void;
}) {
  const [name, setName] = useState("");
  return (
    <CfForm submitLabel="Create" valid={!!name.trim()} dirty={!!name} draft={draft} onSubmit={() => onSubmit(name.trim())} onDone={onDone}>
      <CfField label={label}>
        <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={placeholder} autoFocus />
      </CfField>
    </CfForm>
  );
}

/** A short list inside the drawer (connectors, secrets). Its rows are context anchors like a table's. */
export function CfMiniList({ bem, emptyText, children }: { bem: string; emptyText: string; children: ReactNode }) {
  if (Children.count(children) === 0) return <p className={`${bem}-empty opacity-70`}>{emptyText}</p>;
  return <ul className={`${bem} divide-y-[0.5px] divide-header-border`}>{children}</ul>;
}

/** Shown while the user edits something that was changed by somebody else in the meantime. */
export function CfChangedElsewhere({ what }: { what: string }) {
  return (
    <p role="status" className="comp-cloudflare-drawer__changed rounded-md bg-amber-500/10 px-3 py-2 text-amber-600">
      The {what} changed elsewhere since you began. Saving replaces that change. Cancel shows it.
    </p>
  );
}

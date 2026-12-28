// The values of one filter field: chosen ones as chips, more by typing or from what the account has.

import { useEffect, useState } from "react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { Button, Input, Label } from "@rightplace/ui";
import { X } from "lucide-react";
import { callMethod } from "../lib/callMethod.js";
import type { FilterField } from "../lib/dashboards.js";
import { cfErrorMessage } from "../lib/formatError.js";

export const FIELDS: Record<FilterField, { label: string; one: string; hint?: string; fixed?: string[]; list?: { method: string; read: (row: Record<string, unknown>) => string }; clean?: (text: string) => string }> = {
  websites: { label: "Websites", one: "Website", list: { method: "cloudflare-dns.listZones", read: (row) => String(row.name) } },
  hosts: { label: "Addresses", one: "Address", hint: "shop.example.com", clean: (text) => text.replace(/^https?:\/\//i, "").replace(/\/.*$/, "").toLowerCase() },
  paths: { label: "Paths that begin with", one: "Path", hint: "/blog", clean: (text) => (text.startsWith("/") ? text : `/${text}`) },
  countries: { label: "Countries", one: "Country", hint: "CA", clean: (text) => text.toUpperCase() },
  statuses: { label: "Answers", one: "Answer", hint: "404", fixed: ["2xx", "3xx", "4xx", "5xx"] },
  devices: { label: "Devices", one: "Device", fixed: ["desktop", "mobile", "tablet"] },
  workers: { label: "Workers", one: "Worker", list: { method: "cloudflare-workers.listWorkers", read: (row) => String(row.id) } },
  buckets: { label: "R2 buckets", one: "R2 bucket", list: { method: "cloudflare-storage.listBuckets", read: (row) => String(row.name) } },
  databases: { label: "D1 databases", one: "D1 database", list: { method: "cloudflare-storage.listD1Databases", read: (row) => String(row.name) } },
};

/** The names the account has for a field. null while they are read. */
export function useNames(ctx: AppletCtx, field: FilterField | null): { names: string[] | null; error: string | null } {
  const [found, setFound] = useState<{ field: FilterField; names: string[]; error: string | null } | null>(null);
  useEffect(() => {
    const list = field && FIELDS[field].list;
    if (!field || !list) return;
    let live = true;
    callMethod<Record<string, unknown>[] | null>(ctx, `@rightplace/${list.method}`, { resourceId: ctx.resourceId ?? "" }).then(
      (rows) => live && setFound({ field, names: (rows ?? []).map(list.read).sort((a, b) => a.localeCompare(b)), error: null }),
      (e) => live && setFound({ field, names: [], error: cfErrorMessage(e) }),
    );
    return () => { live = false; };
  }, [ctx, field]);
  return found && found.field === field ? found : { names: null, error: null };
}

const MOST_SHOWN = 8;

export function FilterValues({ ctx, field, values, onChange }: { ctx: AppletCtx; field: FilterField; values: string[]; onChange: (values: string[]) => void }) {
  const { label, hint, fixed, list, clean } = FIELDS[field];
  const [text, setText] = useState("");
  const [asked, setAsked] = useState(false);
  const { names, error } = useNames(ctx, list && asked ? field : null);
  const add = (value: string) => {
    const next = clean ? clean(value.trim()) : value.trim();
    if (next && !values.includes(next)) onChange([...values, next]);
    setText("");
  };
  const offered = (names ?? []).filter((name) => !values.includes(name) && name.toLowerCase().includes(text.trim().toLowerCase()));
  return (
    <div className="comp-cloudflare-filter__field flex flex-col gap-1.5" data-field={field}>
      <Label>{label}</Label>
      {fixed && (
        <div className="flex flex-wrap gap-1.5">
          {fixed.map((value) => (
            <Button key={value} size="sm" variant={values.includes(value) ? "default" : "outline"} aria-pressed={values.includes(value)} onClick={() => onChange(values.includes(value) ? values.filter((one) => one !== value) : [...values, value])}>{value}</Button>
          ))}
        </div>
      )}
      {values.some((value) => !fixed?.includes(value)) && (
        <div className="flex flex-wrap gap-1.5">
          {values.filter((value) => !fixed?.includes(value)).map((value) => (
            <span key={value} className="comp-cloudflare-filter__chip flex items-center gap-1 rounded bg-muted px-2 py-1">
              {value}
              <button type="button" aria-label={`Remove ${value}`} className="rounded opacity-70 hover:opacity-100" onClick={() => onChange(values.filter((one) => one !== value))}><X className="h-3.5 w-3.5" /></button>
            </span>
          ))}
        </div>
      )}
      {(!fixed || hint) && (
        <Input aria-label={label} placeholder={list ? "Search or type a name" : hint} value={text} onFocus={() => setAsked(true)} onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => { if (event.key === "Enter" && text.trim()) { event.preventDefault(); add(list && offered.length > 0 ? offered[0] : text); } }}
          // What was typed and not confirmed counts too.
          onBlur={() => { if (!list && text.trim()) add(text); }} />
      )}
      {list && asked && (error ? <p role="alert" className="text-destructive">{error}</p> : names === null ? <p className="opacity-70">Reading…</p> : (
        <div className="comp-cloudflare-filter__offers flex flex-wrap gap-1.5">
          {offered.slice(0, MOST_SHOWN).map((name) => <Button key={name} size="sm" variant="ghost" onMouseDown={(event) => event.preventDefault()} onClick={() => add(name)}>{name}</Button>)}
          {offered.length > MOST_SHOWN && <span className="self-center opacity-70">{offered.length - MOST_SHOWN} more: type to find one</span>}
        </div>
      ))}
    </div>
  );
}

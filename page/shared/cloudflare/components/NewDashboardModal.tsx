// Makes a dashboard: about one website, Worker, bucket or database it comes with the metrics that fit.

import { useState } from "react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { Button, Input, Label, Modal, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@rightplace/ui";
import type { FilterField } from "../lib/dashboards.js";
import { FIELDS, useNames } from "./FilterValues.js";

const ABOUT = ["websites", "workers", "buckets", "databases"] as const satisfies readonly FilterField[];
type About = (typeof ABOUT)[number] | "empty";

export function NewDashboardModal({ ctx, busy, error, onCreate, onClose }: {
  ctx: AppletCtx; busy: boolean; error: string | null; onCreate: (params: Record<string, unknown>) => void; onClose: () => void;
}) {
  const [about, setAbout] = useState<About>("websites");
  const [chosen, setChosen] = useState("");
  const [search, setSearch] = useState("");
  /** null: nobody typed one, so it follows the choice. */
  const [typed, setTyped] = useState<string | null>(null);
  const { names, error: unread } = useNames(ctx, about === "empty" ? null : about);
  const found = (names ?? []).filter((one) => one.toLowerCase().includes(search.trim().toLowerCase()));
  const name = (typed ?? chosen).trim();
  const ready = !busy && name.length > 0 && (about === "empty" || chosen !== "");
  const submit = () => { if (ready) onCreate(about === "empty" ? { name, metrics: [] } : { name: name.slice(0, 60), filter: { [about]: [chosen] } }); };
  return (
    <Modal open onClose={onClose} size="sm" className="comp-cloudflare-new-dashboard">
      <Modal.Header>New dashboard</Modal.Header>
      <Modal.Body className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <Label>About</Label>
          <Select value={about} onValueChange={(value) => { setAbout(value as About); setChosen(""); setSearch(""); }}>
            <SelectTrigger aria-label="About"><SelectValue /></SelectTrigger>
            <SelectContent>
              {ABOUT.map((field) => <SelectItem key={field} value={field}>One {FIELDS[field].one}</SelectItem>)}
              <SelectItem value="empty">Empty: add the metrics yourself</SelectItem>
            </SelectContent>
          </Select>
        </div>
        {about !== "empty" && (
          <div className="flex flex-col gap-1.5">
            <Label>{FIELDS[about].one}</Label>
            <Input aria-label={`Search ${FIELDS[about].label}`} placeholder="Search" value={search} onChange={(event) => setSearch(event.target.value)} />
            <div role="listbox" aria-label={FIELDS[about].one} className="comp-cloudflare-new-dashboard__names max-h-48 overflow-y-auto rounded-md border border-border p-1">
              {names === null ? <p className="px-2 py-1 opacity-70">Reading…</p> : found.length === 0 && !unread ? <p className="px-2 py-1 opacity-70">{names.length ? "Nothing matches" : "None in this account"}</p> : found.map((one) => (
                <button key={one} type="button" role="option" aria-selected={one === chosen} onClick={() => setChosen(one)}
                  className={`block w-full truncate rounded px-2 py-1 text-left ${one === chosen ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`}>{one}</button>
              ))}
            </div>
            {unread && <p role="alert" className="text-destructive">{unread}</p>}
          </div>
        )}
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="cloudflare-dashboard-name">Name</Label>
          <Input id="cloudflare-dashboard-name" maxLength={60} placeholder="Shop" value={typed ?? chosen.slice(0, 60)} onChange={(event) => setTyped(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") submit(); }} />
        </div>
        {error && <p role="alert" className="text-destructive">{error}</p>}
      </Modal.Body>
      <Modal.Footer>
        <Button variant="outline" size="lg" className="flex-1" onClick={onClose}>Cancel</Button>
        <Button size="lg" className="flex-1" disabled={!ready} onClick={submit}>{busy ? "Creating…" : "Create"}</Button>
      </Modal.Footer>
    </Modal>
  );
}

// The dashboards in the sidebar, on every page of the Applet: the + beside Overview makes one, a right click
// renames or deletes it. Only the Overview page shows one; from the others the menu leads there.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { AppletCtx, SidebarAction, SidebarHostMenuPresenter } from "@rightplace/applet-sdk/v2";
import { Button, Input, Modal } from "@rightplace/ui";
import { Pencil, Trash2 } from "lucide-react";
import { callMethod } from "../lib/callMethod.js";
import { MAIN_BLOCK, NEW_DASHBOARD, OVERVIEW_ID, dashboardOf, type Handover } from "../lib/cloudflare-host-sidebar.js";
import { MAIN_DASHBOARD, readDashboards, type Dashboard, type DashboardName } from "../lib/dashboards.js";
import { cfErrorMessage } from "../lib/formatError.js";
import { ConfirmModal } from "./ConfirmModal.js";
import { NewDashboardModal } from "./NewDashboardModal.js";

const CORE = "@rightplace/cloudflare-core";

export interface DashboardsNav {
  /** null: not read yet. */
  all: Dashboard[] | null;
  current: string;
  /** Asks the backend; the answer is what is kept then. Throws what went wrong. */
  save: (params: Record<string, unknown>) => Promise<Dashboard>;
  error: string | null;
}
const Context = createContext<DashboardsNav | null>(null);
export const DashboardsProvider = Context.Provider;
export function useDashboardsNav(): DashboardsNav {
  const nav = useContext(Context);
  if (!nav) throw new Error("no dashboards here");
  return nav;
}

type Dialog = { kind: "new" } | { kind: "rename" | "delete"; one: DashboardName } | null;

export function useDashboards(ctx: AppletCtx, slug: string, connected: boolean, handed: Handover, open: (id: string) => void) {
  const resourceId = ctx.resourceId ?? "";
  const here = slug === OVERVIEW_ID;
  const [all, setAll] = useState<Dashboard[] | null>(null);
  const [current, setCurrent] = useState(MAIN_DASHBOARD);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Answers can overtake each other: only the newest question counts. */
  const asked = useRef(0);

  useEffect(() => { if (handed.dashboard) setCurrent(handed.dashboard); }, [handed.dashboard]);

  const read = useCallback(async () => {
    const mine = ++asked.current;
    try {
      const found = readDashboards(await callMethod(ctx, `${CORE}.getDashboards`, { resourceId }));
      if (mine !== asked.current) return;
      setAll(found);
      setError(null);
    } catch (e) {
      if (mine === asked.current) setError(cfErrorMessage(e));
    }
  }, [ctx, resourceId]);

  useEffect(() => {
    if (!connected) return;
    void read();
    // An agent made one, or another device did.
    return ctx.sdk.resourceEvents?.on(() => void read());
  }, [ctx, connected, read]);

  const save = useCallback(async (params: Record<string, unknown>) => {
    asked.current++; // what was asked before does not know of this
    const { dashboard } = await callMethod<{ dashboard: Dashboard }>(ctx, `${CORE}.saveDashboard`, { resourceId, ...params });
    const [kept] = readDashboards({ dashboards: [dashboard] });
    setAll((now) => now && (now.some((one) => one.id === kept.id) ? now.map((one) => (one.id === kept.id ? kept : one)) : [...now, kept]));
    return kept;
  }, [ctx, resourceId]);

  const go = useCallback((id: string) => { if (here) setCurrent(id); else open(id); }, [here, open]);

  /** The menu's own; true when it was one of ours. */
  const onAction = useCallback((action: SidebarAction, host: SidebarHostMenuPresenter): boolean => {
    if (!("blockId" in action) || action.blockId !== MAIN_BLOCK) return false;
    if (action.type === "itemAction" && action.actionId === NEW_DASHBOARD) { setError(null); setDialog({ kind: "new" }); return true; }
    if (action.type === "contextMenu") {
      const one = all?.find((dashboard) => dashboard.id === dashboardOf(action.id ?? ""));
      if (!one || one.id === MAIN_DASHBOARD) return true;
      const ask = (kind: "rename" | "delete") => () => { setError(null); setDialog({ kind, one }); };
      host.presentMenu(action.token, [{ label: "Rename", icon: Pencil, onAction: ask("rename") }, { separator: true }, { label: "Delete", icon: Trash2, danger: true, onAction: ask("delete") }]);
      return true;
    }
    if (action.type !== "select") return false;
    const id = dashboardOf(action.id);
    // From another page the caller opens the Overview; here it only changes what is shown.
    if (id === null) return false;
    go(id);
    return true;
  }, [all, go]);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try { await work(); setDialog(null); } catch (e) { setError(cfErrorMessage(e)); } finally { setBusy(false); }
  };
  const dialogs: ReactNode = dialog?.kind === "new" ? (
    <NewDashboardModal ctx={ctx} busy={busy} error={error} onClose={() => setDialog(null)} onCreate={(params) => void run(async () => go((await save(params)).id))} />
  ) : dialog?.kind === "rename" ? (
    <RenameModal key={dialog.one.id} name={dialog.one.name} busy={busy} error={error} onClose={() => setDialog(null)} onSubmit={(name) => void run(async () => { await save({ dashboardId: dialog.one.id, name }); })} />
  ) : dialog?.kind === "delete" ? (
    <ConfirmModal title="Delete dashboard" message={error ?? `Delete the dashboard ${dialog.one.name}? Nothing changes at Cloudflare.`} busy={busy} onClose={() => setDialog(null)}
      onConfirm={() => void run(async () => {
        asked.current++;
        await callMethod(ctx, `${CORE}.deleteDashboard`, { resourceId, dashboardId: dialog.one.id });
        setAll((now) => now && now.filter((one) => one.id !== dialog.one.id));
        setCurrent((id) => (id === dialog.one.id ? MAIN_DASHBOARD : id));
      })} />
  ) : null;

  // One that was deleted elsewhere shows the Overview.
  const shown = all && !all.some((one) => one.id === current) ? MAIN_DASHBOARD : current;
  const names = useMemo<DashboardName[]>(() => (all ? all.map(({ id, name }) => ({ id, name })) : handed.dashboards ?? []), [all, handed.dashboards]);
  const nav = useMemo<DashboardsNav>(() => ({ all, current: shown, save, error: all ? null : error }), [all, shown, save, error]);
  return { nav, names, current: shown, dialogs, onAction };
}

function RenameModal({ name, busy, error, onSubmit, onClose }: { name: string; busy: boolean; error: string | null; onSubmit: (name: string) => void; onClose: () => void }) {
  const [text, setText] = useState(name);
  const ready = text.trim().length > 0 && !busy;
  return (
    <Modal open onClose={onClose} size="sm" className="comp-cloudflare-dashboard-name">
      <Modal.Header>Rename dashboard</Modal.Header>
      <Modal.Body>
        <Input autoFocus aria-label="Dashboard name" maxLength={60} value={text} onChange={(event) => setText(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && ready) onSubmit(text.trim()); }} />
        {error && <p role="alert" className="pt-2 text-destructive">{error}</p>}
      </Modal.Body>
      <Modal.Footer>
        <Button variant="outline" size="lg" className="flex-1" onClick={onClose}>Cancel</Button>
        <Button size="lg" className="flex-1" disabled={!ready} onClick={() => onSubmit(text.trim())}>Rename</Button>
      </Modal.Footer>
    </Modal>
  );
}

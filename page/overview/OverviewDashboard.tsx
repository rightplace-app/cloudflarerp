// One dashboard of the account (owner, 2026-12-28; mockup approved): its widgets lie in the shared dashboard layout
// the WordPress Applet uses too, and the person arranges and filters them. It is kept by the backend, where an
// agent makes and changes dashboards too.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { AccountSelect } from "../account/AccountPanel.js";
import type { Account } from "../account/useAccount.js";
import { DashboardLayout, insertItem, readRows, setWidgetData, useLayoutHistory, widget, widgetsOf, type DropTarget, type LayoutChange, type LayoutRow } from "@rightplace/dashboard-layout";
import { Button, DropdownMenuItem, Modal, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@rightplace/ui";
import { Check, Cloud, ListFilter, Pencil, Plus, Redo2, RefreshCw, RotateCcw, Undo2 } from "lucide-react";
import { CfLinesSkeleton, CfOverviewSkeleton } from "../shared/cloudflare/components/CfSkeleton.js";
import { CfPageBar } from "../shared/cloudflare/components/CfPageBar.js";
import { useCfMethods } from "../shared/cloudflare/components/useCfMethods.js";
import { useDashboardsNav, type DashboardsNav } from "../shared/cloudflare/components/useDashboards.js";
import { FILTER_FIELDS, inWords, tidy, together, type Dashboard, type Filter, type MetricWidget } from "../shared/cloudflare/lib/dashboards.js";
import { cfErrorMessage } from "../shared/cloudflare/lib/formatError.js";
import { FilterModal } from "./FilterModal.js";
import { keyOf, useUsage, type Question } from "./useUsage.js";
import { FIELDS_OF, isWidget, WIDGETS, type WidgetId } from "./widgets.js";

const BEM = "comp-cloudflare-overview";
const PERIODS = [7, 14, 30];
const SAVE_AFTER_MS = 600;
type Rows = LayoutRow<MetricWidget>[];

/** A metric of a newer version stays in the layout and says that it cannot be shown. */
const readData = (data: unknown): MetricWidget | null => {
  const given = data as Partial<MetricWidget> | null;
  return typeof given?.metric === "string" ? { metric: given.metric, ...(given.filter && { filter: tidy(given.filter) }), ...(typeof given.title === "string" && { title: given.title }) } : null;
};
const known = (metric: string) => (isWidget(metric) ? WIDGETS[metric] : null);
const titleOf = (data: MetricWidget) => data.title ?? known(data.metric)?.title ?? data.metric;

/** The rows on view: changed at once, kept shortly after. */
function useRows(dashboard: Dashboard, save: DashboardsNav["save"], onError: (error: string | null) => void) {
  const [rows, setRows] = useState<Rows>(() => readRows(dashboard.rows, readData));
  const latest = useRef(rows);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Changes on their way: what comes from the backend meanwhile does not know of them. */
  const unsaved = useRef(0);

  const keep = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    save({ dashboardId: dashboard.id, rows: latest.current }).then(() => onError(null), (e) => onError(cfErrorMessage(e))).finally(() => { unsaved.current = timer.current ? 1 : 0; });
  }, [dashboard.id, save, onError]);
  const keepLatest = useRef(keep);
  keepLatest.current = keep;

  useEffect(() => {
    if (unsaved.current) return;
    latest.current = readRows(dashboard.rows, readData);
    setRows(latest.current);
  }, [dashboard.rows]);
  useEffect(() => () => { if (timer.current) keepLatest.current(); }, []);

  const change = useCallback((next: LayoutChange<MetricWidget>) => {
    latest.current = next(latest.current);
    unsaved.current = 1;
    setRows(latest.current);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => keepLatest.current(), SAVE_AFTER_MS);
  }, []);
  return { rows, change };
}

export function OverviewDashboard({ ctx, account, onManage }: { ctx: AppletCtx; account: Account; onManage: () => void }) {
  const nav = useDashboardsNav();
  const dashboard = nav.all?.find((one) => one.id === nav.current);
  if (nav.error) return <p role="alert" className={`${BEM}__unread p-4 text-destructive`}>{nav.error}</p>;
  if (!dashboard) return <CfOverviewSkeleton />;
  return <OneDashboard key={dashboard.id} ctx={ctx} dashboard={dashboard} save={nav.save} account={account} onManage={onManage} />;
}

/** Whose numbers these are, and the way to the connection (owner, 2026-12-30). */
function AccountInBar({ account, onManage }: { account: Account; onManage: () => void }) {
  return (
    <>
      <span className={`${BEM}__divider mx-1 h-4 w-px shrink-0 bg-border`} aria-hidden />
      {account.accounts.length > 1
        ? <AccountSelect account={account} className="h-7 w-auto min-w-0 max-w-64 shrink" />
        : <span className={`${BEM}__account flex min-w-0 items-center gap-1.5`} title={account.name ?? undefined}><Cloud className="h-3.5 w-3.5 shrink-0" aria-hidden /><span className="truncate">{account.name}</span></span>}
      <Button variant="ghost" size="sm" className={`${BEM}__manage shrink-0`} onClick={onManage}>Manage account</Button>
    </>
  );
}

function OneDashboard({ ctx, dashboard, save, account, onManage }: { ctx: AppletCtx; dashboard: Dashboard; save: DashboardsNav["save"]; account: Account; onManage: () => void }) {
  const { call } = useCfMethods(ctx);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { rows, change } = useRows(dashboard, save, setError);
  const { days, filter } = dashboard;
  const [editing, setEditing] = useState(false);
  const [target, setTarget] = useState<DropTarget | null>(null);
  /** The dashboard's filter, or one widget's by its id. */
  const [filtering, setFiltering] = useState<"dashboard" | { id: string; data: MetricWidget } | null>(null);
  const history = useLayoutHistory<MetricWidget>(rows, change);

  const questionOf = useCallback((data: MetricWidget): Question | null => {
    const section = known(data.metric)?.section;
    return section ? { section, filter: together(filter, data.filter, FIELDS_OF[section]) } : null;
  }, [filter]);
  const shown = useMemo(() => widgetsOf(rows).map((one) => one.data), [rows]);
  const questions = useMemo(() => shown.flatMap((data) => questionOf(data) ?? []), [shown, questionOf]);
  const { parts, readAt, reading, refresh } = useUsage(call, days, questions);
  const missing = questions.some((question) => parts[keyOf(question)]?.missing);

  // The names of the buckets, only where statistics do not give their sizes.
  const stored = parts[keyOf({ section: "r2", filter: {} })]?.data as { buckets?: unknown } | undefined;
  const measure = !!stored && !stored.buckets && shown.some((data) => data.metric === "buckets");
  const [bucketNames, setBucketNames] = useState<string[] | null>(null);
  useEffect(() => {
    if (!measure) return;
    let live = true;
    call<Array<{ name: string }>>("@rightplace/cloudflare-storage.listBuckets").then((found) => live && setBucketNames(found.map((one) => one.name)), () => live && setBucketNames([]));
    return () => { live = false; };
  }, [measure, call]);

  const partOf = (data: MetricWidget) => { const question = questionOf(data); return question && parts[keyOf(question)]; };
  const body = (data: MetricWidget) => {
    const kind = known(data.metric);
    if (!kind) return <p className={`${BEM}__unknown flex h-full items-center justify-center text-center opacity-70`}>This version does not know this metric</p>;
    const part = partOf(data);
    if (!part) return <CfLinesSkeleton label={`Reading ${titleOf(data)}`} />;
    if (part.missing) return <p className={`${BEM}__missing flex h-full items-center justify-center text-center opacity-70`}>No permission to read this</p>;
    if (part.error) return <p role="alert" className={`${BEM}__failed flex h-full items-center justify-center overflow-auto text-center text-destructive`}>{part.error}</p>;
    return kind.show(part.data as never, { days, call, bucketNames });
  };
  const beside = (data: MetricWidget) => {
    const own = inWords(data.filter);
    const loaded = partOf(data)?.data;
    const unit = loaded && known(data.metric)?.unit?.(loaded as never);
    const text = [own, unit].filter(Boolean).join(" · ");
    return text ? <span className="truncate opacity-70" title={text}>{text}</span> : undefined;
  };

  const saveNow = async (params: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    try { await save({ dashboardId: dashboard.id, ...params }); return true; } catch (e) { setError(cfErrorMessage(e)); return false; } finally { setBusy(false); }
  };
  const about = inWords(filter);

  return (
    <div className={`${BEM} flex h-full flex-col overflow-hidden`} data-rp-id={dashboard.id} data-rp-type="cloudflare.dashboard" data-rp-label={dashboard.name}>
      <CfPageBar bem={BEM}>
        <span className={`${BEM}__name shrink-0 truncate font-medium`}>{dashboard.name}</span>
        <AccountInBar account={account} onManage={onManage} />
        <div className="flex-1" />
        {editing ? (
          <>
            <Button variant="ghost" size="sm" aria-label="Undo" title="Undo" disabled={!history.canUndo} onClick={history.undo}><Undo2 className="h-3.5 w-3.5" /></Button>
            <Button variant="ghost" size="sm" aria-label="Redo" title="Redo" disabled={!history.canRedo} onClick={history.redo}><Redo2 className="h-3.5 w-3.5" /></Button>
            <Button variant="ghost" size="sm" disabled={busy} title="Back to the metrics that fit" onClick={() => void saveNow({ reset: true })}><RotateCcw className="mr-1 h-3.5 w-3.5" /> Reset</Button>
            <Button variant="outline" size="sm" onClick={() => setTarget({ kind: "row", before: null })}><Plus className="mr-1 h-3.5 w-3.5" /> Add metric</Button>
            <Button size="sm" onClick={() => setEditing(false)}><Check className="mr-1 h-3.5 w-3.5" /> Done</Button>
          </>
        ) : (
          <>
            <Button variant="ghost" size="sm" aria-label="Filter" title="Filter" onClick={() => { setError(null); setFiltering("dashboard"); }}><ListFilter className="h-3.5 w-3.5" /></Button>
            <Select value={String(days)} onValueChange={(value) => void saveNow({ days: Number(value) })} disabled={busy}>
              <SelectTrigger className={`${BEM}__period h-7 w-40 whitespace-nowrap`} aria-label="Period"><SelectValue /></SelectTrigger>
              <SelectContent>{[...new Set([...PERIODS, days])].sort((a, b) => a - b).map((count) => <SelectItem key={count} value={String(count)}>Last {count} days</SelectItem>)}</SelectContent>
            </Select>
            <Button variant="ghost" size="sm" aria-label="Refresh" title={readAt ? `Refresh. Read at ${new Date(readAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : "Refresh"} onClick={refresh} disabled={reading}><RefreshCw className={`h-3.5 w-3.5 ${reading ? "animate-spin" : ""}`} /></Button>
            <Button variant="ghost" size="sm" aria-label="Edit" title="Edit the dashboard" onClick={() => setEditing(true)}><Pencil className="h-3.5 w-3.5" /></Button>
          </>
        )}
      </CfPageBar>

      {about && (
        <button type="button" className={`${BEM}__about flex shrink-0 items-center gap-2 border-b border-border px-3 py-1.5 text-left hover:bg-muted`} title="Change the filter" onClick={() => { setError(null); setFiltering("dashboard"); }}>
          <ListFilter className="h-3.5 w-3.5 shrink-0 opacity-70" /><span className="truncate">Only {about}</span>
        </button>
      )}
      {error && !filtering && <p role="alert" className={`${BEM}__error shrink-0 border-b border-border px-3 py-2 text-destructive`}>{error}</p>}
      {missing && (
        <div className={`${BEM}__permission flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border bg-muted px-3 py-2`}>
          <span className="min-w-0 flex-1 basis-80">This connection may not read statistics. An API token needs Account Analytics (Read).</span>
          <Button variant="outline" size="sm" onClick={onManage}>Manage account</Button>
        </div>
      )}

      <div className={`${BEM}__content min-h-0 flex-1 overflow-auto p-4`}>
        {rows.length === 0 && !editing ? (
          <div className={`${BEM}__empty flex h-full flex-col items-center justify-center gap-3`}>
            <p className="opacity-70">Nothing is on this dashboard yet.</p>
            <Button onClick={() => { setEditing(true); setTarget({ kind: "row", before: null }); }}><Plus className="mr-1 h-3.5 w-3.5" /> Add metric</Button>
          </div>
        ) : (
          <DashboardLayout<MetricWidget>
            rows={rows}
            editing={editing}
            onChange={history.change}
            describe={(one) => ({ title: titleOf(one.data), status: beside(one.data) })}
            renderWidget={(one) => body(one.data)}
            widgetMenu={(one) => known(one.data.metric) && <DropdownMenuItem onSelect={() => { setError(null); setFiltering({ id: one.id, data: one.data }); }}><ListFilter className="mr-2 h-3.5 w-3.5" /> Filter and name</DropdownMenuItem>}
            widgetAttributes={(one) => ({ "data-rp-id": one.id, "data-rp-type": "cloudflare.dashboard-metric", "data-rp-label": titleOf(one.data) })}
            onAddWidget={setTarget}
            labels={{ addWidget: "Add metric" }}
          />
        )}
      </div>

      {filtering === "dashboard" ? (
        <FilterModal ctx={ctx} title={`Filter ${dashboard.name}`} note="Each metric follows the fields that fit it. A metric's own filter goes before this one." fields={[...FILTER_FIELDS]} filter={filter} busy={busy} error={error}
          onClose={() => { setFiltering(null); setError(null); }} onSubmit={(next) => void saveNow({ filter: next }).then((done) => done && setFiltering(null))} />
      ) : filtering && (
        <FilterModal ctx={ctx} title={titleOf(filtering.data)} fields={FIELDS_OF[WIDGETS[filtering.data.metric as WidgetId].section]} filter={filtering.data.filter} name={{ own: filtering.data.title ?? "", plain: WIDGETS[filtering.data.metric as WidgetId].title }}
          onClose={() => setFiltering(null)}
          onSubmit={(next, title) => { history.change(setWidgetData<MetricWidget>(filtering.id, () => ({ metric: filtering.data.metric, ...(Object.keys(next).length > 0 && { filter: next }), ...(title && { title }) }))); setFiltering(null); }} />
      )}

      {target && (
        <Modal open onClose={() => setTarget(null)} size="sm" className={`${BEM}__chooser`}>
          <Modal.Header>Add a metric</Modal.Header>
          <Modal.Body className="max-h-[60vh] overflow-y-auto">
            <ul className="flex flex-col">
              {(Object.keys(WIDGETS) as WidgetId[]).map((id) => (
                <li key={id}>
                  <button type="button" className={`${BEM}__choice flex w-full items-center justify-between gap-3 rounded px-2 py-1.5 text-left hover:bg-muted`}
                    onClick={() => { history.change(insertItem(widget<MetricWidget>({ metric: id }), target)); setTarget(null); }}>
                    <span>{WIDGETS[id].title}</span>
                    {shown.some((data) => data.metric === id) && <span className="opacity-70">On the dashboard</span>}
                  </button>
                </li>
              ))}
            </ul>
          </Modal.Body>
        </Modal>
      )}
    </div>
  );
}

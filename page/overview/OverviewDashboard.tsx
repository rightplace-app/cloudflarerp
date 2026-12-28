// The Overview's dashboard (owner, 2026-12-28; mockup approved): the widgets lie in the shared dashboard
// layout the WordPress Applet uses too, and the person arranges them. The arrangement is kept for this Resource.

import { useEffect, useMemo, useRef, useState } from "react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { DashboardLayout, group, insertItem, readRows, row, useLayoutHistory, widget, widgetsOf, type DropTarget, type LayoutChange, type LayoutRow } from "@rightplace/dashboard-layout";
import { Button, Modal, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@rightplace/ui";
import { Check, Pencil, Plus, Redo2, RefreshCw, RotateCcw, Undo2 } from "lucide-react";
import { CfLinesSkeleton } from "../shared/cloudflare/components/CfSkeleton.js";
import { CfPageBar } from "../shared/cloudflare/components/CfPageBar.js";
import { useCfMethods } from "../shared/cloudflare/components/useCfMethods.js";
import { loadKept, saveKept } from "../shared/cloudflare/lib/tablePersistence.js";
import { useUsage, type Section } from "./useUsage.js";
import { isWidget, WIDGETS, type WidgetId } from "./widgets.js";

const BEM = "comp-cloudflare-overview";
const KEPT = "overview:dashboard";
const PERIODS = [7, 14, 30];
type Rows = LayoutRow<WidgetId>[];

const firstRows = (): Rows => {
  const w = (id: WidgetId) => widget<WidgetId>(id);
  return [
    row(group("row", (["requests", "visitors", "failed", "workerRequests", "stored"] as const).map(w), [1, 1, 1, 1, 1]), 132),
    row(group("row", [w("traffic"), w("sites")], [1.5, 1]), 300),
    row(group("row", [w("failing"), w("workerDays"), w("workers")], [1.15, 1, 1.25]), 296),
    row(group("row", [w("buckets"), w("d1Read"), w("objectErrors")], [1.1, 1, 1]), 250),
  ];
};

function useKeptLayout(ctx: AppletCtx) {
  const [kept, setKept] = useState<{ rows: Rows; days: number } | null>(null);
  const latest = useRef(kept);
  latest.current = kept;
  /** What could not be read is not written over. */
  const mayWrite = useRef(false);

  useEffect(() => {
    let live = true;
    loadKept(ctx, KEPT).then(
      (found) => {
        if (!live) return;
        mayWrite.current = true;
        const { rows, days } = (found ?? {}) as { rows?: unknown; days?: unknown };
        setKept({ rows: rows === undefined ? firstRows() : readRows(rows, (data) => (isWidget(data) ? data : null)), days: PERIODS.includes(days as number) ? (days as number) : 14 });
      },
      () => live && setKept({ rows: firstRows(), days: 14 }),
    );
    return () => { live = false; };
  }, [ctx]);

  const change = (next: Partial<{ rows: Rows; days: number }>) => {
    if (!latest.current) return;
    latest.current = { ...latest.current, ...next };
    setKept(latest.current);
    if (mayWrite.current) void saveKept(ctx, KEPT, latest.current).catch(() => {});
  };
  return { kept, change, latest };
}

export function OverviewDashboard({ ctx, status, onManage }: { ctx: AppletCtx; status: React.ReactNode; onManage: () => void }) {
  const { call } = useCfMethods(ctx);
  const { kept, change, latest } = useKeptLayout(ctx);
  const rows = kept?.rows ?? [];
  const days = kept?.days ?? 14;
  const [editing, setEditing] = useState(false);
  const [target, setTarget] = useState<DropTarget | null>(null);
  const history = useLayoutHistory<WidgetId>(rows, (next: LayoutChange<WidgetId>) => change({ rows: next(latest.current?.rows ?? []) }));

  const shown = useMemo(() => widgetsOf(rows).map((one) => one.data), [rows]);
  const sections = useMemo(() => (kept ? [...new Set(shown.map((id) => WIDGETS[id].section))] : []), [kept, shown]);
  const { parts, readAt, reading, refresh } = useUsage(call, days, sections);
  const missing = sections.some((section) => parts[section]?.missing);

  // The names of the buckets, only where statistics do not give their sizes.
  const measure = !!parts.r2?.data && !parts.r2.data.buckets && shown.includes("buckets");
  const [bucketNames, setBucketNames] = useState<string[] | null>(null);
  useEffect(() => {
    if (!measure) return;
    let live = true;
    call<Array<{ name: string }>>("@rightplace/cloudflare-storage.listBuckets").then((found) => live && setBucketNames(found.map((one) => one.name)), () => live && setBucketNames([]));
    return () => { live = false; };
  }, [measure, call]);

  const body = (id: WidgetId) => {
    const part = parts[WIDGETS[id].section as Section];
    if (!part) return <CfLinesSkeleton label={`Reading ${WIDGETS[id].title}`} />;
    if (part.missing) return <p className={`${BEM}__missing flex h-full items-center justify-center text-center opacity-70`}>No permission to read this</p>;
    if (part.error) return <p role="alert" className={`${BEM}__failed flex h-full items-center justify-center overflow-auto text-center text-destructive`}>{part.error}</p>;
    return WIDGETS[id].show(part.data as never, { days, call, bucketNames });
  };
  const unit = (id: WidgetId) => {
    const data = parts[WIDGETS[id].section as Section]?.data;
    return data ? WIDGETS[id].unit?.(data as never) : undefined;
  };

  return (
    <div className={`${BEM} flex h-full flex-col overflow-hidden`}>
      <CfPageBar bem={BEM}>
        <span className="font-medium">Overview</span>
        {status}
        {readAt && <span className={`${BEM}__read ml-1 truncate opacity-70`}>Read at {new Date(readAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span>}
        <div className="flex-1" />
        {editing ? (
          <>
            <Button variant="ghost" size="sm" aria-label="Undo" title="Undo" disabled={!history.canUndo} onClick={history.undo}><Undo2 className="h-3.5 w-3.5" /></Button>
            <Button variant="ghost" size="sm" aria-label="Redo" title="Redo" disabled={!history.canRedo} onClick={history.redo}><Redo2 className="h-3.5 w-3.5" /></Button>
            <Button variant="ghost" size="sm" onClick={() => history.change(firstRows)}><RotateCcw className="mr-1 h-3.5 w-3.5" /> Reset</Button>
            <Button variant="outline" size="sm" onClick={() => setTarget({ kind: "row", before: null })}><Plus className="mr-1 h-3.5 w-3.5" /> Add metric</Button>
            <Button size="sm" onClick={() => setEditing(false)}><Check className="mr-1 h-3.5 w-3.5" /> Done</Button>
          </>
        ) : (
          <>
            <Select value={String(days)} onValueChange={(value) => change({ days: Number(value) })}>
              <SelectTrigger className={`${BEM}__period h-7 w-40 whitespace-nowrap`} aria-label="Period"><SelectValue /></SelectTrigger>
              <SelectContent>{PERIODS.map((count) => <SelectItem key={count} value={String(count)}>Last {count} days</SelectItem>)}</SelectContent>
            </Select>
            <Button variant="ghost" size="sm" onClick={refresh} disabled={reading}><RefreshCw className={`mr-1 h-3.5 w-3.5 ${reading ? "animate-spin" : ""}`} /> Refresh</Button>
            <Button variant="ghost" size="sm" onClick={() => setEditing(true)} disabled={!kept}><Pencil className="mr-1 h-3.5 w-3.5" /> Edit</Button>
          </>
        )}
      </CfPageBar>

      {missing && (
        <div className={`${BEM}__permission flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border bg-muted px-3 py-2`}>
          <span className="min-w-0 flex-1 basis-80">
            This connection may not read statistics. An API token needs Account Analytics (Read) and Zone Analytics (Read). A Cloudflare sign-in made before RightPlace asked for statistics has to be made again.
          </span>
          <Button variant="outline" size="sm" onClick={onManage}>Open Cloud accounts</Button>
        </div>
      )}

      <div className={`${BEM}__content min-h-0 flex-1 overflow-auto p-4`}>
        {kept ? (
          <DashboardLayout<WidgetId>
            rows={rows}
            editing={editing}
            onChange={history.change}
            describe={(one) => ({ title: WIDGETS[one.data].title, status: unit(one.data) ? <span className="opacity-70">{unit(one.data)}</span> : undefined })}
            renderWidget={(one) => body(one.data)}
            widgetAttributes={(one) => ({ "data-rp-id": one.id, "data-rp-type": "cloudflare.dashboard-metric", "data-rp-label": WIDGETS[one.data].title })}
            onAddWidget={setTarget}
            labels={{ addWidget: "Add metric" }}
          />
        ) : <CfLinesSkeleton label="Reading the dashboard" />}
      </div>

      {target && (
        <Modal open onClose={() => setTarget(null)} size="sm" className={`${BEM}__chooser`}>
          <Modal.Header>Add a metric</Modal.Header>
          <Modal.Body className="max-h-[60vh] overflow-y-auto">
            <ul className="flex flex-col">
              {(Object.keys(WIDGETS) as WidgetId[]).map((id) => (
                <li key={id}>
                  <button type="button" className={`${BEM}__choice flex w-full items-center justify-between gap-3 rounded px-2 py-1.5 text-left hover:bg-muted`}
                    onClick={() => { history.change(insertItem(widget<WidgetId>(id), target)); setTarget(null); }}>
                    <span>{WIDGETS[id].title}</span>
                    {shown.includes(id) && <span className="opacity-70">On the dashboard</span>}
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

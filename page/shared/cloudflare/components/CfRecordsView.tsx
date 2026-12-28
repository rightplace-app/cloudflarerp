// A Cloudflare list the way People shows its directory: a Smart Table with saved views, sorting,
// filters and search, an Open button on the row under the pointer, and a drawer beside the table
// with the item's details and its form.
//
// Differences from People, because these rows are live infrastructure: cells are not edited in
// place (a slip would change DNS at once), and the drawer never moves to another item by itself
// when the rows change, nor while it holds unsaved changes.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, MouseEvent as ReactMouseEvent, ReactNode } from "react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { SmartTable, type ColumnDef } from "@rightplace/smart-table";
import { Button, ResizeHandle, type ContextMenuItem } from "@rightplace/ui";
import { Loader2, PanelRight, Plus, RefreshCw, Trash2, type LucideIcon } from "lucide-react";
import { DEFAULT_PANEL_WIDTH, clampPanelWidth, loadPanelWidth, savePanelWidth } from "../lib/tablePersistence.js";
import { CfTableSkeleton } from "./CfSkeleton.js";
import { CfDrawer } from "./CfDrawer.js";
import { ConfirmModal } from "./ConfirmModal.js";
import type { CfList } from "./useCfData.js";
import type { DraftGuard } from "./useDraftGuard.js";
import { useTablePersistence } from "./useTablePersistence.js";

export interface CfRecordsViewProps<T> {
  ctx: AppletCtx;
  bem: string; // e.g. "comp-cloudflare-dns__zones"
  rpType: string; // e.g. "cloudflare.zone"
  resourceId: string;
  /** Where this table's views are kept. Another key is another table. */
  storageKey: string;
  /** Name of the first saved view, e.g. "All zones". */
  viewLabel: string;
  icon: LucideIcon;
  list: CfList<T>;
  rowKey: keyof T & string;
  rowLabel: (row: T) => string;
  /** The first column names the row and carries the Open button. */
  columns: ColumnDef<T>[];
  emptyText: string;
  busy: boolean;
  runAction: (fn: () => Promise<void>) => Promise<void>;
  draft: DraftGuard;
  /** Takes the last action's error off the page: the next one starts. */
  clearError: () => void;
  onRefresh: () => void;
  /** Cells are edited in place; what is typed goes to `onEdit`, never to Cloudflare. A click then only chooses a cell. */
  editing?: { onEdit: (changes: Array<{ id: string; field: string; value: unknown }>) => void; resetKey: number };
  /** The button at the end of a row, in place of asking and deleting. */
  rowAction?: { of: (row: T) => { label: string; icon: LucideIcon }; run: (row: T) => void };
  rowClass?: (row: T) => string;
  /** More buttons before Add. */
  tools?: ReactNode;
  /** Over the table, e.g. what is not sent yet. */
  bar?: ReactNode;
  /** An item somebody asked for from outside (null: none, the whole list). A new `asked` asks again. */
  request?: { id: string | null; asked: number };
  /** The item in the drawer changed. */
  onShown?: (item: { id: string; label: string } | null) => void;
  /** Another list this row leads to (a zone's records). */
  child?: { label: string; open: (row: T) => void };
  /** A row that is a place of its own (a folder): opening it goes there, and it has no details. */
  enter?: { is: (row: T) => boolean; go: (row: T) => void };
  /** Rows without the button at their end. */
  keeps?: (row: T) => boolean;
  /** Asked first, then run; the list is read again by the caller. */
  remove?: (row: T) => { title: string; message: string; run: () => Promise<void> };
  add?: { label: string; title: string; render: (done: () => void) => ReactNode };
  renderDetail: (row: T, api: { askRemove: () => void }) => ReactNode;
}

type Target = { id: string } | "add" | null;

const MOVE_KEYS = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Tab", "Enter", "Home", "End", "PageUp", "PageDown"]);
const HOVER_BUTTON =
  "hidden group-hover/cfrow:inline-flex shrink-0 items-center gap-0.5 px-1.5 py-0.5 rounded font-medium leading-none bg-foreground/[0.06] hover:bg-foreground/10 whitespace-nowrap cursor-pointer";

// On the Storage page the kit's db-table stylesheet loads after smart-table's and takes the lines
// between cells away (`.border-transparent` again, without the sides). This names them once more.
const CELL_LINES = "[&_td.border-b-border]:border-b-border [&_td.border-r-border]:border-r-border";

export function CfRecordsView<T>(props: CfRecordsViewProps<T>) {
  return <RecordsTable key={props.storageKey} {...props} />;
}

function RecordsTable<T>({
  ctx, bem, rpType, resourceId, storageKey, viewLabel, icon, list, rowKey, rowLabel, columns, emptyText,
  busy, runAction, draft, clearError, onRefresh, child, remove, add, renderDetail, request, onShown, editing, rowAction, rowClass, tools, bar, enter, keeps,
}: CfRecordsViewProps<T>) {
  const { rows } = list;
  const idOf = useCallback((row: T) => String(row[rowKey]), [rowKey]);
  const table = useTablePersistence(ctx, storageKey, viewLabel);

  const [target, setTargetState] = useState<Target>(null);
  const [locate, setLocate] = useState<{ key: string; nonce: number } | null>(null);
  const [removing, setRemoving] = useState<T | null>(null);
  const { setFocusedId, hydrated } = table;

  const setTarget = useCallback(
    (next: Target) => {
      setTargetState(next);
      setFocusedId(next && next !== "add" ? next.id : null);
    },
    [setFocusedId],
  );
  // The item that was open last time, once.
  const seeded = useRef(false);
  const answered = useRef(0);
  useEffect(() => {
    if (!hydrated || seeded.current) return;
    seeded.current = true;
    if (table.initial.focusedId && !answered.current) setTargetState({ id: table.initial.focusedId });
  }, [hydrated, table.initial]);
  // What was asked for goes before the item of last time.
  const asked = request?.asked ?? 0;
  const wantedId = request?.id ?? null;
  useEffect(() => {
    if (!hydrated || asked === answered.current) return;
    answered.current = asked;
    setTarget(wantedId === null ? null : { id: wantedId });
    if (wantedId !== null) setLocate((last) => ({ key: wantedId, nonce: (last?.nonce ?? 0) + 1 }));
  }, [hydrated, asked, wantedId, setTarget]);

  // Cells are drawn by column definitions that stay the same between renders.
  const actions = useRef({ child, remove, setRemoving, draft, rowAction, enter, keeps, rows });
  actions.current = { child, remove, setRemoving, draft, rowAction, enter, keeps, rows };
  const enterable = useCallback((id: string) => actions.current.rows.find((row) => idOf(row) === id && actions.current.enter?.is(row)), [idOf]);
  const shownTarget = useRef(target);
  shownTarget.current = target;
  const open = useCallback(
    (id: string) => {
      const place = enterable(id);
      if (place) return draft.guard(() => actions.current.enter?.go(place));
      const now = shownTarget.current;
      if (now && now !== "add" && now.id === id) return;
      draft.guard(() => setTarget({ id }));
    },
    [draft, setTarget, enterable],
  );
  /** A cell was chosen: the drawer follows, unless it holds unsaved changes. */
  const follow = useCallback((id: string) => { if (!draft.isHeld()) setTarget({ id }); }, [draft, setTarget]);

  const editable = !!editing;
  const onCellClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.shiftKey || event.metaKey || event.ctrlKey || !(event.target instanceof Element)) return;
    if (event.target.closest("button, a, input, textarea, [role=button], [contenteditable=true]")) return;
    const id = event.target.closest<HTMLTableCellElement>("td[data-row-key]")?.dataset.rowKey;
    if (id && enterable(id)) open(id);
    else if (id && (!editing || shownTarget.current)) follow(id);
  };

  // The table also reports a new active cell when its rows were sorted or read again and another row
  // took the place of the chosen one. Only a move the user made with the keyboard is followed.
  const movedByKey = useRef(false);
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const inGrid = event.target instanceof Element && event.target.closest(".comp-smart-table__scroll") && !event.target.closest("input, textarea, button");
    if (!inGrid || !MOVE_KEYS.has(event.key)) return;
    movedByKey.current = true;
    setTimeout(() => (movedByKey.current = false), 50);
  };
  const onActiveCell = useCallback((info: { rowKey: string } | null) => {
    if (!info || !movedByKey.current) return;
    movedByKey.current = false;
    if ((!editable || shownTarget.current) && !enterable(info.rowKey)) follow(info.rowKey);
  }, [follow, editable, enterable]);

  const openRow = useRef(open);
  openRow.current = open;
  const openChild = useCallback((row: T) => actions.current.draft.guard(() => actions.current.child?.open(row)), []);
  const childLabel = child?.label;
  const removable = !!remove || !!rowAction;
  const actOn = useCallback((row: T) => (actions.current.rowAction ? actions.current.rowAction.run(row) : actions.current.setRemoving(row)), []);
  const tableColumns = useMemo<ColumnDef<T>[]>(() => {
    const [name, ...rest] = columns;
    const named: ColumnDef<T> = {
      ...name,
      cell: (cell) => (
        <div className={`${bem}-name flex min-w-0 items-center gap-1.5`}>
          <span className="min-w-0 flex-1 truncate font-medium">{name.cell ? name.cell(cell) : String(cell.value ?? "")}</span>
          {childLabel && (
            <button type="button" className={`${bem}-child-btn ${HOVER_BUTTON}`} style={{ fontSize: "10px" }} onClick={(e) => { e.stopPropagation(); openChild(cell.row); }}>
              {childLabel}
            </button>
          )}
          <button type="button" title="Open details" className={`${bem}-open-btn ${HOVER_BUTTON}`} style={{ fontSize: "10px" }} onClick={(e) => { e.stopPropagation(); openRow.current(idOf(cell.row)); }}>
            Open
          </button>
        </div>
      ),
    };
    if (!removable) return [named, ...rest];
    return [named, ...rest, {
      id: "actions",
      header: "",
      accessorFn: () => "",
      width: 44,
      minWidth: 44,
      sortable: false,
      filterable: false,
      hideable: false,
      editable: false,
      cell: ({ row }) => {
        if (actions.current.keeps?.(row)) return null;
        const { label, icon: Icon } = actions.current.rowAction?.of(row) ?? { label: "Delete", icon: Trash2 };
        return (
          <button type="button" title={label} aria-label={label} className={`${bem}-delete-btn flex h-6 w-6 items-center justify-center rounded hover:bg-destructive/10`} onClick={(e) => { e.stopPropagation(); actOn(row); }}>
            <Icon size={13} className="opacity-70" />
          </button>
        );
      },
    }];
  }, [columns, bem, childLabel, removable, idOf, openChild, actOn]);

  const rowMenu = useCallback(
    ({ rowKey: id }: { rowKey: string | null }): ContextMenuItem[] => {
      const row = id === null ? undefined : rows.find((r) => idOf(r) === id);
      if (!row) return [];
      const items: ContextMenuItem[] = [{ label: "Open", icon: PanelRight, onAction: () => open(idOf(row)) }];
      if (childLabel) items.push({ label: childLabel, icon, onAction: () => openChild(row) });
      const action = actions.current.rowAction?.of(row) ?? { label: "Delete", icon: Trash2 };
      if (removable && !actions.current.keeps?.(row)) items.push({ ...action, danger: action.icon === Trash2, onAction: () => actOn(row) });
      return items;
    },
    [rows, idOf, open, childLabel, icon, openChild, removable, actOn],
  );

  // ── Drawer ────────────────────────────────────────────────────────────────
  const [width, setWidth] = useState(DEFAULT_PANEL_WIDTH);
  useEffect(() => {
    let live = true;
    loadPanelWidth(ctx).then((kept) => live && setWidth(kept), () => {});
    return () => { live = false; };
  }, [ctx]);
  const startResize = (event: ReactMouseEvent) => {
    event.preventDefault();
    const from = event.clientX;
    let latest = width;
    const move = (e: MouseEvent) => {
      latest = clampPanelWidth(width + (from - e.clientX));
      setWidth(latest);
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      void savePanelWidth(ctx, latest).catch(() => {});
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
  };

  const targetId = target && target !== "add" ? target.id : null;
  const found = targetId === null ? undefined : rows.find((row) => idOf(row) === targetId);
  // An item that went away while it was being edited stays until the user leaves it.
  const lastShown = useRef<T | undefined>(undefined);
  const shown = found ?? (targetId !== null && draft.isHeld() && lastShown.current && idOf(lastShown.current) === targetId ? lastShown.current : undefined);
  lastShown.current = shown;
  const close = () => draft.guard(() => setTarget(null));
  // Told once the table has settled on a drawer, not while it is still finding out.
  const shownId = shown ? idOf(shown) : null;
  const shownLabel = shown ? rowLabel(shown) : "";
  const settled = hydrated && list.ready && (targetId === null || shownId !== null);
  useEffect(() => {
    if (settled) onShown?.(shownId === null ? null : { id: shownId, label: shownLabel });
  }, [settled, shownId, shownLabel, onShown]);
  const adding = target === "add" ? add : undefined;

  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const removal = removing && remove?.(removing);
  const confirmRemoval = () => {
    if (!removal || !removing) return;
    const id = idOf(removing);
    setRemoving(null);
    void runAction(async () => {
      await removal.run();
      const now = shownTarget.current;
      if (mounted.current && now && now !== "add" && now.id === id) setTarget(null);
    });
  };

  return (
    <div className={`${bem} comp-cloudflare-records flex h-full min-h-0`}>
      <div className="flex min-w-0 flex-1 flex-col">
      {bar}
      <div
        className={`comp-cloudflare-records__table min-h-0 flex-1 ${CELL_LINES} [&_.smart-table>.border-b]:border-header-border [&_.smart-table>.border-t]:border-header-border [&_.smart-table>.border-t>.border-t]:border-header-border [&_.smart-table]:[--card-foreground:var(--foreground)] [&_.smart-table]:[--card:var(--background)]`}
        onClick={onCellClick}
        onKeyDownCapture={onKey}
      >
        {hydrated && list.ready ? (
          <SmartTable<T>
            data={rows}
            columns={tableColumns}
            rowKey={rowKey}
            rowClassName={rowClass ? (row) => `group/cfrow ${rowClass(row)}` : "group/cfrow"}
            {...(editing && {
              editable: true,
              trackChanges: false,
              enableFillHandle: true,
              resetChangesKey: editing.resetKey,
              onCellEdit: (id: string, field: string, value: unknown) => editing.onEdit([{ id, field, value }]),
              onPasteCells: (cells: Array<{ rowKey: string; columnId: string; value: string }>) => editing.onEdit(cells.map((c) => ({ id: c.rowKey, field: c.columnId, value: c.value }))),
            })}
            rowHeight={32}
            sortable
            filterable
            resizable
            searchable
            virtualized={rows.length > 100}
            fitParent
            borderless
            views
            controlledViews={table.views}
            activeViewId={table.activeViewId}
            onViewsChange={table.onViewsChange}
            onActiveViewIdChange={table.onActiveViewIdChange}
            initialActiveRange={table.activeRange}
            onCellRangeChange={table.onActiveRangeChange}
            initialScrollTop={table.initial.scrollTop}
            initialScrollLeft={table.initial.scrollLeft}
            onScrollChange={table.onScrollChange}
            onActiveCellChange={onActiveCell}
            scrollToRow={locate}
            contextMenuExtra={rowMenu}
            loading={list.loading}
            emptyMessage={rows.length ? "Nothing matches the search and filters." : list.error ? "The list could not be read." : emptyText}
            rowAnchor={(row) => ({ type: rpType, label: rowLabel(row), source: resourceId })}
            toolbarRight={
              <div className="comp-cloudflare-records__toolbar flex items-center gap-2">
                <Button size="sm" variant="outline" className="comp-cloudflare-records__refresh gap-1.5" onClick={() => { clearError(); onRefresh(); }} disabled={busy || list.loading}>
                  {list.loading ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
                  Refresh
                </Button>
                {tools}
                {add && (
                  <Button size="sm" className="comp-cloudflare-records__add gap-1.5" onClick={() => { if (target !== "add") draft.guard(() => { clearError(); setTarget("add"); }); }} disabled={busy}>
                    <Plus size={14} />
                    {add.label}
                  </Button>
                )}
              </div>
            }
            showFooter
            showFooterStats
          />
        ) : (
          <CfTableSkeleton columns={columns.map((column) => ({ name: String(column.header ?? ""), width: column.width }))} label={`Loading ${viewLabel.toLowerCase()}`} />
        )}
      </div>
      </div>

      {(adding || shown) && (
        <div className={`${bem}-panel comp-cloudflare-records__panel relative min-w-0 shrink-0 border-l-[0.5px] border-header-border`} style={{ width, maxWidth: "75%" }}>
          <ResizeHandle edge="left" role="separator" aria-orientation="vertical" title="Drag to resize" onMouseDown={startResize} />
          <CfDrawer
            key={`${draft.discards}:${adding ? "add" : `item:${targetId}`}`}
            icon={icon}
            title={adding ? adding.title : rowLabel(shown as T)}
            onLocate={adding ? undefined : () => setLocate((last) => ({ key: targetId as string, nonce: (last?.nonce ?? 0) + 1 }))}
            onClose={close}
          >
            {adding ? adding.render(() => setTarget(null)) : renderDetail(shown as T, { askRemove: () => setRemoving(shown as T) })}
          </CfDrawer>
        </div>
      )}

      {removal && (
        <ConfirmModal title={removal.title} message={removal.message} busy={busy} onClose={() => setRemoving(null)} onConfirm={confirmRemoval} />
      )}
    </div>
  );
}

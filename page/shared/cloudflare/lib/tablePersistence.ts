// What a table keeps between visits: its views, the selected cells, the open item and the scroll
// position. The same shape and behaviour as People's (`people/page/lib/tablePersistence.ts`),
// kept per Cloudflare Resource because the rows are that Resource's. The Resource is part of the
// key: Core keeps one value per key and uses `resourceId` only to clean up with the Resource.

import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import type { TableView } from "@rightplace/smart-table";

export interface ActiveRange {
  minRow: number;
  maxRow: number;
  minCol: number;
  maxCol: number;
}

export interface TableState {
  /** Saved views (columns, sort, filters and widths of each). */
  views: TableView[];
  activeViewId: string | null;
  activeRange: ActiveRange | null;
  /** Key of the row the drawer shows. */
  focusedId: string | null;
  scrollTop: number;
  scrollLeft: number;
}

const PANEL_WIDTH_KEY = "panelWidth";
const ANYWHERE = { placeId: "", paneId: "", tabId: "", resourceId: "", projectId: "" } as const;
export const DEFAULT_PANEL_WIDTH = 380;
export const MIN_PANEL_WIDTH = 300;
export const MAX_PANEL_WIDTH = 640;

const placeOf = (ctx: AppletCtx, storageKey: string) => {
  const resourceId = ctx.resourceId ?? "";
  return { ...ANYWHERE, resourceId, scopeKey: `${storageKey}@${resourceId}` };
};

/** `viewLabel` names the one view a table starts with. */
export function emptyTableState(viewLabel: string): TableState {
  return {
    views: [{ id: "default", label: viewLabel, sort: null, filters: [], columnOrder: [], columnWidths: {}, pinState: {} }],
    activeViewId: "default",
    activeRange: null,
    focusedId: null,
    scrollTop: 0,
    scrollLeft: 0,
  };
}

/** Throws when the state could not be read: that is not the same as nothing being kept. */
export async function loadTableState(ctx: AppletCtx, storageKey: string, viewLabel: string): Promise<TableState> {
  const empty = emptyTableState(viewLabel);
  const raw = await ctx.sdk.appletState?.get(placeOf(ctx, storageKey));
  if (raw == null) return empty;
  try {
    const p = JSON.parse(raw) as Partial<TableState>;
    // The table puts columns a view does not know yet at its end. Without a place of its own the button
    // column is among them, so a column added later stands before it.
    const views = (Array.isArray(p.views) && p.views.length ? p.views : empty.views)
      .map((view) => ({ ...view, columnOrder: (view.columnOrder ?? []).filter((id) => id !== "actions") }));
    return {
      views,
      activeViewId: typeof p.activeViewId === "string" ? p.activeViewId : views[0].id,
      activeRange: p.activeRange && typeof p.activeRange === "object" ? p.activeRange : null,
      focusedId: typeof p.focusedId === "string" ? p.focusedId : null,
      scrollTop: typeof p.scrollTop === "number" ? p.scrollTop : 0,
      scrollLeft: typeof p.scrollLeft === "number" ? p.scrollLeft : 0,
    };
  } catch {
    return empty;
  }
}

export async function saveTableState(ctx: AppletCtx, storageKey: string, state: TableState): Promise<void> {
  await ctx.sdk.appletState?.set({ ...placeOf(ctx, storageKey), valueJson: JSON.stringify(state) });
}

export function clampPanelWidth(width: number): number {
  return Math.min(MAX_PANEL_WIDTH, Math.max(MIN_PANEL_WIDTH, width));
}

export async function loadPanelWidth(ctx: AppletCtx): Promise<number> {
  const raw = await ctx.sdk.appletState?.get({ ...ANYWHERE, scopeKey: PANEL_WIDTH_KEY });
  const width = raw == null ? NaN : Number(raw);
  return Number.isFinite(width) ? clampPanelWidth(width) : DEFAULT_PANEL_WIDTH;
}

export async function savePanelWidth(ctx: AppletCtx, width: number): Promise<void> {
  await ctx.sdk.appletState?.set({ ...ANYWHERE, scopeKey: PANEL_WIDTH_KEY, valueJson: String(clampPanelWidth(width)) });
}

/** Any other JSON kept for this Cloudflare Resource. Null when nothing is kept or it is not JSON; throws when it could not be read. */
export async function loadKept(ctx: AppletCtx, key: string): Promise<unknown> {
  const raw = await ctx.sdk.appletState?.get(placeOf(ctx, key));
  try { return raw == null ? null : JSON.parse(raw); } catch { return null; }
}

export async function saveKept(ctx: AppletCtx, key: string, value: unknown): Promise<void> {
  if (!ctx.sdk.appletState) throw new Error("nothing can be kept here");
  await ctx.sdk.appletState.set({ ...placeOf(ctx, key), valueJson: JSON.stringify(value) });
}

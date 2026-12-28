// The Cloudflare menu in RightPlace's left sidebar (`ctx.sdk.workspaces.setSidebar`).
// Every page of the Applet (the overview and each module) sets the same model, so the
// menu stays while the user moves between them. Pure: `CloudflareFrame` owns the state.
//
// Storage is one module with four menus of its own: R2, D1, KV and Hyperdrive. R2, D1 and
// Hyperdrive open to their buckets, databases and configs; KV has too many for that. The folders of a
// bucket are not here: its page has a sidebar of its own for them (owner, 2026-12-27).

import type { SidebarItem, SidebarModel } from "@rightplace/applet-sdk/v2";
import { MAIN_DASHBOARD, type DashboardName } from "./dashboards.js";

export const OVERVIEW_ID = "cloudflare-core";
export const STORAGE_SLUG = "cloudflare-storage";
export const MAIN_BLOCK = "cloudflare-main";
/** The + at the end of the Overview row (owner, 2026-12-28). */
export const NEW_DASHBOARD = "new-dashboard";
const DASHBOARD_ROW = "dashboard:";
const MODULES_BLOCK = "cloudflare-modules";
export const STORAGE_BLOCK = "cloudflare-storage-menu";

export interface CloudflareModule {
  /** Member slug, as in `@rightplace/<slug>`. */
  slug: string;
  label: string;
  icon: string;
}

/** The members, in `subOrder`. Keep in step with modules/<name>/applet.json. */
export const CLOUDFLARE_MODULES: readonly CloudflareModule[] = [
  { slug: "cloudflare-dns", label: "DNS", icon: "Globe" },
  { slug: STORAGE_SLUG, label: "Storage", icon: "Database" },
  { slug: "cloudflare-workers", label: "Workers", icon: "Zap" },
  { slug: "cloudflare-tunnels", label: "Tunnels", icon: "Waypoints" },
  { slug: "cloudflare-security", label: "Zero Trust", icon: "Shield" },
];

export const WORKERS_SLUG = "cloudflare-workers";
/** Pages is part of the Workers module and has a menu of its own (owner, 2026-12-28). */
export const PAGES_ROW = "cloudflare-pages";

export type StorageSection = "r2" | "d1" | "kv" | "hyperdrive";

/** Where the Storage page is: a whole list, one item of it, or a folder in a bucket (`2026/12/`). */
export interface StoragePlace { section: StorageSection; item?: string; label?: string; folder?: string }

export interface StorageChild { id: string; label: string }
export type StorageChildren = Partial<Record<StorageSection, StorageChild[]>>;

export const STORAGE_SECTIONS: ReadonlyArray<{
  id: StorageSection; label: string; icon: string;
  /** The icon of its items in the menu, and the method that lists them; without one it does not open. */
  children?: { icon: string; method: string; read: (row: Record<string, unknown>) => StorageChild };
}> = [
  { id: "r2", label: "R2", icon: "Archive", children: { icon: "Folder", method: "listBuckets", read: (b) => ({ id: String(b.name), label: String(b.name) }) } },
  { id: "d1", label: "D1", icon: "Database", children: { icon: "Database", method: "listD1Databases", read: (d) => ({ id: String(d.uuid), label: String(d.name) }) } },
  { id: "kv", label: "KV", icon: "Key" },
  { id: "hyperdrive", label: "Hyperdrive", icon: "Gauge", children: { icon: "Plug", method: "listHyperdriveConfigs", read: (c) => ({ id: String(c.id), label: String(c.name) }) } },
];

/** The menu shows this many items under one parent; the page lists all. */
const MOST_CHILDREN = 100;

export interface StorageMenu {
  expanded: StorageSection[];
  children: StorageChildren;
  loading: StorageSection[];
  /** Lists that could not be read. */
  failed: StorageSection[];
}
export const EMPTY_STORAGE_MENU: StorageMenu = { expanded: [], children: {}, loading: [], failed: [] };

const rowId = (place: StoragePlace) => (place.item === undefined ? place.section : `${place.section}:${place.item}`);

export type ConnectionState = "loading" | "none" | "assigned" | "error";

function storageItem({ id, label, icon, children }: (typeof STORAGE_SECTIONS)[number], menu: StorageMenu): SidebarItem {
  if (!children) return { id, label, icon };
  const known = menu.children[id];
  const note = (text: string): SidebarItem[] => [{ id: `${id}/note`, label: text, muted: true, icon: "Info" }];
  return {
    id, label, icon, kind: "group",
    ...(menu.failed.includes(id) ? { children: note("Could not be read") }
      : known && {
        children: known.length === 0 ? note("None yet") : [
          ...known.slice(0, MOST_CHILDREN).map((child) => ({ id: rowId({ section: id, item: child.id }), label: child.label, icon: children.icon })),
          ...(known.length > MOST_CHILDREN ? note(`${known.length - MOST_CHILDREN} more in the list`) : []),
        ],
      }),
  };
}

/** The dashboard a row of the first block stands for; null for a row that is none. */
export function dashboardOf(rowId: string): string | null {
  return rowId === OVERVIEW_ID ? MAIN_DASHBOARD : rowId.startsWith(DASHBOARD_ROW) ? rowId.slice(DASHBOARD_ROW.length) : null;
}

export function cloudflareSidebarModel(input: {
  title?: string;
  activeSlug: string;
  connection: ConnectionState;
  storage?: StorageMenu;
  place?: StoragePlace | null;
  /** The Workers module shows its Pages half. */
  onPages?: boolean;
  /** The dashboards, the Overview among them, and the one the Overview page shows. */
  dashboards?: DashboardName[];
  dashboard?: string;
}): SidebarModel {
  const { activeSlug, connection, storage = EMPTY_STORAGE_MENU, place, onPages, dashboards = [], dashboard = MAIN_DASHBOARD } = input;
  const onStorage = activeSlug === STORAGE_SLUG;
  // An item the menu does not show (a KV namespace, a closed parent) is marked by its parent.
  const shown = place && place.item !== undefined && storage.expanded.includes(place.section)
    && storage.children[place.section]?.slice(0, MOST_CHILDREN).some((child) => child.id === place.item);
  return {
    title: input.title || "Cloudflare",
    icon: "Cloud",
    ...(connection === "none" ? { status: { text: "Not connected", tone: "attention" as const } } : {}),
    body: [
      {
        type: "list",
        id: MAIN_BLOCK,
        selected: activeSlug !== OVERVIEW_ID ? [] : [dashboard === MAIN_DASHBOARD ? OVERVIEW_ID : `${DASHBOARD_ROW}${dashboard}`],
        items: [
          { id: OVERVIEW_ID, label: "Overview", icon: "LayoutDashboard", ...(connection === "assigned" && { actions: [{ id: NEW_DASHBOARD, icon: "Plus", label: "New dashboard" }] }) },
          ...dashboards.filter(({ id }) => id !== MAIN_DASHBOARD).map(({ id, name }) => ({ id: `${DASHBOARD_ROW}${id}`, label: name, icon: "ChartNoAxesColumn", indent: 1 })),
        ],
      },
      { type: "divider", id: "cloudflare-divider" },
      {
        type: "list",
        id: MODULES_BLOCK,
        selected: activeSlug === OVERVIEW_ID || onStorage ? [] : [activeSlug === WORKERS_SLUG && onPages ? PAGES_ROW : activeSlug],
        items: CLOUDFLARE_MODULES.filter(({ slug }) => slug !== STORAGE_SLUG).flatMap(({ slug, label, icon }) => [
          { id: slug, label, icon },
          ...(slug === WORKERS_SLUG ? [{ id: PAGES_ROW, label: "Pages", icon: "Layers" }] : []),
        ]),
      },
      {
        type: "section",
        id: "cloudflare-storage",
        label: "Storage",
        content: {
          type: "tree",
          id: STORAGE_BLOCK,
          selected: onStorage && place ? [shown ? rowId(place) : place.section] : [],
          expanded: storage.expanded,
          loading: storage.loading,
          items: STORAGE_SECTIONS.map((section) => storageItem(section, storage)),
        },
      },
    ],
  };
}

/** The place a row of the Storage menu stands for; null for a row that is none. */
export function storagePlaceOf(id: string, children: StorageChildren): StoragePlace | null {
  const at = id.search(/[:/]/);
  const section = STORAGE_SECTIONS.find((s) => s.id === (at < 0 ? id : id.slice(0, at)))?.id;
  if (!section) return null;
  if (at < 0 || id[at] === "/") return { section };
  const item = id.slice(at + 1);
  return { section, item, label: children[section]?.find((child) => child.id === item)?.label ?? item };
}

const modulePath = (slug: string, resourceId: string) => `/tab/applet/@rightplace/${slug}/${resourceId}`;

/** What `openResource` opens for a sidebar row; null for a row of another block. */
export function cloudflareRowRequest(blockId: string, id: string, resourceId: string) {
  if (blockId === MAIN_BLOCK && dashboardOf(id) !== null) return { resourceId };
  if (blockId === STORAGE_BLOCK) return { resourceId, tabPath: modulePath(STORAGE_SLUG, resourceId) };
  if (blockId === MODULES_BLOCK && id === PAGES_ROW) return { resourceId, tabPath: modulePath(WORKERS_SLUG, resourceId) };
  if (blockId === MODULES_BLOCK && CLOUDFLARE_MODULES.some((m) => m.slug === id)) return { resourceId, tabPath: modulePath(id, resourceId) };
  return null;
}

/** What one page hands the next (`seed`), or keeps for itself while its tab is hidden (`carry`). */
export interface Handover { storageMenu?: Pick<StorageMenu, "expanded" | "children">; place?: StoragePlace | null; pages?: boolean; dashboard?: string; dashboards?: DashboardName[] }

/** The menu with this list open: whoever goes to it from another page sees its items. */
export function withOpen(menu: Handover["storageMenu"], section: StorageSection): Handover["storageMenu"] {
  if (!STORAGE_SECTIONS.find((s) => s.id === section)?.children || menu?.expanded.includes(section)) return menu;
  return { children: {}, ...menu, expanded: [...(menu?.expanded ?? []), section] };
}

/** A handover is JSON from another build or page: what does not fit is left out. */
export function readHandover(value: unknown): Handover {
  const isSection = (id: unknown): id is StorageSection => STORAGE_SECTIONS.some((s) => s.id === id);
  const given = (value && typeof value === "object" ? value : {}) as { storageMenu?: { expanded?: unknown; children?: unknown }; place?: Partial<StoragePlace> | null; pages?: unknown; dashboard?: unknown; dashboards?: unknown };
  const children: StorageChildren = {};
  for (const [id, rows] of Object.entries(given.storageMenu?.children ?? {})) {
    if (isSection(id) && Array.isArray(rows)) children[id] = rows.filter((row): row is StorageChild => typeof row?.id === "string" && typeof row?.label === "string");
  }
  const place = given.place;
  return {
    ...(given.pages === true && { pages: true }),
    ...(typeof given.dashboard === "string" && { dashboard: given.dashboard }),
    ...(Array.isArray(given.dashboards) && { dashboards: given.dashboards.filter((one): one is DashboardName => typeof one?.id === "string" && typeof one?.name === "string") }),
    storageMenu: { expanded: Array.isArray(given.storageMenu?.expanded) ? given.storageMenu.expanded.filter(isSection) : [], children },
    place: isSection(place?.section) ? { section: place.section, ...(typeof place.item === "string" && { item: place.item, label: typeof place.label === "string" ? place.label : place.item }), ...(typeof place.folder === "string" && { folder: place.folder }) } : null,
  };
}

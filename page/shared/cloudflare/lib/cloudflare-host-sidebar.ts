// The Cloudflare menu in RightPlace's left sidebar (`ctx.sdk.workspaces.setSidebar`).
// Every page of the Applet (the overview and each module) sets the same model, so the
// menu stays while the user moves between them. Pure: `CloudflareFrame` owns the state.
//
// Storage is one module with four menus of its own: R2, D1, KV and Hyperdrive. R2, D1 and
// Hyperdrive open to their buckets, databases and configs; KV has too many for that. A bucket opens to its folders.

import type { SidebarItem, SidebarModel } from "@rightplace/applet-sdk/v2";

export const OVERVIEW_ID = "cloudflare-core";
export const STORAGE_SLUG = "cloudflare-storage";
const MAIN_BLOCK = "cloudflare-main";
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
  /** Ids of rows, as in `loading` and `failed`. */
  expanded: string[];
  children: StorageChildren;
  /** The folders in a bucket's row or a folder's, by the id of that row: `2026/`, `2026/12/`. */
  folders: Record<string, string[]>;
  loading: string[];
  /** Lists that could not be read. */
  failed: string[];
}
export const EMPTY_STORAGE_MENU: StorageMenu = { expanded: [], children: {}, folders: {}, loading: [], failed: [] };

/** `r2`, `r2:media`, `r2:media/2026/12/`: a bucket's name has no slash. */
export const rowId = ({ section, item, folder }: StoragePlace) => (item === undefined ? section : `${section}:${item}${folder ? `/${folder}` : ""}`);

const note = (id: string, label: string): SidebarItem => ({ id, label, muted: true, icon: "Info" });
const folderName = (folder: string) => folder.split("/").at(-2) || folder;

/** A bucket, or a folder in it. Without `children` its folders were not read yet. */
function folderRow(bucket: string, folder: string, menu: StorageMenu): SidebarItem {
  const id = rowId({ section: "r2", item: bucket, folder });
  const known = menu.folders[id];
  return {
    id, label: folder ? folderName(folder) : bucket, icon: "Folder", kind: "group",
    ...(menu.failed.includes(id) ? { children: [note(`note:${id}`, "Could not be read")] }
      : known && {
        children: known.length === 0 ? [note(`note:${id}`, "No folders")] : [
          ...known.slice(0, MOST_CHILDREN).map((next) => folderRow(bucket, next, menu)),
          ...(known.length > MOST_CHILDREN ? [note(`note:${id}`, `${known.length - MOST_CHILDREN} more in the list`)] : []),
        ],
      }),
  };
}

/** The row that stands for the place: its own, or the nearest one above it that the menu shows. */
function shownRow(place: StoragePlace, menu: StorageMenu): string {
  let at: string = place.section;
  if (place.item === undefined || !menu.expanded.includes(at) || !menu.children[place.section]?.slice(0, MOST_CHILDREN).some((child) => child.id === place.item)) return at;
  at = rowId({ section: place.section, item: place.item });
  let folder = "";
  for (const part of (place.folder ?? "").split("/").filter(Boolean)) {
    folder += `${part}/`;
    if (!menu.expanded.includes(at) || !menu.folders[at]?.slice(0, MOST_CHILDREN).includes(folder)) break;
    at = rowId({ section: "r2", item: place.item, folder });
  }
  return at;
}

export type ConnectionState = "loading" | "none" | "assigned" | "error";

function storageItem({ id, label, icon, children }: (typeof STORAGE_SECTIONS)[number], menu: StorageMenu): SidebarItem {
  if (!children) return { id, label, icon };
  const known = menu.children[id];
  return {
    id, label, icon, kind: "group",
    ...(menu.failed.includes(id) ? { children: [note(`${id}/note`, "Could not be read")] }
      : known && {
        children: known.length === 0 ? [note(`${id}/note`, "None yet")] : [
          ...known.slice(0, MOST_CHILDREN).map((child) => (id === "r2" ? folderRow(child.id, "", menu) : { id: rowId({ section: id, item: child.id }), label: child.label, icon: children.icon })),
          ...(known.length > MOST_CHILDREN ? [note(`${id}/note`, `${known.length - MOST_CHILDREN} more in the list`)] : []),
        ],
      }),
  };
}

export function cloudflareSidebarModel(input: {
  title?: string;
  activeSlug: string;
  connection: ConnectionState;
  storage?: StorageMenu;
  place?: StoragePlace | null;
}): SidebarModel {
  const { activeSlug, connection, storage = EMPTY_STORAGE_MENU, place } = input;
  const onStorage = activeSlug === STORAGE_SLUG;
  return {
    title: input.title || "Cloudflare",
    icon: "Cloud",
    ...(connection === "none" ? { status: { text: "Not connected", tone: "attention" as const } } : {}),
    body: [
      {
        type: "list",
        id: MAIN_BLOCK,
        selected: activeSlug === OVERVIEW_ID ? [OVERVIEW_ID] : [],
        items: [{ id: OVERVIEW_ID, label: "Overview", icon: "LayoutDashboard" }],
      },
      { type: "divider", id: "cloudflare-divider" },
      {
        type: "list",
        id: MODULES_BLOCK,
        selected: activeSlug === OVERVIEW_ID || onStorage ? [] : [activeSlug],
        items: CLOUDFLARE_MODULES.filter(({ slug }) => slug !== STORAGE_SLUG).map(({ slug, label, icon }) => ({ id: slug, label, icon })),
      },
      {
        type: "section",
        id: "cloudflare-storage",
        label: "Storage",
        content: {
          type: "tree",
          id: STORAGE_BLOCK,
          selected: onStorage && place ? [shownRow(place, storage)] : [],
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
  const [item, ...inside] = section === "r2" ? id.slice(at + 1).split("/") : [id.slice(at + 1)];
  const folder = inside.join("/");
  return { section, item, label: children[section]?.find((child) => child.id === item)?.label ?? item, ...(folder && { folder }) };
}

const modulePath = (slug: string, resourceId: string) => `/tab/applet/@rightplace/${slug}/${resourceId}`;

/** What `openResource` opens for a sidebar row; null for a row of another block. */
export function cloudflareRowRequest(blockId: string, id: string, resourceId: string) {
  if (blockId === MAIN_BLOCK && id === OVERVIEW_ID) return { resourceId };
  if (blockId === STORAGE_BLOCK) return { resourceId, tabPath: modulePath(STORAGE_SLUG, resourceId) };
  if (blockId === MODULES_BLOCK && CLOUDFLARE_MODULES.some((m) => m.slug === id)) return { resourceId, tabPath: modulePath(id, resourceId) };
  return null;
}

/** What one page hands the next (`seed`), or keeps for itself while its tab is hidden (`carry`). */
export interface Handover { storageMenu?: { expanded: StorageSection[]; children: StorageChildren }; place?: StoragePlace | null }

/** The menu with this list open: whoever goes to it from another page sees its items. */
export function withOpen(menu: Handover["storageMenu"], section: StorageSection): Handover["storageMenu"] {
  if (!STORAGE_SECTIONS.find((s) => s.id === section)?.children || menu?.expanded.includes(section)) return menu;
  return { children: {}, ...menu, expanded: [...(menu?.expanded ?? []), section] };
}

/** A handover is JSON from another build or page: what does not fit is left out. */
export function readHandover(value: unknown): Handover {
  const isSection = (id: unknown): id is StorageSection => STORAGE_SECTIONS.some((s) => s.id === id);
  const given = (value && typeof value === "object" ? value : {}) as { storageMenu?: { expanded?: unknown; children?: unknown }; place?: Partial<StoragePlace> | null };
  const children: StorageChildren = {};
  for (const [id, rows] of Object.entries(given.storageMenu?.children ?? {})) {
    if (isSection(id) && Array.isArray(rows)) children[id] = rows.filter((row): row is StorageChild => typeof row?.id === "string" && typeof row?.label === "string");
  }
  const place = given.place;
  return {
    storageMenu: { expanded: Array.isArray(given.storageMenu?.expanded) ? given.storageMenu.expanded.filter(isSection) : [], children },
    place: isSection(place?.section) ? { section: place.section, ...(typeof place.item === "string" && { item: place.item, label: typeof place.label === "string" ? place.label : place.item }), ...(typeof place.folder === "string" && { folder: place.folder }) } : null,
  };
}

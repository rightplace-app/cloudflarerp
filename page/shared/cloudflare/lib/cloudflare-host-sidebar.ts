// The Cloudflare menu in RightPlace's left sidebar (`ctx.sdk.workspaces.setSidebar`).
// Every page of the Applet (the overview and each module) sets the same model, so the
// menu stays while the user moves between them. Pure: `CloudflareFrame` owns the state.

import type { SidebarModel } from "@rightplace/applet-sdk/v2";

export const OVERVIEW_ID = "cloudflare-core";
const MAIN_BLOCK = "cloudflare-main";
const MODULES_BLOCK = "cloudflare-modules";

export interface CloudflareModule {
  /** Member slug, as in `@rightplace/<slug>`. */
  slug: string;
  label: string;
  icon: string;
}

/** The members, in `subOrder`. Keep in step with modules/<name>/applet.json. */
export const CLOUDFLARE_MODULES: readonly CloudflareModule[] = [
  { slug: "cloudflare-dns", label: "DNS", icon: "Globe" },
  { slug: "cloudflare-storage", label: "Storage", icon: "Database" },
  { slug: "cloudflare-workers", label: "Workers", icon: "Zap" },
  { slug: "cloudflare-tunnels", label: "Tunnels", icon: "Waypoints" },
  { slug: "cloudflare-security", label: "Zero Trust", icon: "Shield" },
];

export type ConnectionState = "loading" | "none" | "assigned" | "error";

export function cloudflareSidebarModel(input: {
  title?: string;
  activeSlug: string;
  connection: ConnectionState;
}): SidebarModel {
  return {
    title: input.title || "Cloudflare",
    icon: "Cloud",
    ...(input.connection === "none" ? { status: { text: "Not connected", tone: "attention" as const } } : {}),
    body: [
      {
        type: "list",
        id: MAIN_BLOCK,
        selected: input.activeSlug === OVERVIEW_ID ? [OVERVIEW_ID] : [],
        items: [{ id: OVERVIEW_ID, label: "Overview", icon: "LayoutDashboard" }],
      },
      { type: "divider", id: "cloudflare-divider" },
      {
        type: "list",
        id: MODULES_BLOCK,
        selected: input.activeSlug === OVERVIEW_ID ? [] : [input.activeSlug],
        items: CLOUDFLARE_MODULES.map(({ slug, label, icon }) => ({ id: slug, label, icon })),
      },
    ],
  };
}

/** What `openResource` opens for a sidebar row; null for a row of another block. */
export function cloudflareRowRequest(blockId: string, id: string, resourceId: string) {
  if (blockId === MAIN_BLOCK && id === OVERVIEW_ID) return { resourceId };
  if (blockId === MODULES_BLOCK && CLOUDFLARE_MODULES.some((m) => m.slug === id)) {
    return { resourceId, tabPath: `/tab/applet/@rightplace/${id}/${resourceId}` };
  }
  return null;
}

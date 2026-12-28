// The dashboards of a Cloudflare Resource, as the backend keeps them (`backend/src/dashboards.rs`).

import type { LayoutRow } from "@rightplace/dashboard-layout";

export const FILTER_FIELDS = ["websites", "hosts", "paths", "countries", "statuses", "devices", "workers", "buckets", "databases"] as const;
export type FilterField = (typeof FILTER_FIELDS)[number];
export type Filter = Partial<Record<FilterField, string[]>>;

/** What a widget shows: a metric, perhaps only of a part, perhaps under a name of its own. */
export interface MetricWidget { metric: string; filter?: Filter; title?: string }
export interface Dashboard { id: string; name: string; days: number; filter: Filter; rows: LayoutRow<MetricWidget>[] }
/** What the menu needs of one. */
export type DashboardName = Pick<Dashboard, "id" | "name">;
export const MAIN_DASHBOARD = "main";

/** Only the fields with a value, in a fixed order, so that two filters that say the same are written the same. */
export function tidy(filter: Filter | undefined, fields: readonly FilterField[] = FILTER_FIELDS): Filter {
  const out: Filter = {};
  for (const field of FILTER_FIELDS) {
    const values = filter?.[field];
    if (fields.includes(field) && Array.isArray(values) && values.length > 0) out[field] = values;
  }
  return out;
}

/** The filter of a widget on its dashboard: a field of its own goes before the dashboard's. */
export const together = (dashboard: Filter | undefined, own: Filter | undefined, fields: readonly FilterField[]): Filter => tidy({ ...tidy(dashboard), ...tidy(own) }, fields);

/** "example.com, /blog, CA" */
export const inWords = (filter: Filter | undefined): string => Object.values(tidy(filter)).flat().join(", ");

/** The dashboards of an answer; what is damaged is left out. */
export function readDashboards(value: unknown): Dashboard[] {
  const all = (value as { dashboards?: unknown } | null)?.dashboards;
  return (Array.isArray(all) ? all : []).filter((one): one is Dashboard => typeof one?.id === "string" && typeof one?.name === "string" && Array.isArray(one?.rows))
    .map((one) => ({ ...one, days: typeof one.days === "number" ? one.days : 14, filter: tidy(one.filter) }));
}

// applets/metrics/src/lib/types.ts
//
// Shared types for chart configuration. Stored as `config_json` (string) on
// the Chart entity row — the source of truth for what a chart does.

import { z } from "zod";

export const PanelTypeEnum = z.enum([
  "stat",
  "timeSeries",
  "bar",
  "table",
  "pie",
  "gauge",
  "histogram",
  "logs",
]);
export type PanelType = z.infer<typeof PanelTypeEnum>;

export const SourceTypeEnum = z.enum(["wordpress"]);
export type SourceType = z.infer<typeof SourceTypeEnum>;

export const TimeRangeSchema = z.object({
  mode: z.enum(["relative", "absolute"]),
  value: z.string(),
  // For absolute: "<from-iso>|<to-iso>"; for relative: "30d", "7d", "24h"
});
export type TimeRange = z.infer<typeof TimeRangeSchema>;

export const ChartConfigSchema = z.object({
  source: z.object({
    type: SourceTypeEnum,
    wpUrl: z.string().url().optional(),
    wpUser: z.string().optional(),
    wpAppPasswordKey: z.string().optional(),
  }),
  query: z.object({
    mode: z.enum(["preset", "raw"]),
    presetId: z.string().optional(),
    raw: z.string().optional(),
    params: z.record(z.unknown()).default({}),
  }),
  panel: z.object({
    type: PanelTypeEnum,
    options: z.record(z.unknown()).default({}),
  }),
  timeRange: TimeRangeSchema,
  cache: z.object({ ttlSeconds: z.number().int().min(0).default(300) }),
});
export type ChartConfig = z.infer<typeof ChartConfigSchema>;

// ResultShape — typed payload contract panels consume.
export type ResultShape =
  | { kind: "series"; xType: "time" | "category"; rows: { x: string | number; [k: string]: number | string }[]; yKeys: string[] }
  | { kind: "scalar"; value: number; prevValue?: number; format?: string }
  | { kind: "rows"; columns: { key: string; label: string }[]; rows: Record<string, unknown>[] }
  | { kind: "distribution"; bins: { bin: string; count: number }[] }
  | { kind: "proportion"; rows: { label: string; value: number }[] }
  | { kind: "logs"; entries: { ts: number; msg: string; level?: string }[] };

export interface QueryResultOk {
  kind: "ok";
  data: ResultShape;
  fetchedAt: number;
  fromCache: boolean;
}
export interface QueryResultStale {
  kind: "stale";
  data: ResultShape;
  fetchedAt: number;
  error: string;
}
export interface QueryResultError {
  kind: "error";
  error: string;
}
export type QueryResult = QueryResultOk | QueryResultStale | QueryResultError;

export const PresetCategoryEnum = z.enum([
  "content",
  "traffic",
  "users",
  "engagement",
  "admin-health",
]);
export type PresetCategory = z.infer<typeof PresetCategoryEnum>;

export interface ParamSchema {
  key: string;
  type: "days" | "enum" | "number" | "string" | "boolean";
  label: string;
  default?: unknown;
  options?: { value: string; label: string }[];
  min?: number;
  max?: number;
  placeholder?: string;
}

export interface MetricsPreset {
  id: string;
  label: string;
  description: string;
  category: PresetCategory;
  source: SourceType;
  defaultPanelType: PanelType;
  compatiblePanelTypes: PanelType[];
  paramsSchema: ParamSchema[];
  resultKind: ResultShape["kind"];
  pluginRequired?: boolean;
}

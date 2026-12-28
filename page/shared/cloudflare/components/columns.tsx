// Column definitions the Cloudflare tables share.

import type { ReactNode } from "react";
import type { ColumnDef } from "@rightplace/smart-table";
import { CfValueSkeleton } from "./CfSkeleton.js";
import type { CfFact } from "./useCfFacts.js";

export const DASH = "—";

type Options<T> = Partial<ColumnDef<T>>;

/** Text, sorted and filtered as text. */
export function textColumn<T>(id: string, header: string, get: (row: T) => string | null | undefined, options: Options<T> = {}): ColumnDef<T> {
  return {
    id,
    header,
    accessorFn: (row) => get(row) || null, // null sorts last either way
    cell: ({ value }) => (value ? String(value) : <span className="opacity-70">{DASH}</span>),
    width: 200,
    minWidth: 90,
    sortable: true,
    filterable: true,
    ...options,
  };
}

/** One of a few values: filtered by ticking those that occur in `rows`. */
export function pickColumn<T>(id: string, header: string, rows: T[], get: (row: T) => string | null | undefined, options: Options<T> = {}): ColumnDef<T> {
  const values = new Set(rows.map(get).filter((value): value is string => !!value));
  return textColumn(id, header, get, {
    width: 130,
    filterType: "multi-select",
    filterOptions: [...values].sort((a, b) => a.localeCompare(b)),
    ...options,
  });
}

export function numberColumn<T>(id: string, header: string, get: (row: T) => number | null | undefined, options: Options<T> = {}): ColumnDef<T> {
  return {
    ...textColumn<T>(id, header, () => ""),
    accessorFn: (row) => get(row) ?? null,
    cell: ({ value }) => (value == null ? <span className="opacity-70">{DASH}</span> : String(value)),
    width: 140, // the filter's operator and number need it
    minWidth: 140,
    align: "right",
    filterType: "comparison",
    ...options,
  };
}

/** A column read after the list: a bar until it is there, and the reason when it could not be read. */
export function laterColumn<T, F>(column: ColumnDef<T>, factOf: (row: T) => CfFact<F>): ColumnDef<T> {
  const { cell } = column;
  return {
    ...column,
    cell: (props) => {
      const fact = factOf(props.row);
      if (!fact) return <CfValueSkeleton />;
      const { error } = fact as { error?: string };
      return error ? <span className="opacity-70" title={error}>Not readable</span> : cell?.(props);
    },
  };
}

/** The fact when it was read whole. */
export const readFact = <F,>(fact: CfFact<F>): F | undefined => (fact && !(fact as { error?: string }).error ? (fact as F) : undefined);

/** An ISO time, shown in the user's own time and filtered by day. */
export function dateColumn<T>(id: string, header: string, get: (row: T) => string | null | undefined, options: Options<T> = {}): ColumnDef<T> {
  return textColumn(id, header, get, {
    cell: ({ value }) => formatDate(value as string | null) || <span className="opacity-70">{DASH}</span>,
    width: 180,
    minWidth: 120,
    filterType: "date-range",
    filterValueFn: (value) => localDay(String(value ?? "")),
    ...options,
  });
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "";
  const time = new Date(iso);
  if (Number.isNaN(time.getTime())) return iso;
  return time.toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

function localDay(iso: string): string {
  const time = new Date(iso);
  if (!iso || Number.isNaN(time.getTime())) return "";
  const two = (n: number) => String(n).padStart(2, "0");
  return `${time.getFullYear()}-${two(time.getMonth() + 1)}-${two(time.getDate())}`;
}

export function statusTone(status?: string): string {
  if (status === "healthy" || status === "active") return "text-emerald-600";
  if (status === "degraded" || status === "pending") return "text-amber-600";
  return "text-muted-foreground";
}

export const statusCell = ({ value }: { value: unknown }): ReactNode => <span className={statusTone(String(value))}>{String(value)}</span>;

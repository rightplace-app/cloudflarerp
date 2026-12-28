// The dashboard's widgets: what each shows, and from which section of the account's usage.

import { useCallback, type ReactNode } from "react";
import TimeSeriesPanel from "../vendor/@rightplace/metrics-shared/panels/TimeSeriesPanel.js";
import BarPanel from "../vendor/@rightplace/metrics-shared/panels/BarPanel.js";
import { CfLinesSkeleton } from "../shared/cloudflare/components/CfSkeleton.js";
import { useCfFacts } from "../shared/cloudflare/components/useCfFacts.js";
import type { CfMethods } from "../shared/cloudflare/components/useCfMethods.js";
import { sizeOf } from "../shared/cloudflare/lib/r2Files.js";
import type { FilterField } from "../shared/cloudflare/lib/dashboards.js";
import type { Section, Usage } from "./useUsage.js";

export const short = (n: number): string =>
  n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e4 ? `${Math.round(n / 1e3)}K` : Math.round(n).toLocaleString();

/** "▲ 12% vs the 14 days before"; nothing to compare with gives nothing. */
export function change(now: number, before: number | undefined, days: number): string {
  if (!before) return "";
  const percent = Math.round((100 * (now - before)) / before);
  return `${percent > 0 ? "▲ " : percent < 0 ? "▼ " : ""}${Math.abs(percent)}% vs the ${days} days before`;
}

const FAILS: Record<number, string> = {
  500: "Site error (500)", 502: "Bad gateway (502)", 503: "Unavailable (503)", 504: "Timed out (504)", 520: "Unknown answer (520)", 521: "Server refuses (521)",
  522: "Server not answering (522)", 523: "Server unreachable (523)", 524: "Server too slow (524)", 525: "SSL problem (525)", 526: "SSL problem (526)", 530: "Address not found (530)",
};
/** A website is named when more than this part of its requests failed. */
const FAILING = 0.01;

const dayName = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });

function Stat({ value, note }: { value: string; note?: string }) {
  return (
    <div className="comp-cloudflare-overview__stat flex h-full flex-col justify-center gap-1">
      <span className="text-3xl font-semibold tabular-nums">{value}</span>
      {note && <span className="opacity-70">{note}</span>}
    </div>
  );
}

/** Lines over the days. `per` makes the axis readable: 1000 for thousands. */
function Days({ days, lines, per = 1 }: { days: Array<{ date: string }>; lines: Array<{ name: string; of: (day: never) => number }>; per?: number }) {
  const rows = days.map((day) => ({ x: dayName(day.date), ...Object.fromEntries(lines.map((line) => [line.name, Math.round((line.of(day as never) / per) * 10) / 10])) }));
  return <TimeSeriesPanel data={{ kind: "series", xType: "category", rows, yKeys: lines.map((line) => line.name) }} />;
}

/** The unit that keeps the axis at a few digits. */
function unitOf(most: number): { per: number; name: string } {
  return most >= 1e6 ? { per: 1e6, name: "million a day" } : most >= 1e4 ? { per: 1e3, name: "thousand a day" } : { per: 1, name: "a day" };
}

interface Column<R> { label: string; of: (row: R) => ReactNode }

function List<R extends { name: string }>({ type, columns, rows, none }: { type: string; columns: Column<R>[]; rows: R[]; none: string }) {
  if (rows.length === 0) return <p className="comp-cloudflare-overview__none flex h-full items-center justify-center opacity-70">{none}</p>;
  return (
    <div className="comp-cloudflare-overview__list h-full overflow-auto">
      <table className="w-full">
        <thead>
          <tr>{columns.map((column, i) => <th key={column.label} className={`pb-1.5 font-medium opacity-70 ${i ? "whitespace-nowrap pl-3 text-right" : "text-left"}`}>{column.label}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.name} className="border-t border-border" data-rp-id={row.name} data-rp-type={type} data-rp-label={row.name}>
              {columns.map((column, i) => <td key={column.label} className={`py-1.5 ${i ? "whitespace-nowrap pl-3 text-right tabular-nums" : "max-w-0 w-full truncate text-left"}`} title={i ? undefined : row.name}>{column.of(row)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const GB = 1e9;
function Buckets({ buckets }: { buckets: Array<{ name: string; bytes: number }> }) {
  const some = buckets.filter((one) => one.bytes > 0).slice(0, 6);
  if (some.length === 0) return <p className="comp-cloudflare-overview__none flex h-full items-center justify-center opacity-70">All buckets are empty</p>;
  const rows = some.map((one) => ({ x: one.name.length > 22 ? `${one.name.slice(0, 21)}…` : one.name, GB: Math.round((one.bytes / GB) * 100) / 100 }));
  return <BarPanel data={{ kind: "series", xType: "category", rows, yKeys: ["GB"] }} options={{ orientation: "h" }} />;
}

interface BucketSize { bucket: string; bytes?: number; error?: string }
const bucketOf = (fact: BucketSize) => fact.bucket;

/** Without statistics the buckets are measured one by one, with the permission for R2. */
function MeasuredBuckets({ call, names }: { call: CfMethods["call"]; names: string[] }) {
  const read = useCallback((buckets: string[]) => call<BucketSize[]>("@rightplace/cloudflare-storage.listBucketFacts", { buckets }), [call]);
  const facts = useCfFacts(names, read, bucketOf);
  const known = names.flatMap((name) => { const fact = facts.of(name) as BucketSize | undefined; return fact ? [{ name, bytes: fact.bytes ?? 0 }] : []; });
  if (known.length < names.length) return <CfLinesSkeleton label="Measuring the buckets" />;
  return <Buckets buckets={known.sort((a, b) => b.bytes - a.bytes)} />;
}

export interface WidgetContext { days: number; call: CfMethods["call"]; /** null: not read yet. */ bucketNames: string[] | null }

/** What a section follows of a filter; the backend knows the same (`dashboards.rs`). */
const WEBSITE_FIELDS: FilterField[] = ["websites", "hosts", "paths", "countries", "statuses", "devices"];
export const FIELDS_OF: Record<Section, FilterField[]> = { websites: WEBSITE_FIELDS, audience: WEBSITE_FIELDS, workers: ["workers"], durableObjects: ["workers"], r2: ["buckets"], d1: ["databases"] };

interface WidgetKind<S extends Section> {
  title: string;
  /** Beside the title. */
  unit?: (data: Usage[S]) => string;
  section: S;
  show: (data: Usage[S], context: WidgetContext) => ReactNode;
}
const kind = <S extends Section>(widget: WidgetKind<S>) => widget as unknown as WidgetKind<Section>;

/** A list of names with their part of all requests. */
function Shares({ type, label, rows, all, name = (text) => text }: { type: string; label: string; rows: Array<{ name: string; requests: number; visits: number }>; all: number; name?: (text: string) => string }) {
  return <List type={type} none="No requests" rows={rows} columns={[{ label, of: (r) => name(r.name) }, { label: "Requests", of: (r) => short(r.requests) }, { label: "Part", of: (r) => (all ? `${part(r.requests, all)}%` : "") }]} />;
}
const part = (some: number, all: number) => { const percent = (100 * some) / all; return percent >= 10 || percent === 0 ? Math.round(percent) : percent.toFixed(1); };

const country = (code: string) => { try { return new Intl.DisplayNames(undefined, { type: "region" }).of(code) ?? code; } catch { return code; } };
const CODES: Record<string, string> = { 200: "Fine", 301: "Moved for good", 302: "Moved", 304: "Not changed", 307: "Moved", 308: "Moved for good", 400: "Bad request", 401: "Not signed in", 403: "Forbidden", 404: "Not found", 405: "Wrong method", 429: "Too many requests" };
const codeName = (code: string) => { const said = FAILS[Number(code)]?.replace(/ \(\d+\)$/, "") ?? CODES[code]; return said ? `${code} ${said}` : code; };
type SiteDay = Usage["websites"]["days"][number];
type CodeDay = Usage["audience"]["days"][number];
const byteUnit = (top: number) => (top >= 1e9 ? { per: 1e9, name: "GB a day" } : { per: 1e6, name: "MB a day" });

const most = <R,>(rows: R[], of: (row: R) => number) => rows.reduce((top, row) => Math.max(top, of(row)), 0);

export const WIDGETS = {
  requests: kind({ title: "Website requests", section: "websites", show: (d, { days }) => <Stat value={short(d.requests)} note={change(d.requests, d.before?.requests, days)} /> }),
  visits: kind({ title: "Visits a day", section: "websites", show: (d, { days }) => <Stat value={short(d.visits)} note={change(d.visits, d.before?.visits, days)} /> }),
  failed: kind({ title: "Failed requests (5xx)", section: "websites", show: (d) => <Stat value={short(d.failed)} note={d.requests ? `${((100 * d.failed) / d.requests).toFixed(1)}% of all requests` : undefined} /> }),
  dataSent: kind({ title: "Data sent", section: "websites", show: (d, { days }) => <Stat value={sizeOf(d.bytes)} note={change(d.bytes, d.before?.bytes, days)} /> }),
  cached: kind({ title: "Served from cache", section: "audience", show: (d) => <Stat value={d.requests ? `${part(d.cached, d.requests)}%` : "0%"} note={`${short(d.cached)} of ${short(d.requests)} requests`} /> }),
  visitDays: kind({ title: "Visits by day", section: "websites", unit: (d) => unitOf(most(d.days, (day) => day.visits)).name, show: (d) => <Days days={d.days} per={unitOf(most(d.days, (day) => day.visits)).per} lines={[{ name: "visits", of: (day: SiteDay) => day.visits }]} /> }),
  dataDays: kind({ title: "Data sent by day", section: "websites", unit: (d) => byteUnit(most(d.days, (day) => day.bytes)).name, show: (d) => { const { per, name } = byteUnit(most(d.days, (day) => day.bytes)); return <Days days={d.days} per={per} lines={[{ name: name.slice(0, 2), of: (day: SiteDay) => day.bytes }]} />; } }),
  codeDays: kind({
    title: "Answers by day", section: "audience", unit: (d) => unitOf(most(d.days, (day) => day.fine)).name,
    show: (d) => <Days days={d.days} per={unitOf(most(d.days, (day) => day.fine)).per} lines={[{ name: "fine (2xx)", of: (day: CodeDay) => day.fine }, { name: "moved (3xx)", of: (day: CodeDay) => day.moved }, { name: "refused (4xx)", of: (day: CodeDay) => day.refused }, { name: "failed (5xx)", of: (day: CodeDay) => day.failed }]} />,
  }),
  paths: kind({ title: "Top paths", section: "audience", show: (d) => <Shares type="cloudflare.path" label="Path" rows={d.paths} all={d.requests} /> }),
  hosts: kind({ title: "Top addresses", section: "audience", show: (d) => <Shares type="cloudflare.host" label="Address" rows={d.hosts} all={d.requests} /> }),
  countries: kind({ title: "Top countries", section: "audience", show: (d) => <Shares type="cloudflare.country" label="Country" rows={d.countries} all={d.requests} name={country} /> }),
  codes: kind({ title: "Answers by status code", section: "audience", show: (d) => <Shares type="cloudflare.status" label="Answer" rows={d.codes} all={d.requests} name={codeName} /> }),
  devices: kind({ title: "Devices", section: "audience", show: (d) => <Shares type="cloudflare.device" label="Device" rows={d.devices} all={d.requests} name={(text) => text.charAt(0).toUpperCase() + text.slice(1)} /> }),
  browsers: kind({ title: "Browsers", section: "audience", show: (d) => <Shares type="cloudflare.browser" label="Browser" rows={d.browsers} all={d.requests} name={(text) => (text === "Unknown" ? "Unknown, or a program" : text)} /> }),
  workerErrors: kind({ title: "Worker errors", section: "workers", show: (d) => <Stat value={short(d.errors)} note={d.requests ? `${((100 * d.errors) / d.requests).toFixed(1)}% of all requests` : undefined} /> }),
  workerErrorDays: kind({ title: "Worker errors by day", section: "workers", unit: () => "a day", show: (d) => <Days days={d.days} lines={[{ name: "errors", of: (day: Usage["workers"]["days"][number]) => day.errors }]} /> }),
  workerRequests: kind({ title: "Worker requests", section: "workers", show: (d, { days }) => <Stat value={short(d.requests)} note={change(d.requests, d.before.requests, days)} /> }),
  stored: kind({ title: "Stored in R2", section: "r2", show: (d, { days }) => <Stat value={sizeOf(d.bytes)} note={change(d.bytes, d.before?.bytes, days)} /> }),
  traffic: kind({
    title: "Website traffic", section: "websites",
    unit: (d) => `requests, ${unitOf(most(d.days, (day) => day.requests)).name}`,
    show: (d) => {
      const top = d.sites.slice(0, 3).filter((site) => site.requests > 0).map((site) => site.name);
      const others = (day: Usage["websites"]["days"][number]) => day.requests - top.reduce((sum, name) => sum + (day.sites[name] ?? 0), 0);
      const lines = [...top.map((name) => ({ name, of: (day: Usage["websites"]["days"][number]) => day.sites[name] ?? 0 })), ...(d.sites.length > top.length ? [{ name: "other websites", of: others }] : [])];
      return <Days days={d.days} lines={lines} per={unitOf(most(d.days, (day) => day.requests)).per} />;
    },
  }),
  sites: kind({
    title: "Busiest websites", section: "websites",
    show: (d) => <List type="cloudflare.website" none="No website had a request" rows={d.sites.filter((site) => site.requests > 0).slice(0, 8)} columns={[
      { label: "Website", of: (r) => r.name }, { label: "Requests", of: (r) => short(r.requests) }, { label: "Visits a day", of: (r) => short(r.visits) }, { label: "Data", of: (r) => sizeOf(r.bytes) }]} />,
  }),
  failing: kind({
    title: "Websites that fail", section: "websites", unit: () => "more than 1% of requests",
    show: (d) => <List type="cloudflare.website" none="No website fails" columns={[
      { label: "Website", of: (r) => r.name }, { label: "Failed", of: (r) => `${Math.max(1, Math.round((100 * r.failed) / r.requests))}%` }, { label: "Mostly", of: (r) => (r.mostly == null ? "" : FAILS[r.mostly] ?? `Error ${r.mostly}`) }]}
      rows={d.sites.filter((site) => site.requests > 0 && site.failed / site.requests > FAILING).sort((a, b) => b.failed / b.requests - a.failed / a.requests)} />,
  }),
  workerDays: kind({
    title: "Worker requests by day", section: "workers", unit: (d) => unitOf(most(d.days, (day) => day.requests)).name,
    show: (d) => <Days days={d.days} per={unitOf(most(d.days, (day) => day.requests)).per} lines={[{ name: "requests", of: (day: Usage["workers"]["days"][number]) => day.requests }]} />,
  }),
  workers: kind({
    title: "Busiest Workers", section: "workers",
    show: (d) => <List type="cloudflare.worker" none="No Worker had a request" rows={d.workers} columns={[
      { label: "Worker", of: (r) => r.name }, { label: "Requests", of: (r) => short(r.requests) }, { label: "Errors", of: (r) => short(r.errors) }, { label: "CPU time", of: (r) => `${r.cpuMs.toFixed(1)} ms` }]} />,
  }),
  buckets: kind({
    title: "Largest buckets", section: "r2", unit: () => "GB",
    show: (d, { call, bucketNames }) => d.buckets ? <Buckets buckets={d.buckets} /> : bucketNames ? <MeasuredBuckets call={call} names={bucketNames} /> : <CfLinesSkeleton label="Reading the buckets" />,
  }),
  d1Read: kind({
    title: "D1 rows read", section: "d1", unit: (d) => unitOf(most(d.days, (day) => day.rowsRead)).name,
    show: (d) => <Days days={d.days} per={unitOf(most(d.days, (day) => day.rowsRead)).per} lines={[{ name: "rows read", of: (day: Usage["d1"]["days"][number]) => day.rowsRead }]} />,
  }),
  d1Written: kind({
    title: "D1 rows written", section: "d1", unit: (d) => unitOf(most(d.days, (day) => day.rowsWritten)).name,
    show: (d) => <Days days={d.days} per={unitOf(most(d.days, (day) => day.rowsWritten)).per} lines={[{ name: "rows written", of: (day: Usage["d1"]["days"][number]) => day.rowsWritten }]} />,
  }),
  objectErrors: kind({
    title: "Durable Object errors", section: "durableObjects", unit: () => "a day",
    show: (d) => <Days days={d.days} lines={[{ name: "errors", of: (day: Usage["durableObjects"]["days"][number]) => day.errors }]} />,
  }),
  objectRequests: kind({
    title: "Durable Object requests", section: "durableObjects", unit: (d) => unitOf(most(d.days, (day) => day.requests)).name,
    show: (d) => <Days days={d.days} per={unitOf(most(d.days, (day) => day.requests)).per} lines={[{ name: "requests", of: (day: Usage["durableObjects"]["days"][number]) => day.requests }]} />,
  }),
};
export type WidgetId = keyof typeof WIDGETS;
export const isWidget = (id: unknown): id is WidgetId => typeof id === "string" && Object.hasOwn(WIDGETS, id);

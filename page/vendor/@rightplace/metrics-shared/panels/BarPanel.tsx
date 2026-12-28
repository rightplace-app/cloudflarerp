import {
  BarChart,
  Bar,
  Cell,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  ResponsiveContainer,
} from "recharts";
import type { ResultShape } from "../types.js";
import {
  axisLineProps,
  chartColor,
  ChartTooltip,
  gridStroke,
  tickProps,
} from "./chart-theme.js";

interface Props {
  data:
    | Extract<ResultShape, { kind: "series" }>
    | Extract<ResultShape, { kind: "proportion" }>;
  options?: { orientation?: "v" | "h"; showGrid?: boolean };
}

export default function BarPanel({ data, options }: Props) {
  const orientation = options?.orientation ?? "v";

  let rows: Record<string, unknown>[];
  let xKey: string;
  let yKey: string;
  let perBarColor = false;
  if (data.kind === "series") {
    rows = data.rows as Record<string, unknown>[];
    xKey = "x";
    yKey = data.yKeys[0];
  } else {
    rows = data.rows.map((r) => ({ label: r.label, value: r.value }));
    xKey = "label";
    yKey = "value";
    perBarColor = true;
  }

  // Auto-pick orientation: if labels are likely long (>8 chars avg) and we're
  // showing more than 5 categories, flip to horizontal so labels don't clip.
  const autoHorizontal =
    !options?.orientation &&
    perBarColor &&
    rows.length > 5 &&
    rows.reduce((s, r) => s + String(r[xKey] ?? "").length, 0) / Math.max(1, rows.length) > 8;
  const finalOrientation = autoHorizontal ? "h" : orientation;

  const cursorFill = "color-mix(in oklch, var(--foreground), transparent 92%)";

  if (finalOrientation === "h") {
    return (
      <div className="panel-bar w-full h-full">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart layout="vertical" data={rows} margin={{ top: 8, right: 16, bottom: 4, left: 8 }}>
            {options?.showGrid !== false ? (
              <CartesianGrid stroke={gridStroke} strokeDasharray="2 4" horizontal={false} />
            ) : null}
            <XAxis
              type="number"
              tick={tickProps}
              axisLine={axisLineProps}
              tickLine={false}
              tickMargin={4}
              allowDecimals={false}
            />
            <YAxis
              type="category"
              dataKey={xKey}
              tick={tickProps}
              axisLine={axisLineProps}
              tickLine={false}
              width={140}
              tickMargin={6}
            />
            <Tooltip content={ChartTooltip} cursor={{ fill: cursorFill }} />
            <Bar dataKey={yKey} fill={chartColor(0)} radius={[0, 4, 4, 0]} isAnimationActive={false}>
              {perBarColor ? rows.map((_, i) => <Cell key={i} fill={chartColor(i)} />) : null}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
    );
  }

  return (
    <div className="panel-bar w-full h-full">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={rows} margin={{ top: 12, right: 16, bottom: 8, left: 8 }}>
          {options?.showGrid !== false ? (
            <CartesianGrid stroke={gridStroke} strokeDasharray="2 4" vertical={false} />
          ) : null}
          <XAxis
            dataKey={xKey}
            tick={tickProps}
            axisLine={axisLineProps}
            tickLine={false}
            tickMargin={6}
          />
          <YAxis
            tick={tickProps}
            axisLine={axisLineProps}
            tickLine={false}
            tickMargin={4}
            allowDecimals={false}
            width={36}
          />
          <Tooltip content={ChartTooltip} cursor={{ fill: cursorFill }} />
          <Bar dataKey={yKey} fill={chartColor(0)} radius={[4, 4, 0, 0]} isAnimationActive={false}>
            {perBarColor ? rows.map((_, i) => <Cell key={i} fill={chartColor(i)} />) : null}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

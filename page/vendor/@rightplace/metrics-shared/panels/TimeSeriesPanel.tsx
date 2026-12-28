import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  ResponsiveContainer,
  Legend,
} from "recharts";
import type { ResultShape } from "../types.js";
import {
  axisLineProps,
  chartColor,
  ChartLegend,
  ChartTooltip,
  gridStroke,
  tickProps,
} from "./chart-theme.js";

interface Props {
  data: Extract<ResultShape, { kind: "series" }>;
  options?: { showGrid?: boolean; legend?: boolean };
}

export default function TimeSeriesPanel({ data, options }: Props) {
  const showLegend = options?.legend !== false && data.yKeys.length > 1;
  return (
    <div className="panel-time-series w-full h-full">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data.rows} margin={{ top: 12, right: 16, bottom: showLegend ? 4 : 8, left: 8 }}>
          {options?.showGrid !== false ? (
            <CartesianGrid stroke={gridStroke} strokeDasharray="2 4" vertical={false} />
          ) : null}
          <XAxis
            dataKey="x"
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
          <Tooltip
            content={ChartTooltip}
            cursor={{ stroke: "color-mix(in oklch, var(--foreground), transparent 70%)", strokeDasharray: "2 3" }}
          />
          {showLegend ? (
            <Legend content={(props) => <ChartLegend payload={props.payload as never} />} />
          ) : null}
          {data.yKeys.map((key, i) => (
            <Line
              key={key}
              type="monotone"
              dataKey={key}
              stroke={chartColor(i)}
              strokeWidth={1.75}
              dot={false}
              activeDot={{
                r: 3,
                stroke: "var(--background)",
                strokeWidth: 1.5,
              }}
              isAnimationActive={false}
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

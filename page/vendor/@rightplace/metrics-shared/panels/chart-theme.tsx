// Shared chart theming helpers.
//
// All panels read colors from the host theme's CSS vars (--chart-1 through
// --chart-5, plus --foreground / --background / --border / --destructive).
// This keeps charts in sync with light/dark mode and any user-customised
// theme tokens — no hardcoded hex.

// Recharts v3 swallows the precise content/legend types — use a structural
// shape that matches what Recharts passes at runtime to keep us decoupled
// from recharts' internal type paths.
interface TooltipPayloadItem {
  name?: string | number;
  value?: number | string;
  color?: string;
  fill?: string;
}
interface TooltipContentProps {
  active?: boolean;
  payload?: readonly TooltipPayloadItem[];
  label?: string | number;
}
interface LegendPayloadItem {
  value?: string | number;
  color?: string;
}

/** 5-stop palette sourced from the host theme's --chart-1...--chart-5 vars. */
export const CHART_PALETTE: readonly string[] = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
];

/** A palette colour; past the fifth a lighter, then a darker round, so that no two of fifteen are the same. */
export function chartColor(index: number): string {
  const color = CHART_PALETTE[index % CHART_PALETTE.length];
  const round = Math.floor(index / CHART_PALETTE.length) % 3;
  return round === 0 ? color : `color-mix(in oklch, ${color}, var(--${round === 1 ? "foreground" : "background"}) 50%)`;
}

/** Recharts axis line + tick styling. Soft, low-contrast, not in the way. */
export const axisLineProps = {
  stroke: "color-mix(in oklch, var(--foreground), transparent 80%)",
  strokeWidth: 1,
} as const;

export const tickProps = {
  fontSize: 10.5,
  fill: "color-mix(in oklch, var(--foreground), transparent 50%)",
} as const;

/** Cartesian grid: horizontal hairlines only, dashed, very subtle. */
export const gridStroke = "color-mix(in oklch, var(--foreground), transparent 90%)";

/** Format a numeric value compactly with locale grouping. */
export function fmtNum(v: unknown): string {
  if (typeof v !== "number" || !Number.isFinite(v)) return String(v ?? "");
  if (Number.isInteger(v)) return v.toLocaleString();
  return v.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

/** Minimal tooltip styled to match the rest of the app (popover-like). */
export function ChartTooltip({
  active,
  payload,
  label,
}: TooltipContentProps) {
  if (!active || !payload || payload.length === 0) return null;
  return (
    <div
      className="rp-chart-tooltip rounded-md border bg-background/95 backdrop-blur-sm shadow-sm"
      style={{
        borderColor: "color-mix(in oklch, var(--foreground), transparent 88%)",
        padding: "6px 10px",
        fontSize: 12,
        lineHeight: 1.35,
        minWidth: 120,
      }}
    >
      {label != null && label !== "" ? (
        <div className="rp-chart-tooltip__label opacity-80 font-medium" style={{ marginBottom: 4 }}>
          {String(label)}
        </div>
      ) : null}
      <div className="rp-chart-tooltip__rows flex flex-col gap-0.5">
        {payload.map((p, i) => {
          const color = (p.color ?? p.fill ?? "var(--foreground)") as string;
          const name = p.name != null ? String(p.name) : "";
          return (
            <div
              key={i}
              className="rp-chart-tooltip__row flex items-center gap-2"
              style={{ minWidth: 0 }}
            >
              <span
                aria-hidden
                className="rp-chart-tooltip__swatch shrink-0"
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: 2,
                  background: color,
                }}
              />
              {name ? (
                <span className="rp-chart-tooltip__name opacity-70 truncate" style={{ flex: 1, minWidth: 0 }}>
                  {name}
                </span>
              ) : null}
              <span className="rp-chart-tooltip__value font-medium tabular-nums">
                {fmtNum(p.value)}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Compact bottom legend — small swatch + label. */
export function ChartLegend({ payload }: { payload?: LegendPayloadItem[] }) {
  if (!payload || payload.length === 0) return null;
  return (
    <div
      className="rp-chart-legend flex items-center justify-center flex-wrap"
      style={{ gap: "6px 14px", paddingTop: 6, fontSize: 11 }}
    >
      {payload.map((p, i) => (
        <div key={i} className="rp-chart-legend__item flex items-center gap-1.5 opacity-80">
          <span
            aria-hidden
            className="rp-chart-legend__swatch shrink-0"
            style={{
              width: 8,
              height: 8,
              borderRadius: 2,
              background: (p.color as string) ?? "var(--foreground)",
            }}
          />
          <span className="rp-chart-legend__label">{String(p.value ?? "")}</span>
        </div>
      ))}
    </div>
  );
}

// What a page shows while it reads: bars in the shape of what comes, so nothing moves when it is there.

const SHIMMER = `
@keyframes cf-skeleton-shimmer { 0% { background-position: 200% 0; } 100% { background-position: -200% 0; } }
.comp-cloudflare-skeleton__bar {
  background: linear-gradient(90deg, color-mix(in srgb, var(--foreground) 6%, transparent) 25%, color-mix(in srgb, var(--foreground) 14%, transparent) 50%, color-mix(in srgb, var(--foreground) 6%, transparent) 75%);
  background-size: 200% 100%;
  animation: cf-skeleton-shimmer 1.4s linear infinite;
}
@media (prefers-reduced-motion: reduce) { .comp-cloudflare-skeleton__bar { animation: none; } }
`;

// Fixed widths: like real rows, and the same on every render.
const WIDTHS = [62, 44, 71, 38, 55, 48, 66, 41];

function Bar({ width, height = 12 }: { width: number | string; height?: number }) {
  return <span className="comp-cloudflare-skeleton__bar block max-w-full shrink-0 rounded" style={{ width, height }} />;
}

const LINE = "border-b-[0.5px] border-header-border";

/** A table: its tools, the column names, rows, and the footer. */
export function CfTableSkeleton({ columns, label = "Loading the list" }: { columns: ReadonlyArray<{ name?: string; width?: number }>; label?: string }) {
  const cell = (width = 160) => ({ width, minWidth: width });
  return (
    <div role="status" aria-busy="true" aria-label={label} className="comp-cloudflare-skeleton comp-cloudflare-skeleton--table flex h-full flex-col overflow-hidden">
      <style>{SHIMMER}</style>
      <div className={`comp-cloudflare-skeleton__tools flex shrink-0 items-center justify-between px-2.5 py-2 ${LINE}`}>
        <Bar width={155} height={20} />
        <Bar width={76} height={20} />
      </div>
      <div className={`comp-cloudflare-skeleton__head flex shrink-0 ${LINE}`}>
        {columns.map((column, i) => (
          <span key={i} className="flex h-8 items-center border-r-[0.5px] border-header-border px-2.5 opacity-70" style={cell(column.width)}>
            {column.name ?? <Bar width="50%" />}
          </span>
        ))}
      </div>
      <div className="comp-cloudflare-skeleton__rows min-h-0 flex-1 overflow-hidden">
        {[...WIDTHS, ...WIDTHS].map((width, row) => (
          <div key={row} className={`comp-cloudflare-skeleton__row flex ${LINE}`}>
            {columns.map((column, i) => (
              <span key={i} className="flex h-8 items-center px-2.5" style={cell(column.width)}>
                <Bar width={`${i ? WIDTHS[(row + i * 3) % WIDTHS.length] : width}%`} />
              </span>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

/** A module page before it is known whether an account is connected. */
export function CfPageSkeleton() {
  return (
    <div className="comp-cloudflare-skeleton comp-cloudflare-skeleton--page flex h-full flex-col overflow-hidden">
      <style>{SHIMMER}</style>
      <div className={`flex shrink-0 items-center px-3 ${LINE}`} style={{ height: "var(--toolbar-height)" }}><Bar width={110} /></div>
      <div className="min-h-0 flex-1"><CfTableSkeleton label="Loading Cloudflare" columns={[{ width: 280 }, { width: 160 }, { width: 160 }]} /></div>
    </div>
  );
}

/** The Overview: the account, and what the connection may use. */
export function CfOverviewSkeleton() {
  return (
    <div role="status" aria-busy="true" aria-label="Checking the connection" className="comp-cloudflare-skeleton comp-cloudflare-skeleton--overview space-y-6 p-4">
      <style>{SHIMMER}</style>
      <div className="space-y-2"><Bar width={96} /><Bar width={468} height={28} /></div>
      <div className="space-y-3">
        <Bar width={220} />
        <div className="grid max-w-[546px] grid-cols-3 gap-2">{Array.from({ length: 12 }, (_, i) => <Bar key={i} width="100%" height={58} />)}</div>
      </div>
    </div>
  );
}

/** One value of a table that is still being read. */
export function CfValueSkeleton() {
  return <span role="status" aria-label="Loading"><style>{SHIMMER}</style><Bar width={64} /></span>;
}

/** A few lines inside a drawer. */
export function CfLinesSkeleton({ label, lines = 3 }: { label: string; lines?: number }) {
  return (
    <div role="status" aria-busy="true" aria-label={label} className="comp-cloudflare-skeleton comp-cloudflare-skeleton--lines space-y-2.5">
      <style>{SHIMMER}</style>
      {WIDTHS.slice(0, lines).map((width, i) => <Bar key={i} width={`${width}%`} />)}
    </div>
  );
}

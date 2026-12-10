// Lean entity table for cloudflare pages. Plain semantic table (no
// SmartTable persistence coupling), BEM classes, and data-rp-* context
// anchors on every row (CLAUDE.md rule #32 — set inline; bundles can't
// import the core ctxAttrs helper).

import type { ReactNode } from "react";

export interface CfColumn<T> {
  key: string;
  label: string;
  render: (row: T) => ReactNode;
  width?: string;
}

interface CfTableProps<T> {
  bem: string; // e.g. "comp-cloudflare-dns__zones"
  rpType: string; // e.g. "cloudflare.zone"
  resourceId: string;
  columns: CfColumn<T>[];
  rows: T[];
  rowId: (row: T) => string;
  rowLabel: (row: T) => string;
  onRowClick?: (row: T) => void;
  emptyText: string;
  actions?: (row: T) => ReactNode;
}

export function CfTable<T>({
  bem,
  rpType,
  resourceId,
  columns,
  rows,
  rowId,
  rowLabel,
  onRowClick,
  emptyText,
  actions,
}: CfTableProps<T>) {
  if (rows.length === 0) {
    return <div className={`${bem}-empty p-6 text-center opacity-70`}>{emptyText}</div>;
  }
  return (
    <div className={`${bem} overflow-auto`}>
      <table className="w-full border-collapse">
        <thead>
          <tr className={`${bem}__head border-b`}>
            {columns.map((c) => (
              <th
                key={c.key}
                className="px-3 py-1.5 text-left font-medium opacity-70"
                style={c.width ? { width: c.width } : undefined}
              >
                {c.label}
              </th>
            ))}
            {actions && <th className="w-24 px-3 py-1.5" />}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={rowId(row)}
              className={`${bem}__row border-b hover:bg-muted/50 ${onRowClick ? "cursor-pointer" : ""}`}
              data-rp-id={rowId(row)}
              data-rp-type={rpType}
              data-rp-label={rowLabel(row)}
              data-rp-source={resourceId}
              onClick={onRowClick ? () => onRowClick(row) : undefined}
            >
              {columns.map((c) => (
                <td key={c.key} className="px-3 py-1.5">
                  {c.render(row)}
                </td>
              ))}
              {actions && (
                <td className="px-3 py-1.5 text-right" onClick={(e) => e.stopPropagation()}>
                  {actions(row)}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

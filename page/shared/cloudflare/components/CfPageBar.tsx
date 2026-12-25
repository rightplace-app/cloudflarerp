// The bar above a table: the areas of a page as tabs, or the way back from a list inside an item.

import type { ReactNode } from "react";
import { Button } from "@rightplace/ui";
import { ArrowLeft } from "lucide-react";

export function CfPageBar({ bem, children }: { bem: string; children: ReactNode }) {
  return (
    <div className={`${bem}__toolbar flex shrink-0 items-center gap-1 border-b-[0.5px] border-header-border px-3`} style={{ height: "var(--toolbar-height)" }}>
      {children}
    </div>
  );
}

export function CfTabs<S extends string>({ bem, tabs, value, onChange }: {
  bem: string;
  tabs: ReadonlyArray<{ id: S; label: string }>;
  value: S;
  onChange: (id: S) => void;
}) {
  return (
    <>
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          className={`${bem}__section-tab rounded px-2 py-1 ${value === tab.id ? "bg-muted font-medium" : "opacity-70"}`}
          onClick={() => tab.id !== value && onChange(tab.id)}
        >
          {tab.label}
        </button>
      ))}
    </>
  );
}

/** Back to the list, the item it belongs to, and that item's actions. */
export function CfCrumb({ bem, back, title, note, onBack, children }: {
  bem: string;
  back: string;
  title: string;
  note?: ReactNode;
  onBack: () => void;
  children?: ReactNode;
}) {
  return (
    <div className={`${bem}__crumb flex min-w-0 flex-1 items-center gap-2`}>
      <Button variant="ghost" size="sm" className={`${bem}__back shrink-0`} onClick={onBack}>
        <ArrowLeft className="mr-1 h-3.5 w-3.5" /> {back}
      </Button>
      <span className="min-w-0 truncate font-medium">{title}</span>
      {note && <span className="shrink-0 opacity-70">{note}</span>}
      <div className="flex-1" />
      {children}
    </div>
  );
}

export function CfError({ children }: { children: string | null }) {
  if (!children) return null;
  return <p role="alert" className="comp-cloudflare-error mx-3 my-2 shrink-0 break-words rounded-md bg-destructive/10 px-3 py-2 text-destructive">{children}</p>;
}

// React side of `lib/tablePersistence.ts`: reads a table's state once, then saves changes shortly
// after they stop. The table is remounted for another `storageKey`, so the key does not change here.

import { useCallback, useEffect, useRef, useState } from "react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import type { TableView } from "@rightplace/smart-table";
import { emptyTableState, loadTableState, saveTableState, type ActiveRange, type TableState } from "../lib/tablePersistence.js";

const SAVE_AFTER_MS = 800;

export function useTablePersistence(ctx: AppletCtx, storageKey: string, viewLabel: string) {
  const [state, setState] = useState<TableState>(() => emptyTableState(viewLabel));
  const [hydrated, setHydrated] = useState(false);
  const latest = useRef(state);
  const initial = useRef(state);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Nothing is written before the state was read, or when it could not be. */
  const wasRead = useRef(false);
  const left = useRef(false);

  const save = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    void saveTableState(ctx, storageKey, latest.current).catch(() => {});
  }, [ctx, storageKey]);

  useEffect(() => {
    let live = true;
    left.current = false;
    loadTableState(ctx, storageKey, viewLabel).then(
      (loaded) => {
        if (!live) return;
        latest.current = loaded;
        initial.current = loaded;
        wasRead.current = true;
        setState(loaded);
        setHydrated(true);
      },
      // Unreadable: the table opens plain, and nothing is written over what may be kept.
      () => live && setHydrated(true),
    );
    return () => {
      live = false;
      left.current = true;
      if (timer.current) save();
    };
  }, [ctx, storageKey, viewLabel, save]);

  const keep = useCallback(
    (patch: Partial<TableState>) => {
      latest.current = { ...latest.current, ...patch };
      if (!wasRead.current) return;
      if (left.current) return save(); // the table tells its last change while it is taken down
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(save, SAVE_AFTER_MS);
    },
    [save],
  );
  const change = useCallback(
    (patch: Partial<TableState>) => {
      setState((previous) => ({ ...previous, ...patch }));
      keep(patch);
    },
    [keep],
  );

  return {
    hydrated,
    views: state.views,
    activeViewId: state.activeViewId,
    activeRange: state.activeRange,
    initial: initial.current,
    onViewsChange: useCallback((views: TableView[]) => change({ views }), [change]),
    onActiveViewIdChange: useCallback((activeViewId: string | null) => change({ activeViewId }), [change]),
    onActiveRangeChange: useCallback((activeRange: ActiveRange | null) => change({ activeRange }), [change]),
    onScrollChange: useCallback((scrollTop: number, scrollLeft: number) => keep({ scrollTop, scrollLeft }), [keep]),
    setFocusedId: useCallback((focusedId: string | null) => keep({ focusedId }), [keep]),
  };
}

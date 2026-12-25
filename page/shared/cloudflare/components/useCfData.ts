// Reading Cloudflare data for a page: a list, the details of one item, and a second read when
// something else (an agent, another window) changed the data while the page is open.

import { useCallback, useEffect, useRef, useState } from "react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { cfErrorMessage } from "../lib/formatError.js";

const SETTLE_MS = 300;

/** Reads may overlap: an answer counts unless a read begun later was already answered. */
class Reads {
  private begun = 0;
  private answered = 0;
  begin() { return ++this.begun; }
  isLast(read: number) { return read === this.begun; }
  take(read: number) {
    if (read <= this.answered) return false;
    this.answered = read;
    return true;
  }
  /** Nothing begun so far counts any more. */
  forget() { this.answered = this.begun; }
}

/** Whether two JSON values say the same, whatever the order of their keys. */
function sameJson(a: unknown, b: unknown): boolean {
  const text = (value: unknown) =>
    JSON.stringify(value, (_, v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([x], [y]) => (x < y ? -1 : 1))) : v));
  return text(a) === text(b);
}

/** Calls `onChange` after a write method of this Applet succeeded on this Resource, whoever called it. */
export function useDataChanges(ctx: AppletCtx, onChange: () => void): void {
  const latest = useRef(onChange);
  latest.current = onChange;
  useEffect(() => {
    const changes = ctx.sdk?.dataChanges;
    if (!changes) return;
    let live = true;
    let stop: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const heard = () => {
      clearTimeout(timer);
      timer = setTimeout(() => live && latest.current(), SETTLE_MS);
    };
    changes.subscribe(heard).then(
      (unsubscribe) => (live ? (stop = unsubscribe) : unsubscribe()),
      () => {},
    );
    return () => {
      live = false;
      clearTimeout(timer);
      stop?.();
    };
  }, [ctx]);
}

export interface CfList<T> {
  rows: T[];
  /** The first answer (or refusal) is there. */
  ready: boolean;
  loading: boolean;
  error: string | null;
  /** Reads the list again, after `before` when given. A failure is in `error`, never thrown. */
  reload: (before?: () => Promise<unknown>) => Promise<void>;
  /** Shows a newer copy of one row without reading the list. */
  replace: (isRow: (row: T) => boolean, next: T) => void;
}

/** The rows `load` answers. Another `load` is another list: the earlier one's rows are never shown
 *  under it. While `live` is false (its table is not on screen) a change is read on return. */
export function useCfList<T>(ctx: AppletCtx, load: (() => Promise<T[] | null | undefined>) | null, live = true): CfList<T> {
  const [state, setState] = useState<{ of: typeof load; rows: T[]; ready: boolean; loading: boolean; error: string | null }>({
    of: null, rows: [], ready: false, loading: false, error: null,
  });
  const wanted = useRef(load);
  wanted.current = load;
  const [reads] = useState(() => new Reads());
  const stale = useRef(false);

  const reload = useCallback(
    async (before?: () => Promise<unknown>) => {
      // An action begun in a list that was left since: the list on screen is not its business.
      if (!load || load !== wanted.current) {
        await before?.();
        return;
      }
      const read = reads.begin();
      setState((s) => ({ of: load, rows: s.of === load ? s.rows : [], ready: s.of === load && s.ready, loading: true, error: null }));
      try {
        await before?.();
        const rows = (await load()) ?? [];
        if (reads.take(read)) setState({ of: load, rows, ready: true, loading: !reads.isLast(read), error: null });
      } catch (e) {
        if (reads.isLast(read) && reads.take(read)) {
          setState((s) => ({ of: load, rows: s.of === load ? s.rows : [], ready: true, loading: false, error: cfErrorMessage(e) }));
        }
      }
    },
    [load, reads],
  );

  useEffect(() => {
    void reload();
    return () => reads.forget();
  }, [reload, reads]);

  useDataChanges(ctx, () => {
    if (live) void reload();
    else stale.current = true;
  });
  useEffect(() => {
    if (!live || !stale.current) return;
    stale.current = false;
    void reload();
  }, [live, reload]);

  const replace = useCallback(
    (isRow: (row: T) => boolean, next: T) => setState((s) => ({ ...s, rows: s.rows.map((row) => (isRow(row) ? next : row)) })),
    [],
  );

  const { rows, ready, loading, error } = state.of === load ? state : { rows: [], ready: false, loading: load !== null, error: null };
  return { rows, ready, loading, error, reload, replace };
}

const OPEN_AFTER_MS = 150;

/** What the drawer reads about its item. The drawer is remounted for another item, so an answer is
 *  always the item's own. The read waits a moment: arrow keys pass over rows. While `held` (the user
 *  is changing it) what is shown stays; a newer copy is kept and shown when that ends. */
export function useCfDetail<T>(ctx: AppletCtx, load: () => Promise<T>, held = false) {
  const [state, setState] = useState<{ ready: boolean; data?: T; error: string | null; newer?: { data: T } }>({ ready: false, error: null });
  const latest = useRef(load);
  latest.current = load;
  const holding = useRef(held);
  holding.current = held;
  const [reads] = useState(() => new Reads());

  const reload = useCallback(async () => {
    const read = reads.begin();
    try {
      const data = await latest.current();
      if (!reads.take(read)) return;
      setState((s) => {
        if (!holding.current) return { ready: true, data, error: null };
        return { ...s, newer: sameJson(data, s.data) ? undefined : { data } };
      });
    } catch (e) {
      if (reads.isLast(read) && reads.take(read)) setState((s) => ({ ...s, error: cfErrorMessage(e) }));
    }
  }, [reads]);
  /** What was just saved is what Cloudflare has: an earlier answer no longer counts. */
  const replace = useCallback((data: T) => {
    reads.forget();
    setState({ ready: true, data, error: null });
  }, [reads]);

  useEffect(() => {
    const timer = setTimeout(() => void reload(), OPEN_AFTER_MS);
    return () => {
      clearTimeout(timer);
      reads.forget();
    };
  }, [reload, reads]);
  useDataChanges(ctx, () => void reload());
  useEffect(() => {
    if (!held) setState((s) => (s.newer ? { ready: true, data: s.newer.data, error: null } : s));
  }, [held]);

  return { ready: state.ready, data: state.data, error: state.error, changedElsewhere: !!state.newer, reload, replace };
}

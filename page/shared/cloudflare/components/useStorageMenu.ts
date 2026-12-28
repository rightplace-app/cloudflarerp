// The Storage part of the sidebar menu, and the place of the Storage page it leads to. Every page holds the
// menu; only the Storage page has a place.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { AppletCtx, SidebarAction } from "@rightplace/applet-sdk/v2";
import { callMethod } from "../lib/callMethod.js";
import {
  EMPTY_STORAGE_MENU, STORAGE_BLOCK, STORAGE_SECTIONS, STORAGE_SLUG, WORKERS_SLUG, readHandover, storagePlaceOf,
  type Handover, type StorageChild, type StorageMenu, type StoragePlace, type StorageSection,
} from "../lib/cloudflare-host-sidebar.js";

export interface StorageNav {
  place: StoragePlace;
  /** Counts the times somebody asked for a place: the same one asked for again opens again. */
  asked: number;
  go: (place: StoragePlace) => void;
  /** The page itself moved on (another row's drawer): the menu follows, nothing opens. */
  follow: (item: { id: string; label: string } | null) => void;
  /** The page read a list: the menu shows the same. */
  publish: (section: StorageSection, children: StorageChild[]) => void;
  /** Asked before the page leaves its place (unsaved changes). */
  setGuard: (guard: (next: () => void) => void) => void;
}

/** Which half of the Workers module shows: Workers and Queues, or Pages. */
export interface PagesNav {
  pages: boolean;
  /** Counts the times somebody asked: asked for again, a half starts at its list. */
  asked: number;
  go: (pages: boolean) => void;
  setGuard: (guard: (next: () => void) => void) => void;
}
const PagesNavContext = createContext<PagesNav | null>(null);
export const PagesNavProvider = PagesNavContext.Provider;

function usePagesPlace(): PagesNav {
  const [at, setAt] = useState({ pages: false, asked: 0 });
  const guard = useRef<(next: () => void) => void>((next) => next());
  const go = useCallback((pages: boolean) => guard.current(() => setAt((now) => ({ pages, asked: now.asked + 1 }))), []);
  const setGuard = useCallback((next: (run: () => void) => void) => { guard.current = next; }, []);
  return useMemo(() => ({ ...at, go, setGuard }), [at, go, setGuard]);
}

export function usePagesNav(): PagesNav {
  const given = useContext(PagesNavContext);
  const own = usePagesPlace();
  return given ?? own;
}

const StorageNavContext = createContext<StorageNav | null>(null);
export const StorageNavProvider = StorageNavContext.Provider;

/** The Storage page's place. On its own (a test, an older host) it keeps one itself. */
export function useStorageNav(): StorageNav {
  const given = useContext(StorageNavContext);
  const own = usePlace(null);
  const alone = useMemo(() => ({ ...own, publish: () => {} }), [own]);
  return given ?? alone;
}

function usePlace(first: StoragePlace | null) {
  const [at, setAt] = useState<{ place: StoragePlace; asked: number }>({ place: first ?? { section: "r2" }, asked: 0 });
  const guard = useRef<(next: () => void) => void>((next) => next());
  const go = useCallback((place: StoragePlace) => guard.current(() => setAt((now) => ({ place, asked: now.asked + 1 }))), []);
  const follow = useCallback((item: { id: string; label: string } | null) => setAt((now) => {
    if (now.place.item === item?.id) return now;
    const { section } = now.place;
    return { ...now, place: item ? { section, item: item.id, label: item.label } : { section } };
  }), []);
  const setGuard = useCallback((next: (run: () => void) => void) => { guard.current = next; }, []);
  return useMemo(() => ({ ...at, go, follow, setGuard }), [at, go, follow, setGuard]);
}

export function useStorageMenu(ctx: AppletCtx, slug: string, connected: boolean) {
  const resourceId = ctx.resourceId ?? "";
  const [menu, setMenu] = useState<StorageMenu>(EMPTY_STORAGE_MENU);
  const latest = useRef(menu);
  latest.current = menu;
  const at = usePlace(null);
  const { go } = at;
  const pagesNav = usePagesPlace();
  const { go: goPages } = pagesNav;
  /** What the last page handed over was read: before that nothing is drawn, so the menu does not jump. */
  const [ready, setReady] = useState(false);
  const [handed, setHanded] = useState<Handover>({});

  useEffect(() => {
    let live = true;
    void Promise.resolve(ctx.sdk?.workspaces?.takeSeed?.()).catch(() => null).then((seed) => {
      if (!live) return;
      const given = readHandover(seed);
      const { storageMenu, place, pages } = given;
      setHanded(given);
      setMenu((now) => ({ ...now, ...storageMenu }));
      if (place) go(place);
      if (pages) goPages(true);
      setReady(true);
    });
    return () => { live = false; };
  }, [ctx, go, goPages]);

  const publish = useCallback((section: StorageSection, children: StorageChild[]) => {
    setMenu((now) => ({
      ...now,
      children: { ...now.children, [section]: children },
      loading: now.loading.filter((id) => id !== section),
      failed: now.failed.filter((id) => id !== section),
    }));
  }, []);

  const load = useCallback((section: StorageSection) => {
    const source = STORAGE_SECTIONS.find((s) => s.id === section)?.children;
    if (!source || !connected || latest.current.loading.includes(section)) return;
    setMenu((now) => ({ ...now, loading: [...now.loading, section], failed: now.failed.filter((id) => id !== section) }));
    callMethod<Record<string, unknown>[] | null>(ctx, `@rightplace/${STORAGE_SLUG}.${source.method}`, { resourceId }).then(
      (rows) => publish(section, (rows ?? []).map(source.read)),
      () => setMenu((now) => ({ ...now, loading: now.loading.filter((id) => id !== section), failed: [...now.failed.filter((id) => id !== section), section] })),
    );
  }, [ctx, resourceId, connected, publish]);

  /** Handles an action of the Storage menu. A place to open is answered; the caller opens it. */
  const onAction = useCallback((action: SidebarAction): StoragePlace | null => {
    if (!("blockId" in action) || action.blockId !== STORAGE_BLOCK) return null;
    if (action.type === "expand") {
      const expanded = STORAGE_SECTIONS.map((s) => s.id).filter((id) => action.expanded.includes(id));
      const opened = expanded.filter((id) => !latest.current.expanded.includes(id));
      setMenu((now) => ({ ...now, expanded }));
      // A list that was read shows at once. One that failed is tried again.
      for (const id of opened) if (!latest.current.children[id] || latest.current.failed.includes(id)) load(id);
    } else if (action.type === "loadChildren") {
      const place = storagePlaceOf(action.id, {});
      if (place) load(place.section);
    } else if (action.type === "select") {
      return storagePlaceOf(action.id, latest.current.children);
    }
    return null;
  }, [load]);

  const handover = useMemo<Handover>(
    () => ({ storageMenu: { expanded: menu.expanded, children: menu.children }, ...(slug === STORAGE_SLUG && { place: at.place }), ...(slug === WORKERS_SLUG && pagesNav.pages && { pages: true }) }),
    [menu.expanded, menu.children, at.place, slug, pagesNav.pages],
  );
  const nav = useMemo<StorageNav>(() => ({ ...at, publish }), [at, publish]);
  return { menu, nav, pagesNav, ready, handed, handover, onAction };
}

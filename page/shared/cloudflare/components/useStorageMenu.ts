// The Storage part of the sidebar menu, and the place of the Storage page it leads to. Every page holds the
// menu; only the Storage page has a place.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { AppletCtx, SidebarAction } from "@rightplace/applet-sdk/v2";
import { callMethod } from "../lib/callMethod.js";
import {
  EMPTY_STORAGE_MENU, STORAGE_BLOCK, STORAGE_SECTIONS, STORAGE_SLUG, readHandover, rowId, storagePlaceOf,
  type Handover, type StorageChild, type StorageMenu, type StoragePlace, type StorageSection,
} from "../lib/cloudflare-host-sidebar.js";
import type { R2Folder } from "../lib/r2Files.js";

export interface StorageNav {
  place: StoragePlace;
  /** Counts the times somebody asked for a place: the same one asked for again opens again. */
  asked: number;
  go: (place: StoragePlace) => void;
  /** The page itself moved on (another row's drawer): the menu follows, nothing opens. */
  follow: (item: { id: string; label: string } | null) => void;
  /** The page read a list: the menu shows the same. */
  publish: (section: StorageSection, children: StorageChild[]) => void;
  /** The same for the folders in a bucket or in one of its folders. */
  publishFolders: (bucket: string, folder: string, folders: string[]) => void;
  /** Asked before the page leaves its place (unsaved changes). */
  setGuard: (guard: (next: () => void) => void) => void;
}

const StorageNavContext = createContext<StorageNav | null>(null);
export const StorageNavProvider = StorageNavContext.Provider;

/** The Storage page's place. On its own (a test, an older host) it keeps one itself. */
export function useStorageNav(): StorageNav {
  const given = useContext(StorageNavContext);
  const own = usePlace(null);
  const alone = useMemo(() => ({ ...own, publish: () => {}, publishFolders: () => {} }), [own]);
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
  /** What the last page handed over was read: before that nothing is drawn, so the menu does not jump. */
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let live = true;
    void Promise.resolve(ctx.sdk?.workspaces?.takeSeed?.()).catch(() => null).then((seed) => {
      if (!live) return;
      const { storageMenu, place } = readHandover(seed);
      setMenu((now) => ({ ...now, ...storageMenu }));
      if (place) go(place);
      setReady(true);
    });
    return () => { live = false; };
  }, [ctx, go]);

  /** A list was read: what it holds goes into the menu. */
  const settle = useCallback((row: string, holds: (now: StorageMenu) => Partial<StorageMenu>) => setMenu((now) => ({
    ...now, ...holds(now), loading: now.loading.filter((id) => id !== row), failed: now.failed.filter((id) => id !== row),
  })), []);
  const publish = useCallback((section: StorageSection, children: StorageChild[]) => {
    settle(section, (now) => ({ children: { ...now.children, [section]: children } }));
  }, [settle]);
  const publishFolders = useCallback((bucket: string, folder: string, folders: string[]) => {
    const row = rowId({ section: "r2", item: bucket, folder });
    settle(row, (now) => ({ folders: { ...now.folders, [row]: folders } }));
  }, [settle]);

  const load = useCallback((row: string) => {
    const place = storagePlaceOf(row, {});
    if (!place || !connected || latest.current.loading.includes(row)) return;
    const { section, item, folder = "" } = place;
    const source = STORAGE_SECTIONS.find((s) => s.id === section)?.children;
    if (!source || (item !== undefined && section !== "r2")) return;
    const ask = <T,>(method: string, params = {}) => callMethod<T>(ctx, `@rightplace/${STORAGE_SLUG}.${method}`, { resourceId, ...params });
    setMenu((now) => ({ ...now, loading: [...now.loading, row], failed: now.failed.filter((id) => id !== row) }));
    (item === undefined
      ? ask<Record<string, unknown>[] | null>(source.method).then((rows) => publish(section, (rows ?? []).map(source.read)))
      : foldersIn((cursor) => ask<R2Folder>("listObjects", { bucket: item, ...(folder && { prefix: folder }), ...(cursor && { cursor }) })).then((folders) => publishFolders(item, folder, folders))
    ).catch(() => setMenu((now) => ({ ...now, loading: now.loading.filter((id) => id !== row), failed: [...now.failed.filter((id) => id !== row), row] })));
  }, [ctx, resourceId, connected, publish, publishFolders]);

  /** Handles an action of the Storage menu. A place to open is answered; the caller opens it. */
  const onAction = useCallback((action: SidebarAction): StoragePlace | null => {
    if (!("blockId" in action) || action.blockId !== STORAGE_BLOCK) return null;
    if (action.type === "expand") {
      const { expanded } = action;
      const opened = expanded.filter((id) => !latest.current.expanded.includes(id));
      const known = (id: string) => latest.current.children[id as StorageSection] ?? latest.current.folders[id];
      setMenu((now) => ({ ...now, expanded }));
      // A list that was read shows at once. One that failed is tried again.
      for (const id of opened) if (!known(id) || latest.current.failed.includes(id)) load(id);
    } else if (action.type === "loadChildren") {
      load(action.id);
    } else if (action.type === "select") {
      return storagePlaceOf(action.id, latest.current.children);
    }
    return null;
  }, [load]);

  const handover = useMemo<Handover>(
    () => ({ storageMenu: { expanded: STORAGE_SECTIONS.map((s) => s.id).filter((id) => menu.expanded.includes(id)), children: menu.children }, ...(slug === STORAGE_SLUG && { place: at.place }) }),
    [menu.expanded, menu.children, at.place, slug],
  );
  const nav = useMemo<StorageNav>(() => ({ ...at, publish, publishFolders }), [at, publish, publishFolders]);
  return { menu, nav, ready, handover, onAction };
}

/** The folders of one folder. A long one comes in parts; the menu reads the first few. */
async function foldersIn(read: (cursor?: string) => Promise<R2Folder>): Promise<string[]> {
  const all: string[] = [];
  let cursor: string | undefined;
  for (let part = 0; part < 5; part++) {
    const page = await read(cursor);
    all.push(...page.folders);
    cursor = page.cursor;
    if (!cursor) break;
  }
  return all;
}

// The folder tree beside a bucket's files. A folder is read when it is opened, or when the page has read it anyway.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FileNode } from "@rightplace/file-navigator";
import { lastPart, stepsOf, type R2Folder } from "../lib/r2Files.js";
import type { CfMethods } from "./useCfMethods.js";

/** The bucket's own row. No key can be this: a folder's ends with a slash. */
export const ROOT = "bucket";
const above = (folder: string) => stepsOf(folder).at(-2)?.prefix ?? "";

/** `open` is the folder on screen, `shown` the folders in it; null while they are read. */
export function useR2Folders(call: CfMethods["call"], bucket: string, open: string, shown: string[] | null) {
  const [known, setKnown] = useState<Record<string, string[]>>({});
  const [loading, setLoading] = useState<ReadonlySet<string>>(new Set());
  const [expanded, setExpanded] = useState<string[]>([ROOT]);
  const asked = useRef(new Set<string>());

  const read = useCallback(async (folder: string) => {
    if (asked.current.has(folder)) return;
    asked.current.add(folder);
    setLoading(new Set(asked.current));
    try {
      const all: string[] = [];
      let cursor: string | undefined;
      // A folder with very many entries comes in parts; the tree takes the folders of the first few.
      for (let part = 0; part < 5; part++) {
        const page: R2Folder = await call<R2Folder>("@rightplace/cloudflare-storage.listObjects", { bucket, ...(folder && { prefix: folder }), ...(cursor && { cursor }) });
        all.push(...page.folders);
        cursor = page.cursor;
        if (!cursor) break;
      }
      setKnown((now) => ({ ...now, [folder]: all }));
    } catch {
      // Closed again, so that opening it tries once more.
      setExpanded((now) => now.filter((id) => id !== folder));
    } finally {
      asked.current.delete(folder);
      setLoading(new Set(asked.current));
    }
  }, [call, bucket]);

  // What the page read is in the tree at once.
  const list = shown?.join("\n");
  useEffect(() => { if (shown) setKnown((now) => ({ ...now, [open]: shown })); }, [open, list]);
  // The way to the open folder is open.
  useEffect(() => {
    const way = [ROOT, ...stepsOf(open).slice(0, -1).map((step) => step.prefix)];
    setExpanded((now) => (way.every((id) => now.includes(id)) ? now : [...new Set([...now, ...way])]));
  }, [open]);
  // So is the open folder itself, also one made here that R2 does not know yet.
  useEffect(() => {
    const missing = stepsOf(open).find((step) => known[above(step.prefix)]?.includes(step.prefix) === false);
    if (missing) setKnown((now) => ({ ...now, [above(missing.prefix)]: [...now[above(missing.prefix)], missing.prefix].sort() }));
  }, [open, known]);
  useEffect(() => {
    for (const id of expanded) {
      const folder = id === ROOT ? "" : id;
      // The page reads the open one itself.
      if (!known[folder] && folder !== open) void read(folder);
    }
  }, [expanded, known, open, read]);

  const data = useMemo(() => {
    const node = (folder: string): FileNode => ({
      id: folder || ROOT, name: folder ? lastPart(folder) : bucket, type: "folder", ...(known[folder] && { children: known[folder].map(node) }),
    });
    return [node("")];
  }, [known, bucket]);

  return {
    data, loading, expanded, setExpanded,
    /** Reads again: every open folder, or the ones that hold these. */
    reload: useCallback((changed?: string[]) => {
      for (const folder of new Set(changed ? changed.map(above) : expanded.map((id) => (id === ROOT ? "" : id)))) if (folder !== open) void read(folder);
    }, [expanded, open, read]),
  };
}

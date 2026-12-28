// The files of one R2 bucket, in the file table WordPress Files and Local Folder have: look, go into folders, upload,
// copy the public address, delete. R2 has no folders of its own: a folder is what files have before a slash. The folder tree is
// a sidebar of this page, not of the Resource's menu (owner, 2026-12-27).

import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { FileNavigator, FileTable, type FileNode, type FileTableViewMode } from "@rightplace/file-navigator";
import { Button, ContextMenu, Modal, RemoteMedia, registerRemoteMediaAcquire, type ContextMenuItem, type ContextMenuState } from "@rightplace/ui";
import { Archive, Check, Copy, FolderOpen, FolderPlus, Info, Link, Loader2, RefreshCw, Trash2, Upload, X } from "lucide-react";
import { CfTableSkeleton } from "../../cloudflare/components/CfSkeleton.js";
import { ConfirmModal } from "../../cloudflare/components/ConfirmModal.js";
import { useCfDetail, useCfList } from "../../cloudflare/components/useCfData.js";
import type { CfMethods } from "../../cloudflare/components/useCfMethods.js";
import { ROOT, useR2Folders } from "../../cloudflare/components/useR2Folders.js";
import { useR2Upload, type UploadState } from "../../cloudflare/components/useR2Upload.js";
import { addressOf, folderNameProblem, isPicture, lastPart, rowsOf, stepsOf, treeOf, type R2Address, type R2Folder, type R2Row } from "../../cloudflare/lib/r2Files.js";
import { loadKept, saveKept } from "../../cloudflare/lib/tablePersistence.js";

const ST = "@rightplace/cloudflare-storage";
const BEM = "comp-cloudflare-storage";
/** The page stops at this many entries of one folder and says so. */
const MOST = 5000;
/** A folder with more files than this is not deleted in one go. */
const MOST_DELETED = 1000;
const HEADER_BUTTON = "flex size-7 items-center justify-center rounded-md hover:bg-foreground/[0.06] disabled:opacity-70";
const COLUMNS = [{ name: "Name", width: 340 }, { name: "Type" }, { name: "Size" }, { name: "Modified" }];

export function R2Files({ ctx, resourceId, call, bucket, folder: prefix, busy, runAction, onFolder }: {
  ctx: AppletCtx; resourceId: string; call: CfMethods["call"]; bucket: string; folder: string; busy: boolean;
  runAction: (fn: () => Promise<void>) => Promise<void>; onFolder: (folder: string) => void;
}) {
  const load = useMemo(() => async () => {
    const all: R2Row[] = [];
    let cursor: string | undefined;
    do {
      const page: R2Folder = await call<R2Folder>(`${ST}.listObjects`, { bucket, ...(prefix && { prefix }), ...(cursor && { cursor }) });
      all.push(...rowsOf(page, prefix));
      cursor = page.cursor;
    } while (cursor && all.length < MOST);
    return all;
  }, [call, bucket, prefix]);
  const files = useCfList(ctx, load);
  const { data: addresses } = useCfDetail(ctx, useCallback(async () => (await call<{ addresses: R2Address[] }>(`${ST}.listBucketAddresses`, { bucket })).addresses, [call, bucket]));
  const upload = useR2Upload(ctx, call, bucket, prefix, files.reload);
  const addressFor = (key: string) => addressOf(addresses ?? [], key);

  // Folders made here that hold nothing yet: R2 knows of them with their first file.
  const [made, setMade] = useState<string[]>([]);
  const rows = useMemo(() => {
    const there = new Set(files.rows.map((row) => row.key));
    const more = made.filter((key) => key !== prefix && key.startsWith(prefix) && !key.slice(prefix.length, -1).includes("/") && !there.has(key));
    return [...files.rows, ...more.map((key) => ({ key, name: lastPart(key), folder: true }))];
  }, [files.rows, made, prefix]);

  // Once R2 has one it is R2's: it goes when its last file goes.
  useEffect(() => {
    if (!files.ready) return;
    const there = new Set([...files.rows.map((row) => row.key), ...(files.rows.length ? [prefix] : [])]);
    setMade((now) => (now.some((key) => there.has(key)) ? now.filter((key) => !there.has(key)) : now));
  }, [files.ready, files.rows, prefix]);

  const folders = useR2Folders(call, bucket, prefix, files.ready && !files.error ? rows.filter((row) => row.folder).map((row) => row.key) : null);
  const refresh = () => { void files.reload(); folders.reload(); };

  // The folder read last stays until the next one is there.
  const shown = useRef<{ prefix: string; rows: R2Row[] } | null>(null);
  if (files.ready) shown.current = { prefix, rows };
  const { root, open } = useMemo(() => (shown.current ? treeOf(shown.current.prefix, shown.current.rows) : { root: [], open: null }), [files.ready, prefix, rows]);

  const [selected, setSelected] = useState<string[]>([]);
  const [details, setDetails] = useState<string | null>(null);
  const [creating, setCreating] = useState<{ type: "folder" } | null>(null);
  const [menu, setMenu] = useState<ContextMenuState | null>(null);
  const [removing, setRemoving] = useState<{ title: string; message: string; keys: string[]; ids: string[] } | null>(null);
  const { viewMode, gridSize, navWidth, navCollapsed, setView } = useView(ctx);
  const dragOver = useDragOver(ctx);
  usePictures(ctx);
  useEffect(() => { setSelected([]); setDetails(null); setCreating(null); }, [prefix]);

  /** Opens the panel under the row again, also one that was closed there. */
  const showDetails = (id: string) => { setSelected([]); setDetails(id); setTimeout(() => setSelected([id])); };

  const askRemove = (ids: string[]) => void runAction(async () => {
    const keys: string[] = [];
    for (const id of ids) {
      if (!id.endsWith("/")) keys.push(id);
      else keys.push(...(await keysIn(call, bucket, id, MOST_DELETED - keys.length)));
      if (keys.length > MOST_DELETED) throw new Error(`These are more than ${MOST_DELETED} files. Delete the folders inside one by one.`);
    }
    const inFolders = ids.some((id) => id.endsWith("/"));
    if (!keys.length) return setMade((now) => now.filter((key) => !ids.some((id) => key.startsWith(id)))); // only folders made here
    setRemoving({
      title: ids.length === 1 ? `Delete ${lastPart(ids[0])}` : `Delete ${ids.length} items`,
      message: `Delete ${ids.length === 1 ? (inFolders ? `the folder ${ids[0]} and the ${filesWord(keys.length)} in it` : ids[0]) : `${filesWord(keys.length)}${inFolders ? ", with everything in the folders," : ""}`} from ${bucket}? This cannot be undone.`,
      keys,
      ids,
    });
  });
  const remove = ({ keys, ids }: { keys: string[]; ids: string[] }) => void runAction(async () => {
    setRemoving(null);
    const failed: Array<{ message: string }> = [];
    try {
      for (let at = 0; at < keys.length; at += 20) failed.push(...(await call<{ failed: Array<{ message: string }> }>(`${ST}.deleteObjects`, { bucket, keys: keys.slice(at, at + 20) })).failed);
    } finally {
      setSelected([]);
      folders.reload(ids);
      await files.reload();
    }
    // The open folder went with it: the page goes to the nearest one that is left.
    const gone = ids.find((id) => id.endsWith("/") && prefix.startsWith(id));
    if (gone && !failed.length) onFolder(stepsOf(gone).at(-2)?.prefix ?? "");
    if (failed.length) throw new Error(keys.length === 1 ? failed[0].message : `${failed.length} of ${filesWord(keys.length)} could not be deleted: ${failed[0].message}`);
  });

  const makeFolder = (name: string) => {
    setCreating(null);
    const problem = folderNameProblem(name);
    if (problem) return void runAction(async () => { throw new Error(problem); });
    const key = `${prefix}${name}/`;
    setMade((now) => (now.includes(key) ? now : [...now, key]));
    onFolder(key);
  };

  const copyItem = (label: string, icon: ContextMenuItem["icon"], text: string | null): ContextMenuItem => ({
    label, icon, disabled: text === null, onAction: () => { setMenu(null); if (text !== null) void navigator.clipboard.writeText(text); },
  });
  const run = (action: () => void) => () => { setMenu(null); action(); };
  const separator: ContextMenuItem = { label: "", separator: true, onAction: () => {} };
  const at = (event: ReactMouseEvent, items: ContextMenuItem[]) => { event.preventDefault(); event.stopPropagation(); setMenu({ x: event.clientX, y: event.clientY, items }); };
  const rowMenu = (node: FileNode, event: ReactMouseEvent) => {
    // A row of the selection stands for all of it.
    const ids = selected.includes(node.id) ? selected : [node.id];
    if (ids !== selected) { setSelected(ids); if (node.id !== details) setDetails(null); }
    showMenu(node, ids, event);
  };
  const showMenu = (node: FileNode, ids: string[], event: ReactMouseEvent) => {
    const folder = node.type === "folder";
    at(event, [
      ...(ids.length > 1 ? [] : [
        folder ? { label: "Open", icon: FolderOpen, onAction: run(() => onFolder(node.id)) } : { label: "Details", icon: Info, onAction: run(() => showDetails(node.id)) },
        separator,
        ...(folder ? [] : [copyItem(addresses?.length === 0 ? "Copy public address (none)" : "Copy public address", Link, addressFor(node.id))]),
        copyItem("Copy path", Copy, node.id),
        copyItem("Copy name", Copy, node.name),
        separator,
      ]),
      { label: ids.length > 1 ? `Delete ${ids.length} items` : "Delete", icon: Trash2, danger: true, disabled: busy, onAction: run(() => askRemove(ids)) },
    ]);
  };
  const sending = ["choosing", "asking", "sending"].includes(upload.state.step);
  const emptyMenu = (event: ReactMouseEvent) => at(event, [
    { label: "Upload files", icon: Upload, disabled: sending, onAction: run(() => void upload.start()) },
    { label: "New folder", icon: FolderPlus, onAction: run(() => setCreating({ type: "folder" })) },
    separator,
    { label: "Refresh", icon: RefreshCw, onAction: run(refresh) },
  ]);

  return (
    <div className={`${BEM}__files relative flex h-full min-h-0 select-none flex-col`}>
      {dragOver && <div className={`${BEM}__drop pointer-events-none absolute inset-0 z-50 border-2 border-primary/40`} />}
      {files.error && <p role="alert" className="mx-3 my-2 shrink-0 break-words rounded-md bg-destructive/10 px-3 py-2 text-destructive">{files.error}</p>}
      <UploadBar state={upload.state} error={upload.error} addressFor={addressFor} onDismiss={upload.dismiss} />
      {files.rows.length >= MOST && <p className="shrink-0 border-b-[0.5px] border-header-border px-3 py-1.5 opacity-70">The first {files.rows.length} of this folder are shown.</p>}
      {made.includes(prefix) && files.ready && !files.rows.length && <p className={`${BEM}__new-folder shrink-0 border-b-[0.5px] border-header-border px-3 py-1.5 opacity-70`}>Upload a file to keep this folder: R2 has no empty ones.</p>}
      <div className="flex min-h-0 flex-1">
      <div className={`${BEM}__folders flex min-h-0 shrink-0 flex-col`}>
        <FileNavigator
          data={folders.data}
          foldersOnly
          loadingIds={new Set([...folders.loading].map((folder) => folder || ROOT))}
          selected={[prefix || ROOT]}
          onSelect={(_, node) => onFolder(node.id === ROOT ? "" : node.id)}
          expanded={folders.expanded}
          onExpand={folders.setExpanded}
          resolveIcon={(node) => (node.id === ROOT ? Archive : undefined)}
          onContextMenu={(node, event) => (node.id === ROOT ? emptyMenu(event) : showMenu(node, [node.id], event))}
          indentSize={16}
          fitParent
          resizable
          resizeEdge="right"
          width={navWidth}
          onResize={(width) => setView({ navWidth: width })}
          minWidth={120}
          maxWidth={400}
          collapsible
          collapsed={navCollapsed}
          onCollapsedChange={(collapsed) => setView({ navCollapsed: collapsed })}
        />
      </div>
      {shown.current ? (
        <FileTable
          node={open}
          rootData={root}
          rowAnchorSource={resourceId}
          onNavigate={(node) => onFolder(node?.id ?? "")}
          selected={selected}
          onSelect={(ids) => { setSelected(ids); if (ids[0] !== details) setDetails(null); }}
          multiSelect
          onDoubleClick={(node) => showDetails(node.id)}
          showInfoOnClick={details !== null}
          onContextMenu={rowMenu}
          onEmptyContextMenu={emptyMenu}
          creating={creating}
          onCreate={makeFolder}
          onCreateCancel={() => setCreating(null)}
          resolveFileUrl={(node) => (node.type === "file" && isPicture(node.name) ? addressFor(node.id) : null)}
          renderThumbnail={({ src, alt, kind, className, onError }) => <RemoteMedia src={src} resourceId={resourceId} kind={kind} alt={alt} className={className} onError={onError && (() => onError())} />}
          viewMode={viewMode}
          onViewModeChange={(mode) => setView({ viewMode: mode })}
          gridSize={gridSize}
          onGridSizeChange={(size) => setView({ gridSize: size })}
          headerActions={
            <div className="flex shrink-0 items-center gap-0.5">
              <button type="button" className={`${BEM}__refresh ${HEADER_BUTTON}`} title="Refresh" aria-label="Refresh" onClick={refresh}><RefreshCw className={`size-4 ${files.loading ? "animate-spin" : ""}`} /></button>
              <button type="button" className={`${BEM}__new-folder-btn ${HEADER_BUTTON}`} title="New folder" aria-label="New folder" onClick={() => setCreating({ type: "folder" })}><FolderPlus className="size-4" /></button>
              <Button size="sm" className={`${BEM}__upload ml-1 gap-1.5`} disabled={sending} onClick={() => void upload.start()}><Upload size={14} /> Upload</Button>
            </div>
          }
          className="min-h-0 flex-1"
        />
      ) : <div className="min-h-0 min-w-0 flex-1"><CfTableSkeleton columns={COLUMNS} label="Loading the files" /></div>}
      </div>
      <ContextMenu state={menu} onClose={() => setMenu(null)} />
      {removing && <ConfirmModal title={removing.title} message={removing.message} busy={busy} onConfirm={() => remove(removing)} onClose={() => setRemoving(null)} />}
      {upload.state.step === "asking" && (
        <Modal open onClose={upload.cancel} size="sm" className="comp-cloudflare-r2-replace">
          <Modal.Header>{upload.state.there.length === 1 ? "A file is there already" : `${upload.state.there.length} files are there already`}</Modal.Header>
          <Modal.Body>
            <ul className="max-h-48 space-y-1 overflow-y-auto">{upload.state.there.map((name) => <li key={name} className="break-words">{name}</li>)}</ul>
            <p className="mt-3 opacity-70">Replacing loses the old content. This cannot be undone.</p>
            {upload.state.files.length > upload.state.there.length && (
              <Button variant="ghost" size="sm" className="mt-2" onClick={upload.skip}>Upload only the other {upload.state.files.length - upload.state.there.length}</Button>
            )}
          </Modal.Body>
          <Modal.Footer>
            <Button variant="outline" size="lg" className="flex-1" onClick={upload.cancel}>Cancel</Button>
            <Button variant="destructive" size="lg" className="flex-1" onClick={upload.replace}>Replace</Button>
          </Modal.Footer>
        </Modal>
      )}
    </div>
  );
}

const filesWord = (n: number) => `${n} ${n === 1 ? "file" : "files"}`;

/** Every file in a folder and in the folders inside; stops when there are more than `most`. */
async function keysIn(call: CfMethods["call"], bucket: string, folder: string, most: number): Promise<string[]> {
  const keys: string[] = [];
  const todo = [folder];
  while (todo.length && keys.length <= most) {
    const prefix = todo.pop();
    let cursor: string | undefined;
    do {
      const page: R2Folder = await call<R2Folder>(`${ST}.listObjects`, { bucket, prefix, ...(cursor && { cursor }) });
      keys.push(...page.objects.map((one) => one.key));
      todo.push(...page.folders);
      cursor = page.cursor;
    } while (cursor && keys.length <= most);
  }
  return keys;
}

/** List or pictures, how large, and the folder sidebar: kept for the Resource. */
function useView(ctx: AppletCtx) {
  const [view, set] = useState<{ viewMode: FileTableViewMode; gridSize: number; navWidth: number; navCollapsed: boolean }>({ viewMode: "table", gridSize: 100, navWidth: 200, navCollapsed: false });
  const latest = useRef(view);
  useEffect(() => {
    let live = true;
    loadKept(ctx, "r2-files").then((kept) => {
      const { viewMode, gridSize, navWidth, navCollapsed } = (kept ?? {}) as Record<string, unknown>;
      if (!live) return;
      const within = (value: unknown, least: number, most: number, usual: number) => (typeof value === "number" ? Math.min(most, Math.max(least, value)) : usual);
      latest.current = { viewMode: viewMode === "grid" ? "grid" : "table", gridSize: within(gridSize, 60, 200, 100), navWidth: within(navWidth, 120, 400, 200), navCollapsed: navCollapsed === true };
      set(latest.current);
    }, () => {});
    return () => { live = false; };
  }, [ctx]);
  const setView = (change: Partial<typeof view>) => {
    latest.current = { ...latest.current, ...change };
    set(latest.current);
    void saveKept(ctx, "r2-files", latest.current).catch(() => {});
  };
  return { ...view, setView };
}

/** Files from the desktop are over the page. */
function useDragOver(ctx: AppletCtx): boolean {
  const [over, setOver] = useState(false);
  useEffect(() => {
    const enter = (event: DragEvent) => { if (event.dataTransfer?.types.includes("Files")) setOver(true); };
    // Only leaving the page counts; moving between its elements also fires dragleave.
    const leave = (event: DragEvent) => { if (event.relatedTarget === null) setOver(false); };
    const end = () => setOver(false);
    const stop = ctx.sdk?.drops?.on(end);
    window.addEventListener("dragover", enter);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", end);
    return () => { stop?.(); window.removeEventListener("dragover", enter); window.removeEventListener("dragleave", leave); window.removeEventListener("drop", end); };
  }, [ctx]);
  return over;
}

/** A page may show no picture from another address: they come through RightPlace's own store. */
function usePictures(ctx: AppletCtx) {
  useEffect(() => {
    const media = ctx.sdk?.remoteMedia;
    if (media && !(globalThis as { __rp?: { appletBrowserMode?: boolean } }).__rp?.appletBrowserMode) registerRemoteMediaAcquire((resourceId, url) => media.acquire(resourceId, url));
  }, [ctx]);
}

function UploadBar({ state, error, addressFor, onDismiss }: { state: UploadState; error: string | null; addressFor: (key: string) => string | null; onDismiss: () => void }) {
  if (!error && state.step !== "choosing" && state.step !== "sending" && state.step !== "done") return null;
  const addresses = state.step === "done" ? state.keys.map(addressFor).filter((one): one is string => one !== null) : [];
  return (
    <div role="status" className={`${BEM}__upload-bar flex shrink-0 flex-wrap items-center gap-2 border-b-[0.5px] border-header-border px-3 py-1.5`}>
      {error ? <span className="min-w-0 flex-1 break-words text-destructive">{error}</span>
        : state.step === "choosing" ? <><Loader2 size={14} className="animate-spin" /><span className="flex-1">Preparing the files</span></>
        : state.step === "sending" ? <><Loader2 size={14} className="animate-spin" /><span className="min-w-0 flex-1 truncate">Uploading {state.at} of {state.of}: {state.name}</span></>
        : state.step === "done" && (
          <div className="min-w-0 flex-1 space-y-1">
            {state.keys.length > 0 && <p className="font-medium">{filesWord(state.keys.length)} uploaded</p>}
            {state.refused.map((one) => <p key={one.name} className="break-words text-destructive">{one.name}: {one.message}</p>)}
          </div>
        )}
      {addresses.length > 0 && <CopyButton text={addresses.join("\n")} label={addresses.length === 1 ? "Copy address" : `Copy ${addresses.length} addresses`} />}
      {(error || state.step === "done") && <Button size="sm" variant="ghost" aria-label="Dismiss" title="Dismiss" onClick={onDismiss}><X size={14} /></Button>}
    </div>
  );
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setCopied("yes"); } catch { setCopied("no"); }
    setTimeout(() => setCopied(null), 2000);
  };
  return (
    <Button size="sm" variant="outline" className={`${BEM}__copy gap-1.5`} onClick={() => void copy()}>
      {copied === "yes" ? <Check size={14} /> : <Copy size={14} />} {copied === "yes" ? "Copied" : copied === "no" ? "Could not copy" : label}
    </Button>
  );
}

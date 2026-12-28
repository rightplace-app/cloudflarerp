// The files of an R2 bucket as folders and rows, and what an upload needs to know. Without the page.

export interface R2Object { key: string; size?: number; modified?: string; contentType?: string | null; storageClass?: string | null }
export interface R2Folder { objects: R2Object[]; folders: string[]; cursor?: string }
export interface R2Row extends R2Object { name: string; folder: boolean }
export interface R2Address { url: string; kind: "domain" | "trial"; ready: boolean }

/** A row of the file table. Its id is the key; a folder's ends with a slash. */
export interface R2Node { id: string; name: string; type: "file" | "folder"; size?: number; modifiedAt?: number; children?: R2Node[] }

export const lastPart = (key: string) => key.replace(/\/$/, "").split("/").pop() || "/";

export function rowsOf(folder: R2Folder, prefix: string): R2Row[] {
  return [
    ...folder.folders.map((key) => ({ key, name: lastPart(key), folder: true })),
    // Some tools keep an empty object for the folder itself.
    ...folder.objects.filter((one) => one.key !== prefix).map((one) => ({ ...one, name: lastPart(one.key), folder: false })),
  ];
}

/** `2026/12/` as the steps of the way back: each with its own prefix. A key may begin with a slash or have two: that folder is named `/`. */
export function stepsOf(prefix: string): Array<{ name: string; prefix: string }> {
  const parts = prefix.split("/").slice(0, -1);
  return parts.map((name, i) => ({ name: name || "/", prefix: `${parts.slice(0, i + 1).join("/")}/` }));
}

/** The rows of the open folder as the file table wants them: the folders down to it, with the rows in the last. */
export function treeOf(prefix: string, rows: R2Row[]): { root: R2Node[]; open: R2Node | null } {
  let level: R2Node[] = rows.map((row) => ({
    id: row.key, name: row.name, type: row.folder ? "folder" : "file", ...(row.size !== undefined && { size: row.size }), ...(row.modified && { modifiedAt: Date.parse(row.modified) }),
  }));
  let open: R2Node | null = null;
  for (const step of stepsOf(prefix).reverse()) {
    const node: R2Node = { id: step.prefix, name: step.name, type: "folder", children: level };
    open ??= node;
    level = [node];
  }
  return { root: level, open };
}

/** Why a new folder cannot have this name; null when it can. */
export function folderNameProblem(name: string): string | null {
  return name.includes("/") || name === "." || name === ".." || /[\u0000-\u001f\u007f]/.test(name) ? "A folder's name cannot have a slash in it, and cannot be . or .." : null;
}

export const isPicture = (name: string) => /\.(png|jpe?g|gif|webp|bmp|avif|ico)$/i.test(name);

export function sizeOf(bytes: number | undefined): string {
  if (bytes === undefined || bytes === null) return "";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes, unit = -1;
  do { value /= 1024; unit++; } while (value >= 1024 && unit < units.length - 1);
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

/** The address the public opens a file at, when the bucket has one. The bucket's own domain goes before Cloudflare's trial address. */
export function addressOf(addresses: R2Address[], key: string): string | null {
  const ready = addresses.filter((one) => one.ready);
  const base = ready.find((one) => one.kind === "domain") ?? ready[0];
  return base ? `${base.url}/${key.split("/").map(encodeURIComponent).join("/")}` : null;
}

const TYPES: Record<string, string> = {
  avif: "image/avif", css: "text/css", csv: "text/csv", gif: "image/gif", gz: "application/gzip", htm: "text/html", html: "text/html", ico: "image/x-icon", jpeg: "image/jpeg", jpg: "image/jpeg",
  js: "text/javascript", json: "application/json", m4a: "audio/mp4", md: "text/markdown", mjs: "text/javascript", mov: "video/quicktime", mp3: "audio/mpeg", mp4: "video/mp4", pdf: "application/pdf",
  png: "image/png", svg: "image/svg+xml", txt: "text/plain", wasm: "application/wasm", wav: "audio/wav", webm: "video/webm", webp: "image/webp", woff: "font/woff", woff2: "font/woff2", xml: "application/xml", zip: "application/zip",
};
/** What a browser will take the file for. */
export const contentTypeOf = (name: string) => TYPES[name.split(".").pop()?.toLowerCase() ?? ""] ?? "application/octet-stream";

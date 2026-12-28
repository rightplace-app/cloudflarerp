// The files of an R2 bucket as folders and rows, and what an upload needs to know. Without the page.

export interface R2Object { key: string; size?: number; modified?: string; contentType?: string | null; storageClass?: string | null }
export interface R2Folder { objects: R2Object[]; folders: string[]; cursor?: string }
export interface R2Row extends R2Object { name: string; folder: boolean }
export interface R2Address { url: string; kind: "domain" | "trial"; ready: boolean }

export const lastPart = (key: string) => key.replace(/\/$/, "").split("/").pop() ?? key;

export function rowsOf(folder: R2Folder, prefix: string): R2Row[] {
  return [
    ...folder.folders.map((key) => ({ key, name: lastPart(key), folder: true })),
    // Some tools keep an empty object for the folder itself.
    ...folder.objects.filter((one) => one.key !== prefix).map((one) => ({ ...one, name: lastPart(one.key), folder: false })),
  ];
}

/** `2026/12/` as the steps of the way back: each with its own prefix. */
export function stepsOf(prefix: string): Array<{ name: string; prefix: string }> {
  const parts = prefix.split("/").filter(Boolean);
  return parts.map((name, i) => ({ name, prefix: `${parts.slice(0, i + 1).join("/")}/` }));
}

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

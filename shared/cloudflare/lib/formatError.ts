// Robustly extract a human message from whatever a failed ctx.methods
// call (or cfApi) throws. The applet method bridge rejects with a
// MethodError instance, a Tauri envelope ({ code, message, details }),
// a nested ({ error: { message } }), a plain string, or a bare object —
// String(e) on the object cases yields the useless "[object Object]".
//
// Mirrors the core app's normalizeAppletMethodError message extraction,
// which bundles can't import (rule #28 boundary).

export function cfErrorMessage(e: unknown): string {
  if (e == null) return "Unknown error";
  if (typeof e === "string") return e;
  if (e instanceof Error && e.message) return e.message;

  if (typeof e === "object") {
    const obj = e as {
      message?: unknown;
      errorMessage?: unknown;
      error?: unknown;
      code?: unknown;
      details?: unknown;
    };
    // Nested envelope: { error: { message } } or { error: "..." }.
    if (obj.error && typeof obj.error === "object") {
      const nested = cfErrorMessage(obj.error);
      if (nested && nested !== "Unknown error") return nested;
    }
    if (typeof obj.error === "string" && obj.error) return obj.error;
    if (typeof obj.message === "string" && obj.message) return obj.message;
    if (typeof obj.errorMessage === "string" && obj.errorMessage) return obj.errorMessage;
    // Cloudflare-style detail strings, or a code with no message.
    if (typeof obj.details === "string" && obj.details) return obj.details;
    if (typeof obj.code === "string" && obj.code) return obj.code;

    try {
      const json = JSON.stringify(e);
      if (json && json !== "{}") return json;
    } catch {
      /* fall through */
    }
  }
  return String(e);
}

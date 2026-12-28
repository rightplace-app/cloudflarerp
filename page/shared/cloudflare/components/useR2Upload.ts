// Uploads into one folder of a bucket: files are chosen or dropped, copied by RightPlace, and sent one after another.

import { useCallback, useEffect, useRef, useState } from "react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { cfErrorMessage } from "../lib/formatError.js";
import { contentTypeOf, type R2Folder } from "../lib/r2Files.js";
import type { CfMethods } from "./useCfMethods.js";

const ST = "@rightplace/cloudflare-storage";
/** Core keeps files for sending only for the Applet that owns the Resource. */
const CORE = "@rightplace/cloudflare-core";
interface Prepared { artifactId: string; name: string; bytes: number }
interface Refused { name: string; message: string }

export type UploadState =
  | { step: "idle" }
  | { step: "choosing" }
  /** These names are there already. */
  | { step: "asking"; there: string[]; files: Prepared[]; refused: Refused[]; prefix: string }
  | { step: "sending"; name: string; at: number; of: number }
  | { step: "done"; keys: string[]; refused: Refused[] };

export function useR2Upload(ctx: AppletCtx, call: CfMethods["call"], bucket: string, prefix: string, onSent: () => Promise<void>) {
  const [state, setState] = useState<UploadState>({ step: "idle" });
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);
  const where = useRef({ prefix, onSent });
  where.current = { prefix, onSent };

  const discard = useCallback((files: Prepared[]) => {
    if (files.length) void call(`${CORE}.discardUploads`, { artifactIds: files.map((f) => f.artifactId) }).catch(() => {});
  }, [call]);

  const send = useCallback(async (files: Prepared[], refused: Refused[], to: string) => {
    const keys: string[] = [];
    const failed = [...refused];
    for (const [i, file] of files.entries()) {
      setState({ step: "sending", name: file.name, at: i + 1, of: files.length });
      const key = `${to}${file.name}`;
      try {
        await call(`${CORE}.uploadPrepared`, { bucket, key, contentType: contentTypeOf(file.name), artifactId: file.artifactId, bytes: file.bytes });
        keys.push(key);
      } catch (e) {
        failed.push({ name: file.name, message: cfErrorMessage(e) });
      }
    }
    setState({ step: "done", keys, refused: failed });
    running.current = false;
    if (keys.length) await where.current.onSent();
  }, [call, bucket]);

  /** With the receipt of a drop, else the person picks files. */
  const start = useCallback(async (receiptId?: string) => {
    if (running.current) return;
    running.current = true;
    setError(null);
    setState({ step: "choosing" });
    const to = where.current.prefix; // the folder may be left while files are chosen
    try {
      const { files, refused } = await call<{ files: Prepared[]; refused: Refused[] }>(
        `${CORE}.prepareUploads`, { upload: crypto.randomUUID(), ...(receiptId && { receiptId }) }, receiptId ? { fileSources: [{ kind: "native-drop", receiptId }] } : undefined,
      );
      if (!files.length) {
        setState(refused.length ? { step: "done", keys: [], refused } : { step: "idle" });
        running.current = false;
        return;
      }
      let there: string[];
      try { there = await namesThere(call, bucket, to, files.map((f) => f.name)); } catch (e) { discard(files); throw e; }
      if (there.length) setState({ step: "asking", there, files, refused, prefix: to });
      else await send(files, refused, to);
    } catch (e) {
      setError(cfErrorMessage(e));
      setState({ step: "idle" });
      running.current = false;
    }
  }, [call, bucket, send, discard]);

  useEffect(() => {
    let last = "";
    return ctx.sdk?.drops?.on((drop) => {
      if (drop.receiptId === last) return;
      last = drop.receiptId;
      if (drop.names.length) void start(drop.receiptId);
      else if (drop.directoryNames.length) setError("Folders cannot be uploaded yet. Drop the files in them.");
    });
  }, [ctx, start]);

  return {
    state,
    error,
    start,
    replace: () => { if (state.step === "asking") void send(state.files, state.refused, state.prefix); },
    /** Sends only what replaces nothing. */
    skip: () => {
      if (state.step !== "asking") return;
      const there = new Set(state.there);
      discard(state.files.filter((f) => there.has(f.name)));
      void send(state.files.filter((f) => !there.has(f.name)), state.refused, state.prefix);
    },
    cancel: () => { if (state.step === "asking") { discard(state.files); running.current = false; setState({ step: "idle" }); } },
    dismiss: () => { setState((now) => (now.step === "done" ? { step: "idle" } : now)); setError(null); },
  };
}

/** Which of these names the folder has now. Asked name by name: a folder can hold more than one answer shows. */
async function namesThere(call: CfMethods["call"], bucket: string, prefix: string, names: string[]): Promise<string[]> {
  const first = await call<R2Folder>(`${ST}.listObjects`, { bucket, prefix });
  const known = new Set(first.objects.map((one) => one.key));
  const there: string[] = [];
  for (const name of names) {
    const key = `${prefix}${name}`;
    if (known.has(key)) there.push(name);
    else if (first.cursor && (await call<R2Folder>(`${ST}.listObjects`, { bucket, prefix: key })).objects.some((one) => one.key === key)) there.push(name);
  }
  return there;
}

// The DNS changes of one zone that are not sent yet, and the ones that were. Kept on this computer, so
// they are still there when the tab was left, and a change that was sent can be taken back later.

import { useCallback, useEffect, useRef, useState } from "react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { countChanges, emptyDraft, type DnsDraft } from "../lib/dnsDraft.js";
import { loadKept, saveKept } from "../lib/tablePersistence.js";

export interface SentChanges { at: number; lines: string[]; undo: DnsDraft }
interface Kept { draft: DnsDraft; sent: SentChanges[] }

const KEEP_SENT = 10;
const NOTHING: Kept = { draft: emptyDraft(), sent: [] };

function read(value: unknown): Kept {
  const kept = (value && typeof value === "object" ? value : {}) as Partial<Kept>;
  const whole = (d: Partial<DnsDraft> | undefined): d is DnsDraft => !!d && typeof d.edits === "object" && typeof d.deleted === "object" && Array.isArray(d.added);
  return { draft: whole(kept.draft) ? kept.draft : emptyDraft(), sent: Array.isArray(kept.sent) ? kept.sent.filter((s) => whole(s?.undo) && Array.isArray(s.lines)) : [] };
}

export function useDnsDraft(ctx: AppletCtx, zoneId: string) {
  const key = `dnsDraft:${zoneId}`;
  const [kept, setKept] = useState<Kept>(NOTHING);
  const [ready, setReady] = useState(false);
  const [notKept, setNotKept] = useState(false);
  const latest = useRef(kept);

  useEffect(() => {
    let live = true;
    loadKept(ctx, key).then(
      (value) => {
        if (!live) return;
        latest.current = read(value);
        setKept(latest.current);
        setReady(true);
      },
      () => { if (live) { setNotKept(true); setReady(true); } },
    );
    return () => { live = false; };
  }, [ctx, key]);

  const change = useCallback((next: (now: Kept) => Kept) => {
    latest.current = next(latest.current);
    setKept(latest.current);
    saveKept(ctx, key, latest.current).then(() => setNotKept(false), () => setNotKept(true));
  }, [ctx, key]);

  return {
    ready,
    draft: kept.draft,
    sent: kept.sent,
    count: countChanges(kept.draft),
    /** The changes are on the page only: leaving it loses them. */
    notKept,
    current: useCallback(() => latest.current.draft, []),
    update: useCallback((next: (draft: DnsDraft) => DnsDraft) => change((now) => ({ ...now, draft: next(now.draft) })), [change]),
    /** Cloudflare has them: the draft is empty and can be taken back. */
    markSent: useCallback((lines: string[], undo: DnsDraft) => change((now) => ({ draft: emptyDraft(), sent: [{ at: Date.now(), lines, undo }, ...now.sent].slice(0, KEEP_SENT) })), [change]),
    /** Lays the undoing of a sent change into the draft; it is reviewed and sent like any other. */
    takeBack: useCallback((one: SentChanges) => change((now) => ({ draft: one.undo, sent: now.sent })), [change]),
  };
}

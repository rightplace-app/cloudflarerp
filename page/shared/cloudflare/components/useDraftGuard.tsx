// Unsaved changes in the drawer: whatever would leave them asks first, and waits while they are
// being saved.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { ConfirmModal } from "./ConfirmModal.js";

type DraftState = "clean" | "dirty" | "saving";

export interface DraftGuard {
  /** What the form `owner` holds. Another form's word never changes it. */
  report: (owner: object, state: DraftState) => void;
  /** Whether a form holds changes that are not saved yet, being saved included. */
  isHeld: () => boolean;
  /** Runs `next` now, after the user agreed to lose the changes, or once they are saved. A save
   *  that fails keeps the form, so `next` is then forgotten. */
  guard: (next: () => void) => void;
  /** Counts what was discarded: the drawer is drawn anew, so its form does not keep the text. */
  discards: number;
}

export function useDraftGuard(): { draft: DraftGuard; discardModal: ReactNode } {
  const held = useRef<{ owner: object; state: DraftState } | null>(null);
  const afterSave = useRef<(() => void) | null>(null);
  const [pending, setPending] = useState<{ next: () => void } | null>(null);
  const [discards, setDiscards] = useState(0);

  const report = useCallback((owner: object, state: DraftState) => {
    if (state === "clean") {
      if (held.current?.owner !== owner) return;
      held.current = null;
      const next = afterSave.current;
      afterSave.current = null;
      next?.();
      return;
    }
    if (state === "dirty" && held.current?.owner === owner && held.current.state === "saving") afterSave.current = null;
    held.current = { owner, state };
  }, []);
  const isHeld = useCallback(() => held.current !== null, []);
  const guard = useCallback((next: () => void) => {
    if (!held.current) next();
    else if (held.current.state === "saving") afterSave.current = next;
    else setPending({ next });
  }, []);

  const draft = useMemo(() => ({ report, isHeld, guard, discards }), [report, isHeld, guard, discards]);
  return {
    draft,
    discardModal: pending && (
      <ConfirmModal
        title="Discard changes"
        message="The drawer has changes that are not saved. Discard them?"
        confirmLabel="Discard"
        onClose={() => setPending(null)}
        onConfirm={() => {
          held.current = null;
          setDiscards((n) => n + 1);
          setPending(null);
          pending.next();
        }}
      />
    ),
  };
}

/** Tells the guard what this form holds, until the form is gone. */
export function useDraft({ report }: DraftGuard, dirty: boolean, saving: boolean): void {
  const [owner] = useState(() => ({}));
  const state: DraftState = saving ? "saving" : dirty ? "dirty" : "clean";
  useEffect(() => report(owner, state), [report, owner, state]);
  useEffect(() => () => report(owner, "clean"), [report, owner]);
}

// Self-contained confirm dialog for destructive cloudflare actions
// (delete record/bucket/namespace/tunnel, purge cache, …). Provider-free
// so it works in any mount context. Render it when a confirm is pending.

import { useEffect, useState } from "react";
import { Button, Input, Label, Modal } from "@rightplace/ui";
import { cfErrorMessage } from "../lib/formatError.js";

/** For a whole bucket or database: its name is typed, and only where the settings allow deleting. */
export interface TypedName {
  name: string;
  allowed: () => Promise<boolean>;
}

interface Props {
  title: string;
  message: string;
  confirmLabel?: string;
  busy?: boolean;
  typed?: TypedName;
  onConfirm: () => void;
  onClose: () => void;
}

export function ConfirmModal({ title, message, confirmLabel = "Delete", busy, typed, onConfirm, onClose }: Props) {
  const [allowed, setAllowed] = useState<boolean | null>(typed ? null : true);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState("");
  // Once for each opening: the person may have changed the setting since the last one.
  useEffect(() => {
    if (!typed) return;
    let live = true;
    typed.allowed().then((yes) => live && setAllowed(yes), (e) => live && setError(cfErrorMessage(e)));
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const off = allowed === false;
  const ready = allowed === true && (!typed || text === typed.name);

  return (
    <Modal open onClose={onClose} size="sm" className="comp-cloudflare-confirm-modal">
      <Modal.Header>{off ? "Deleting is off" : title}</Modal.Header>
      <Modal.Body>
        {error ? (
          <p role="alert" className="comp-cloudflare-confirm-modal__error">{error}</p>
        ) : off ? (
          <p className="comp-cloudflare-confirm-modal__off opacity-70">
            Deleting buckets and databases is off for this Applet. Turn it on in this Applet's settings, under Deletion.
          </p>
        ) : (
          <form
            className="comp-cloudflare-confirm-modal__form flex flex-col gap-3"
            onSubmit={(event) => { event.preventDefault(); if (ready && !busy) onConfirm(); }}
          >
            <p className="opacity-70">{message}</p>
            {typed && (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="cloudflare-confirm-name">Type <strong className="select-text">{typed.name}</strong> to confirm</Label>
                <Input id="cloudflare-confirm-name" className="comp-cloudflare-confirm-modal__name" autoFocus disabled={busy || allowed === null} value={text} onChange={(event) => setText(event.target.value)} />
              </div>
            )}
          </form>
        )}
      </Modal.Body>
      <Modal.Footer>
        <Button variant="outline" size="lg" className="flex-1" onClick={onClose} disabled={busy}>
          {off ? "Close" : "Cancel"}
        </Button>
        {!off && (
          <Button variant="destructive" size="lg" className="flex-1" onClick={onConfirm} disabled={busy || !ready}>
            {confirmLabel}
          </Button>
        )}
      </Modal.Footer>
    </Modal>
  );
}

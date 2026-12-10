// Self-contained confirm dialog for destructive cloudflare actions
// (delete record/bucket/namespace/tunnel, purge cache, …). Provider-free
// so it works in any mount context. Render it when a confirm is pending.

import { Button, Modal } from "@rightplace/ui";

interface Props {
  title: string;
  message: string;
  confirmLabel?: string;
  busy?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

export function ConfirmModal({ title, message, confirmLabel = "Delete", busy, onConfirm, onClose }: Props) {
  return (
    <Modal open onClose={onClose} size="sm" className="comp-cloudflare-confirm-modal">
      <Modal.Header>{title}</Modal.Header>
      <Modal.Body>
        <p className="opacity-70">{message}</p>
      </Modal.Body>
      <Modal.Footer>
        <Button variant="outline" size="lg" className="flex-1" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button variant="destructive" size="lg" className="flex-1" onClick={onConfirm} disabled={busy}>
          {confirmLabel}
        </Button>
      </Modal.Footer>
    </Modal>
  );
}

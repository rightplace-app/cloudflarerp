// "Give it a name" create-modal used by storage/workers/tunnels pages
// (bucket, KV namespace, D1 database, queue, tunnel).

import { useState } from "react";
import { Button, Input, Label, Modal } from "@rightplace/ui";

interface Props {
  title: string;
  label: string;
  placeholder?: string;
  busy: boolean;
  onClose: () => void;
  onSubmit: (name: string) => void;
}

export function NamePromptModal({ title, label, placeholder, busy, onClose, onSubmit }: Props) {
  const [name, setName] = useState("");
  return (
    <Modal open onClose={onClose} size="sm" className="comp-cloudflare-name-modal">
      <Modal.Header>{title}</Modal.Header>
      <Modal.Body>
        <div className="space-y-1.5">
          <Label>{label}</Label>
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={placeholder}
            autoFocus
            onKeyDown={(e) => {
              if (e.key === "Enter" && name.trim() && !busy) onSubmit(name.trim());
            }}
          />
        </div>
      </Modal.Body>
      <Modal.Footer>
        <Button variant="outline" size="lg" className="flex-1" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button
          size="lg"
          className="flex-1"
          disabled={busy || !name.trim()}
          onClick={() => onSubmit(name.trim())}
        >
          Create
        </Button>
      </Modal.Footer>
    </Modal>
  );
}

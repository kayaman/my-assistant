import type { FileMeta } from '@notes/core';
import { useId, useState } from 'react';
import { Modal } from '../ui/Modal';
import { folderLabel } from './fileList';

type Props = {
  file: FileMeta;
  /** The vault's folders (the root is added). */
  folders: readonly string[];
  /** Resolves with an error message to keep the dialog open and show it. */
  onMove: (folder: string) => Promise<string | undefined>;
  onClose: () => void;
};

/** M11b: "Move to folder…" for an attachment: pick the vault root or a folder. */
export function MoveFileDialog(props: Props) {
  return (
    <Modal title={`Move “${props.file.name}”`} onClose={props.onClose}>
      <MoveFileForm {...props} />
    </Modal>
  );
}

export function MoveFileForm({ file, folders, onMove, onClose }: Props) {
  const [folder, setFolder] = useState(file.folder);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const selectId = useId();
  const errId = useId();
  const options = [
    '',
    ...[...new Set(folders)].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' })),
  ];
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy) return;
        if (folder === file.folder) {
          onClose();
          return;
        }
        setBusy(true);
        try {
          const err = await onMove(folder);
          if (err) setError(err);
        } finally {
          setBusy(false);
        }
      }}
    >
      <label className="field" htmlFor={selectId}>
        <span>Folder</span>
        <select
          id={selectId}
          value={folder}
          onChange={(e) => {
            setFolder(e.target.value);
            setError(undefined);
          }}
          aria-invalid={!!error}
          aria-describedby={error ? errId : undefined}
        >
          {options.map((f) => (
            <option key={f} value={f}>
              {folderLabel(f)}
            </option>
          ))}
        </select>
      </label>
      <p className="field-hint">
        Embeds by name keep finding the file, unless a file of the same name sits closer to the
        note.
      </p>
      {error && (
        <p className="field-error" id={errId} role="alert">
          {error}
        </p>
      )}
      <div className="modal-actions">
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className="btn btn-primary" disabled={busy}>
          Move
        </button>
      </div>
    </form>
  );
}

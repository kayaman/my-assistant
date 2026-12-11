import { pathKey } from '@notes/core';
import { useId, useState } from 'react';
import { folderLabel } from '../files/fileList';
import { fileTargets, folderOfItem, type MoveItem, nameOfItem, pickerFolders } from '../folderMove';
import { Modal } from '../ui/Modal';

type Props = {
  /** A note, an attachment (M11b) or a folder (M12). */
  item: MoveItem;
  /** The vault's folders (the root is added). */
  folders: readonly string[];
  /** Note paths, for folders only they imply. */
  notePaths?: readonly string[];
  /** Resolves with an error message to keep the dialog open and show it. */
  onMove: (folder: string) => Promise<string | undefined>;
  onClose: () => void;
};

const HINTS: Record<MoveItem['kind'], string> = {
  note: 'Links to it by name keep working.',
  file: 'Embeds by name keep finding the file, unless a file of the same name sits closer to the note.',
  folder: 'Its notes, subfolders and attachments move with it. Links by name keep working.',
};

/**
 * "Move to folder…": pick the vault root or a folder. A folder can't go inside itself; an
 * attachment can't go to the root.
 */
export function MoveToFolderDialog(props: Props) {
  return (
    <Modal title={`Move “${nameOfItem(props.item)}”`} onClose={props.onClose}>
      <MoveToFolderForm {...props} />
    </Modal>
  );
}

export function MoveToFolderForm({ item, folders, notePaths, onMove, onClose }: Props) {
  const all = pickerFolders(folders, item.kind === 'folder' ? item.path : undefined, notePaths);
  const options = item.kind === 'file' ? fileTargets(all) : all;
  const here = folderOfItem(item);
  const [folder, setFolder] = useState(
    () => options.find((f) => pathKey(f) === pathKey(here)) ?? options[0] ?? '',
  );
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const selectId = useId();
  const errId = useId();
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy) return;
        if (pathKey(folder) === pathKey(here)) {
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
      <p className="field-hint">{HINTS[item.kind]}</p>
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

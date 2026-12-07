import type { FileMeta } from '@notes/core';
import { useState } from 'react';
import { Icon } from '../ui/Icon';
import { ConfirmDialog } from '../ui/Modal';
import { formatBytes } from './upload';

/** "Attachments" in the left sidebar: name and size; click opens, editors can delete. */
export function FilesSection({
  files,
  error,
  canEdit,
  onOpen,
  onDelete,
}: {
  files: FileMeta[] | undefined;
  error: unknown;
  canEdit: boolean;
  onOpen: (file: FileMeta) => void;
  onDelete: (file: FileMeta) => Promise<void>;
}) {
  const [open, setOpen] = useState(true);
  const [confirm, setConfirm] = useState<FileMeta>();
  if (!error && !files?.length) return null;

  return (
    <section className="tags files" aria-labelledby="files-h">
      <h2 id="files-h">
        <button
          type="button"
          className="section-toggle"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        >
          <Icon name="chevron" size={12} /> Attachments
        </button>
      </h2>
      {open &&
        (error ? (
          <p className="sidebar-note" role="alert">
            Couldn't load the attachments: {String(error)}
          </p>
        ) : (
          <ul className="file-list">
            {files?.map((f) => (
              <li key={f.id} className={f.status === 'ready' ? 'file-row' : 'file-row pending'}>
                <button
                  type="button"
                  className="file-open"
                  disabled={f.status !== 'ready'}
                  title={f.status === 'ready' ? `Open “${f.name}”` : 'Upload not finished'}
                  onClick={() => onOpen(f)}
                >
                  <span className="file-name">{f.name}</span>
                  <small>{f.status === 'ready' ? formatBytes(f.size) : 'incomplete'}</small>
                </button>
                {canEdit && (
                  <button
                    type="button"
                    className="icon-btn file-delete"
                    aria-label={`Delete attachment ${f.name}`}
                    title="Delete attachment"
                    onClick={() => setConfirm(f)}
                  >
                    <Icon name="trash" size={14} />
                  </button>
                )}
              </li>
            ))}
          </ul>
        ))}
      {confirm && (
        <ConfirmDialog
          title="Delete attachment?"
          message={
            <p>
              “{confirm.name}” will be deleted for everyone in this vault. Notes that embed it will
              show it as missing.
            </p>
          }
          confirmLabel="Delete attachment"
          danger
          onClose={() => setConfirm(undefined)}
          onConfirm={async () => {
            await onDelete(confirm);
            setConfirm(undefined);
          }}
        />
      )}
    </section>
  );
}

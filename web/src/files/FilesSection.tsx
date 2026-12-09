import type { FileMeta } from '@notes/core';
import { useState } from 'react';
import { filesUnder } from '../offline/attachments';
import { OFFLINE_HINT } from '../offline/ui';
import { Icon } from '../ui/Icon';
import { fileFolders, folderLabel } from './fileList';
import { formatBytes } from './upload';

/**
 * "Attachments" in the left sidebar: name, folder (M11b) and size; a folder filter; click
 * opens, editors can move one to another folder or to the trash (M9: no confirmation, the
 * caller offers Undo). Offline (M11b) the files kept on this device still open; the rest and
 * every change are disabled with the offline hint.
 */
export function FilesSection({
  files,
  error,
  canEdit,
  offline = false,
  held,
  initialFolder,
  onOpen,
  onDelete,
  onMove,
}: {
  files: FileMeta[] | undefined;
  error: unknown;
  canEdit: boolean;
  offline?: boolean;
  /** Ids of the files kept on this device. */
  held?: ReadonlySet<string>;
  /** The filter to start with (undefined: all folders). */
  initialFolder?: string;
  onOpen: (file: FileMeta) => void;
  onDelete: (file: FileMeta) => Promise<void>;
  onMove: (file: FileMeta) => void;
}) {
  const [open, setOpen] = useState(true);
  const [folder, setFolder] = useState<string | undefined>(initialFolder);
  if (!error && !files?.length) return null;

  const folders = fileFolders(files ?? []);
  // A folder that emptied out (moved, deleted) no longer filters.
  const current =
    folder !== undefined && folders.some((f) => f.toLowerCase() === folder.toLowerCase())
      ? folder
      : undefined;
  const shown = current === undefined ? (files ?? []) : filesUnder(files ?? [], current);
  const changeAttrs = offline ? { disabled: true, title: OFFLINE_HINT } : {};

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
          <>
            {folders.length > 1 && (
              <div className="file-filter">
                <select
                  aria-label="Show attachments in"
                  value={current ?? ''}
                  onChange={(e) =>
                    setFolder(e.target.value === '' ? undefined : e.target.value.slice(1))
                  }
                >
                  <option value="">All folders</option>
                  {folders.map((f) => (
                    // A leading '/' tells "the vault root" ('/') apart from "all" ('').
                    <option key={f} value={`/${f}`}>
                      {folderLabel(f)}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <ul className="file-list">
              {shown.map((f) => {
                const ready = f.status === 'ready';
                const unavailable = offline && !held?.has(f.id);
                return (
                  <li key={f.id} className={ready ? 'file-row' : 'file-row pending'}>
                    <button
                      type="button"
                      className="file-open"
                      aria-label={`Open ${f.name}`}
                      disabled={!ready || unavailable}
                      title={
                        !ready
                          ? 'Upload not finished'
                          : unavailable
                            ? OFFLINE_HINT
                            : `Open “${f.name}”${held?.has(f.id) ? ' (kept offline)' : ''}`
                      }
                      onClick={() => onOpen(f)}
                    >
                      <span className="file-text">
                        <span className="file-name">{f.name}</span>
                        {current === undefined && f.folder && (
                          <span className="file-folder">{f.folder}</span>
                        )}
                      </span>
                      <small>{ready ? formatBytes(f.size) : 'incomplete'}</small>
                    </button>
                    {canEdit && (
                      <>
                        <button
                          type="button"
                          className="icon-btn file-action"
                          aria-label={`Move attachment ${f.name} to a folder`}
                          title="Move to folder…"
                          disabled={!ready}
                          {...changeAttrs}
                          onClick={() => onMove(f)}
                        >
                          <Icon name="move" size={14} />
                        </button>
                        <button
                          type="button"
                          className="icon-btn file-action"
                          aria-label={`Move attachment ${f.name} to the trash`}
                          title="Move to trash"
                          {...changeAttrs}
                          onClick={() => void onDelete(f)}
                        >
                          <Icon name="trash" size={14} />
                        </button>
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          </>
        ))}
    </section>
  );
}

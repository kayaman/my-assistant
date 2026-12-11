import type { FileMeta, NoteMeta, TrashedFile, TrashedNote, TrashRes } from '@notes/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ApiError, api } from '../api';
import { formatBytes } from '../files/upload';
import { ConfirmDialog } from '../ui/Modal';

const DAY = 86_400_000;

/** Whole days until the item is purged, rounded up; 0 once it is due. */
export function daysLeft(expiresAt: string, now: number): number {
  return Math.max(0, Math.ceil((Date.parse(expiresAt) - now) / DAY));
}

type Kind = 'note' | 'file';
type Item = { kind: Kind; id: string; name: string; folder: string; detail?: string } & Pick<
  TrashedNote,
  'deletedAt' | 'deletedBy' | 'expiresAt'
>;

function items(trash: TrashRes): Item[] {
  const notes = trash.notes.map(
    (n): Item => ({
      kind: 'note',
      id: n.id,
      name: n.title,
      folder: n.path.includes('/') ? n.path.slice(0, n.path.lastIndexOf('/')) : '',
      deletedAt: n.deletedAt,
      deletedBy: n.deletedBy,
      expiresAt: n.expiresAt,
    }),
  );
  const files = trash.files.map(
    (f: TrashedFile): Item => ({
      kind: 'file',
      id: f.id,
      name: f.name,
      folder: '',
      detail: `Attachment, ${formatBytes(f.size)}`,
      deletedAt: f.deletedAt,
      deletedBy: f.deletedBy,
      expiresAt: f.expiresAt,
    }),
  );
  return [...notes, ...files].sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
}

export function TrashList({
  trash,
  error,
  canEdit,
  now,
  nameOf,
  onRestore,
  onPurge,
  onEmpty,
}: {
  trash: TrashRes | undefined;
  error: unknown;
  canEdit: boolean;
  now: number;
  nameOf: (userId: string) => string;
  onRestore: (kind: Kind, id: string) => void;
  onPurge: (kind: Kind, id: string, name: string) => void;
  onEmpty: () => void;
}) {
  const list = trash ? items(trash) : [];
  return (
    <section className="view-page" aria-labelledby="trash-h">
      <header className="view-head">
        <h1 id="trash-h">Trash</h1>
        {canEdit && list.length > 0 && (
          <button type="button" className="btn btn-danger-quiet" onClick={onEmpty}>
            Empty trash
          </button>
        )}
      </header>
      <p className="view-intro">
        Deleted notes and attachments stay here for 30 days, then they are deleted for good.
        {!canEdit && ' You can view this library, so the trash is read-only for you.'}
      </p>
      {error ? (
        <p className="panel-note" role="alert">
          Couldn’t load the trash. {String(error)}
        </p>
      ) : !trash ? (
        <p className="panel-note">Loading…</p>
      ) : list.length === 0 ? (
        <p className="view-empty">The trash is empty.</p>
      ) : (
        <ul className="trash-list">
          {list.map((it) => {
            const left = daysLeft(it.expiresAt, now);
            return (
              <li key={`${it.kind}:${it.id}`} className="trash-item">
                <div className="trash-main">
                  <span className="trash-name">{it.name}</span>
                  {it.folder && <small className="trash-folder">{it.folder}</small>}
                  {it.detail && <small className="trash-folder">{it.detail}</small>}
                  <small className="trash-meta">
                    Deleted by {nameOf(it.deletedBy)}{' '}
                    <time dateTime={it.deletedAt}>
                      {new Date(it.deletedAt).toLocaleDateString()}
                    </time>{' '}
                    · {left} {left === 1 ? 'day' : 'days'} left
                  </small>
                </div>
                {canEdit && (
                  <div className="trash-actions">
                    <button
                      type="button"
                      className="btn btn-small"
                      onClick={() => onRestore(it.kind, it.id)}
                    >
                      Restore
                    </button>
                    <button
                      type="button"
                      className="btn btn-small btn-danger-quiet"
                      onClick={() => onPurge(it.kind, it.id, it.name)}
                    >
                      Delete forever
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

type Confirm = { kind: 'purge'; item: Kind; id: string; name: string } | { kind: 'empty' };

/** The vault's trash (route /v/<id>/trash): restore, purge one, or empty it (editors). */
export function TrashView({
  vaultId,
  canEdit,
  nameOf,
  onRestoredNote,
  onRestoredFile,
  notify,
}: {
  vaultId: string;
  canEdit: boolean;
  nameOf: (userId: string) => string;
  onRestoredNote: (meta: NoteMeta) => void;
  onRestoredFile: (meta: FileMeta) => void;
  notify: (text: string) => void;
}) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['trash', vaultId], queryFn: () => api.trash(vaultId) });
  const [confirm, setConfirm] = useState<Confirm>();
  const refresh = () => qc.invalidateQueries({ queryKey: ['trash', vaultId] });
  const fail = (e: unknown) =>
    notify(
      e instanceof ApiError && e.code === 'trash_not_found'
        ? 'That item is no longer in the trash.'
        : `Something went wrong. ${e instanceof Error ? e.message : String(e)}`,
    );

  const restore = async (kind: Kind, id: string) => {
    try {
      if (kind === 'note') {
        const before = q.data?.notes.find((n) => n.id === id);
        const meta = await api.restoreTrashedNote(vaultId, id);
        onRestoredNote(meta);
        notify(
          before && before.path !== meta.path
            ? `Restored as “${meta.title}”: “${before.title}” was taken.`
            : `Restored “${meta.title}”.`,
        );
      } else {
        const before = q.data?.files.find((f) => f.id === id);
        const meta = await api.restoreTrashedFile(vaultId, id);
        onRestoredFile(meta);
        notify(
          before && before.name !== meta.name
            ? `Restored as “${meta.name}”: “${before.name}” was taken.`
            : `Restored “${meta.name}”.`,
        );
      }
    } catch (e) {
      fail(e);
    }
    await refresh();
  };

  return (
    <>
      <TrashList
        trash={q.data}
        error={q.error}
        canEdit={canEdit}
        now={Date.now()}
        nameOf={nameOf}
        onRestore={(kind, id) => void restore(kind, id)}
        onPurge={(item, id, name) => setConfirm({ kind: 'purge', item, id, name })}
        onEmpty={() => setConfirm({ kind: 'empty' })}
      />
      {confirm && (
        <ConfirmDialog
          title={confirm.kind === 'empty' ? 'Empty the trash?' : 'Delete forever?'}
          message={
            <p>
              {confirm.kind === 'empty'
                ? 'Everything in the trash will be deleted for good, for everyone in this library. This can’t be undone.'
                : `“${confirm.name}” will be deleted for good, for everyone in this library. This can’t be undone.`}
            </p>
          }
          confirmLabel={confirm.kind === 'empty' ? 'Empty trash' : 'Delete forever'}
          danger
          onClose={() => setConfirm(undefined)}
          onConfirm={async () => {
            try {
              if (confirm.kind === 'empty') await api.emptyTrash(vaultId);
              else if (confirm.item === 'note') await api.purgeTrashedNote(vaultId, confirm.id);
              else await api.purgeTrashedFile(vaultId, confirm.id);
            } catch (e) {
              if (!(e instanceof ApiError && e.code === 'trash_not_found')) throw e;
            }
            setConfirm(undefined);
            await refresh();
          }}
        />
      )}
    </>
  );
}

import type { Job } from '@notes/core';
import { useEffect, useId, useState } from 'react';
import { api } from '../api';
import {
  checkImportFile,
  jobErrorText,
  pollJob,
  runImport,
  statsText,
  transferErrorText,
} from '../transfer';
import { Modal } from '../ui/Modal';

const isAbort = (e: unknown) => e instanceof DOMException && e.name === 'AbortError';

/** The zip's name: the vault's, or the folder's last segment for a folder download. */
export const exportZipName = (vaultName: string, folder?: string) =>
  `${folder ? folder.slice(folder.lastIndexOf('/') + 1) : vaultName}.zip`;

/**
 * Starts an export when opened, polls it, then offers the zip. Anyone in the vault can.
 * With `folder`: only that folder's notes and the attachments they embed.
 */
export function ExportDialog({
  vaultId,
  vaultName,
  folder,
  onClose,
}: {
  vaultId: string;
  vaultName: string;
  folder?: string;
  onClose: () => void;
}) {
  const [job, setJob] = useState<Job>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    const ctl = new AbortController();
    (async () => {
      const started = (await api.startExport(vaultId, folder)).job;
      setJob(started);
      const done = await pollJob(async () => (await api.job(vaultId, started.id)).job, {
        signal: ctl.signal,
        onUpdate: setJob,
      });
      if (done.status === 'failed') setError(jobErrorText(done));
    })().catch((e: unknown) => {
      if (!isAbort(e)) setError(transferErrorText(e, 'export'));
    });
    return () => ctl.abort();
  }, [vaultId, folder]);

  const ready = job?.status === 'done' && job.url;
  return (
    <Modal title={folder ? `Download “${folder}”` : `Export “${vaultName}”`} onClose={onClose}>
      <p className="modal-text">
        {folder
          ? 'A .zip with the notes in this folder and its subfolders as Markdown files, and the files they embed under attachments/. The download link works for a day.'
          : 'A .zip with every note as a Markdown file in its folder, and the attachments under attachments/. The download link works for a day.'}
      </p>
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : ready ? (
        <p className="transfer-status" role="status">
          Your export is ready.
        </p>
      ) : (
        <p className="transfer-status" role="status" aria-busy="true">
          {job?.status === 'running' ? 'Packing your notes…' : 'Starting the export…'}
        </p>
      )}
      <div className="modal-actions">
        <button type="button" className="btn" onClick={onClose}>
          {ready ? 'Close' : 'Cancel'}
        </button>
        {ready && job.url && (
          <a className="btn btn-primary" href={job.url} download={exportZipName(vaultName, folder)}>
            Download .zip
          </a>
        )}
      </div>
    </Modal>
  );
}

type ImportState =
  | { kind: 'pick'; error?: string }
  | { kind: 'uploading'; name: string; progress: number }
  | { kind: 'running'; name: string }
  | { kind: 'done'; job: Job }
  | { kind: 'failed'; message: string };

/** Editors: upload a .zip (Obsidian vault or a Notes export) and import it. */
export function ImportDialog({
  vaultId,
  vaultName,
  onImported,
  onClose,
}: {
  vaultId: string;
  vaultName: string;
  /** The vault changed: refetch the tree, files and tags. */
  onImported: () => void;
  onClose: () => void;
}) {
  const [state, setState] = useState<ImportState>({ kind: 'pick' });
  const inputId = useId();

  const start = async (file: File) => {
    const bad = checkImportFile(file);
    if (bad) {
      setState({ kind: 'pick', error: bad });
      return;
    }
    // Hiding the dialog doesn't stop the import: polling carries on and refreshes the vault.
    setState({ kind: 'uploading', name: file.name, progress: 0 });
    try {
      const job = await runImport(api, vaultId, file, {
        onProgress: (p) => setState((s) => (s.kind === 'uploading' ? { ...s, progress: p } : s)),
        onJob: () => setState({ kind: 'running', name: file.name }),
      });
      onImported();
      setState(
        job.status === 'done'
          ? { kind: 'done', job }
          : { kind: 'failed', message: jobErrorText(job) },
      );
    } catch (e) {
      setState({ kind: 'failed', message: transferErrorText(e, 'import') });
    }
  };

  const busy = state.kind === 'uploading' || state.kind === 'running';
  return (
    <Modal title={`Import into “${vaultName}”`} onClose={onClose}>
      <p className="modal-text">
        Import a .zip of Markdown files, such as an Obsidian vault. Notes keep their folders; a note
        whose path is taken is imported as “name (imported)”. Other files become attachments.
      </p>
      {state.kind === 'pick' && (
        <>
          <label className="field" htmlFor={inputId}>
            <span>Zip file</span>
            <input
              id={inputId}
              type="file"
              accept=".zip,application/zip"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void start(f);
              }}
            />
          </label>
          {state.error && (
            <p className="field-error" role="alert">
              {state.error}
            </p>
          )}
        </>
      )}
      {state.kind === 'uploading' && (
        <div className="transfer-status" role="status">
          <span>Uploading {state.name}…</span>
          <progress max={1} value={state.progress} aria-label="Upload progress" />
        </div>
      )}
      {state.kind === 'running' && (
        <p className="transfer-status" role="status" aria-busy="true">
          Importing {state.name}…
        </p>
      )}
      {state.kind === 'done' && state.job.stats && (
        <p className="transfer-status" role="status">
          {statsText(state.job.stats)}
        </p>
      )}
      {state.kind === 'done' && !state.job.stats && (
        <p className="transfer-status" role="status">
          The import finished.
        </p>
      )}
      {state.kind === 'failed' && (
        <p className="field-error" role="alert">
          {state.message}
        </p>
      )}
      <div className="modal-actions">
        <button type="button" className="btn" onClick={onClose}>
          {busy ? 'Hide' : 'Close'}
        </button>
        {state.kind === 'failed' && (
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setState({ kind: 'pick' })}
          >
            Try another file
          </button>
        )}
      </div>
    </Modal>
  );
}

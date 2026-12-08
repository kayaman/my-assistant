import type { Extension } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import type { FileMeta, FilesRes } from '@notes/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef } from 'react';
import { api } from '../api';
import { embeds, type FileContext, filesChanged } from '../editor/embeds';
import { fileUploads, type UploadContext, uploadInto } from './editorUpload';
import { uploadFile } from './upload';
import { UrlCache } from './urlCache';
import './files.css';

/**
 * Everything the workspace needs for M5 attachments in one hook: the vault's file list,
 * the editor extensions (embeds + paste/drop upload), "Attach file", open and delete.
 */
export function useAttachments({
  vaultId,
  canEdit,
  offline = false,
  notify,
}: {
  vaultId: string | undefined;
  canEdit: boolean;
  /** M10: uploads need the server. */
  offline?: boolean;
  notify: (message: string) => void;
}) {
  const qc = useQueryClient();
  const filesQ = useQuery({
    queryKey: ['files', vaultId],
    queryFn: () => api.listFiles(vaultId ?? ''),
    enabled: !!vaultId,
  });
  const files = filesQ.data?.files;

  // One URL cache per vault.
  const cache = useMemo(() => new UrlCache((id) => api.fileUrl(vaultId ?? '', id)), [vaultId]);

  const byName = useMemo(
    () => new Map((files ?? []).map((f) => [f.name.toLowerCase(), f])),
    [files],
  );

  async function open(file: FileMeta, download: boolean) {
    if (!vaultId) return;
    try {
      if (download) {
        const { url } = await api.fileUrl(vaultId, file.id, { download: true });
        const a = document.createElement('a');
        a.href = url;
        a.download = file.name; // honoured for blob: URLs; S3 sends Content-Disposition
        a.rel = 'noopener';
        document.body.append(a);
        a.click();
        a.remove();
        return;
      }
      // Open the tab now, inside the click, so popup blockers allow it; point it at the URL after.
      const tab = window.open('', '_blank');
      const url = await cache.get(file.id);
      if (tab) {
        tab.opener = null;
        tab.location.href = url;
      } else {
        window.open(url, '_blank', 'noopener');
      }
    } catch (e) {
      notify(`Couldn’t open “${file.name}”. ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  const views = useRef(new Set<EditorView>()).current;
  const offlineRef = useRef(offline);
  offlineRef.current = offline;

  /** Upload one file, then refresh the list so the new embed resolves. */
  async function upload(file: File, name: string, onProgress: (f: number) => void) {
    if (!vaultId) throw new Error('No vault is open.');
    if (offlineRef.current) throw new Error('Uploads aren’t available offline.');
    const stored = await uploadFile(api, vaultId, file, { name, onProgress });
    qc.setQueryData<FilesRes>(['files', vaultId], (r) =>
      r ? { files: [...r.files.filter((f) => f.id !== stored.id), stored] } : r,
    );
    void qc.invalidateQueries({ queryKey: ['files', vaultId] });
    return stored;
  }

  // Editor extensions read the latest state through refs, so they are created once.
  const fileCtxValue = {
    resolve: (name: string) => byName.get(name.toLowerCase()),
    url: (id: string) => cache.get(id),
    invalidate: (id: string) => cache.invalidate(id),
    open: (f: FileMeta, d: boolean) => void open(f, d),
  };
  const fileCtx = useRef<FileContext>(fileCtxValue);
  fileCtx.current = fileCtxValue;
  const uploadCtx = useRef<UploadContext>({ upload, notify, views });
  uploadCtx.current = { upload, notify, views };

  const extensions = useMemo<Extension[]>(() => [embeds(fileCtx), fileUploads(uploadCtx)], []);

  // A new file list (upload, delete, refetch) re-resolves every open editor's embeds.
  // biome-ignore lint/correctness/useExhaustiveDependencies: byName is the change signal
  useEffect(() => {
    for (const v of views) v.dispatch({ effects: filesChanged.of(null) });
  }, [byName, views]);

  /** "Attach file…": pick files and insert them at the cursor of the open note. */
  function attach() {
    const view = [...views].at(-1);
    if (!view || !canEdit || offline) return;
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.addEventListener('change', () => {
      const picked = [...(input.files ?? [])];
      if (picked.length) uploadInto(view, picked, view.state.selection.main.head, uploadCtx);
    });
    input.click();
  }

  async function remove(file: FileMeta) {
    if (!vaultId) return;
    await api.deleteFile(vaultId, file.id);
    cache.invalidate(file.id);
    qc.setQueryData<FilesRes>(['files', vaultId], (r) =>
      r ? { files: r.files.filter((f) => f.id !== file.id) } : r,
    );
    void qc.invalidateQueries({ queryKey: ['files', vaultId] });
  }

  return { files, filesError: filesQ.error, extensions, attach, open, remove };
}

export type Attachments = ReturnType<typeof useAttachments>;

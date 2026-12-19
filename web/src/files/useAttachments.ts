import type { Extension } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import {
  FILES_FOLDER,
  type FileMeta,
  type FilesRes,
  pathKey,
  resolveEmbed,
  type TreeFile,
  uploadFolder,
} from '@notes/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { embeds, type FileContext, filesChanged } from '../editor/embeds';
import { t } from '../i18n';
import { checkPinSpace, filesUnder, pinState, togglePin } from '../offline/attachments';
import type { SyncEngine } from '../offline/sync';
import type { FolderPin } from '../workspace/Sidebar';
import { fileUploads, type UploadContext, uploadInto } from './editorUpload';
import { folderLabel, inlineType, mergeFiles } from './fileList';
import { formatBytes, inFolder, uploadFile } from './upload';
import { UrlCache } from './urlCache';
import './files.css';

const NONE: ReadonlySet<string> = new Set();
/** How long an object URL handed to a new tab or a download stays valid. */
const HANDOFF_MS = 60_000;

const treeFileOf = ({ id, name, folder, size, contentType }: FileMeta): TreeFile => ({
  id,
  name,
  folder: folder ?? '',
  size,
  contentType,
});

/**
 * Everything the workspace needs for attachments in one hook: the vault's file list (M11b:
 * the tree's files, kept offline, plus unfinished uploads), the editor extensions (embeds +
 * paste/drop upload into the open note's folder, or Files/ for a note at the top level),
 * "Attach file", the folder menu's "Upload here…", open, move and delete, and which files
 * this device keeps offline ("Keep attachments offline" per folder).
 */
export function useAttachments({
  vaultId,
  canEdit,
  offline = false,
  notify,
  engine = null,
  treeFiles,
  noteFolder = '',
}: {
  vaultId: string | undefined;
  canEdit: boolean;
  /** M10: uploads need the server. */
  offline?: boolean;
  notify: (message: string) => void;
  /** M11b: the sync engine keeps the offline copies. */
  engine?: SyncEngine | null;
  /** M11b: the tree's files (undefined: a pre-M11b tree; the list is used). */
  treeFiles?: TreeFile[];
  /** M11b: the open note's folder: embeds resolve from it, uploads land in it ('' = Files/). */
  noteFolder?: string;
}) {
  const qc = useQueryClient();
  const filesQ = useQuery({
    queryKey: ['files', vaultId],
    queryFn: () => api.listFiles(vaultId ?? ''),
    enabled: !!vaultId && !offline,
  });
  const files = useMemo(
    () => mergeFiles(treeFiles, filesQ.data?.files),
    [treeFiles, filesQ.data?.files],
  );

  // M11b: what this device keeps, per vault (refreshed when the engine says it changed).
  const [local, setLocal] = useState<{ vaultId?: string; held: Set<string>; pinned: string[] }>({
    held: new Set(),
    pinned: [],
  });
  useEffect(() => {
    if (!engine || !vaultId) return;
    let live = true;
    const refresh = () =>
      void Promise.all([engine.heldFiles(vaultId), engine.pinnedFolders(vaultId)]).then(
        ([held, pinned]) => {
          if (live) setLocal({ vaultId, held, pinned });
        },
      );
    refresh();
    const off = engine.onFiles((v) => {
      if (v === vaultId) refresh();
    });
    return () => {
      live = false;
      off();
    };
  }, [engine, vaultId]);
  const held = local.vaultId === vaultId ? local.held : NONE;
  const pinned = local.vaultId === vaultId ? local.pinned : [];

  // One URL cache per vault.
  const cache = useMemo(() => new UrlCache((id) => api.fileUrl(vaultId ?? '', id)), [vaultId]);

  /** An object URL for the copy kept here (safe type), revoked after a while; or undefined. */
  async function localUrl(file: FileMeta, download: boolean): Promise<string | undefined> {
    if (!engine || !vaultId || !held.has(file.id)) return undefined;
    const blob = await engine.localFile(vaultId, file.id).catch(() => undefined);
    if (!blob) return undefined;
    const type = download ? 'application/octet-stream' : inlineType(file.contentType);
    const url = URL.createObjectURL(new Blob([blob], { type }));
    setTimeout(() => URL.revokeObjectURL(url), HANDOFF_MS);
    return url;
  }

  async function open(file: FileMeta, download: boolean) {
    if (!vaultId) return;
    const unavailable = offlineRef.current && !held.has(file.id);
    if (unavailable) {
      notify(t('note.file.offlineNotice', { name: file.name }));
      return;
    }
    try {
      if (download) {
        const url =
          (await localUrl(file, true)) ??
          (await api.fileUrl(vaultId, file.id, { download: true })).url;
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
      const url = (await localUrl(file, false)) ?? (await cache.get(file.id));
      if (tab) {
        tab.opener = null;
        tab.location.href = url;
      } else {
        window.open(url, '_blank', 'noopener');
      }
    } catch (e) {
      notify(
        t('note.file.openFailed', {
          name: file.name,
          error: e instanceof Error ? e.message : String(e),
        }),
      );
    }
  }

  /** The file's bytes, as a File to hand to the share sheet: the copy kept here, else S3. */
  async function asFile(file: FileMeta): Promise<File> {
    if (!vaultId) throw new Error(t('note.file.noLibrary'));
    const kept =
      engine && held.has(file.id)
        ? await engine.localFile(vaultId, file.id).catch(() => undefined)
        : undefined;
    const blob = kept ?? (await (await fetch(await cache.get(file.id))).blob());
    return new File([blob], file.name, { type: file.contentType });
  }

  const views = useRef(new Set<EditorView>()).current;
  const offlineRef = useRef(offline);
  offlineRef.current = offline;
  const folderRef = useRef(noteFolder);
  folderRef.current = noteFolder;

  /** Keep the list cache and the stored tree in step with a change made here. */
  function changed(fn: (files: TreeFile[]) => TreeFile[], listFn: (f: FileMeta[]) => FileMeta[]) {
    if (!vaultId) return;
    qc.setQueryData<FilesRes>(['files', vaultId], (r) => (r ? { files: listFn(r.files) } : r));
    void qc.invalidateQueries({ queryKey: ['files', vaultId] });
    void engine?.applyFiles(vaultId, fn);
  }

  /**
   * Upload one file into `folder` (default: the open note's folder, or Files/ when that is
   * the top level or nothing is open), then refresh so a new embed resolves.
   */
  async function upload(
    file: File,
    name: string,
    onProgress: (f: number) => void,
    folder = uploadFolder(folderRef.current),
  ) {
    if (!vaultId) throw new Error(t('note.file.noLibrary'));
    if (offlineRef.current) throw new Error(t('note.file.uploadOffline'));
    const stored = await uploadFile(api, vaultId, file, { name, onProgress, folder });
    changed(
      (fs) => [...fs.filter((f) => f.id !== stored.id), treeFileOf(stored)],
      (fs) => [...fs.filter((f) => f.id !== stored.id), stored],
    );
    // A folder the upload created (Files/) joins the tree.
    void qc.invalidateQueries({ queryKey: ['tree', vaultId] });
    return stored;
  }

  // Editor extensions read the latest state through refs, so they are created once.
  const fileCtxValue: FileContext = {
    resolve: (name: string) => resolveEmbed(name, folderRef.current, files ?? []),
    url: (id: string) => cache.get(id),
    invalidate: (id: string) => cache.invalidate(id),
    open: (f: FileMeta, d: boolean) => void open(f, d),
    held: (id) => held.has(id),
    local: async (id) => (engine && vaultId ? engine.localFile(vaultId, id) : undefined),
    offline: () => offlineRef.current,
  };
  const fileCtx = useRef<FileContext>(fileCtxValue);
  fileCtx.current = fileCtxValue;
  const uploadCtx = useRef<UploadContext>({ upload, notify, views });
  uploadCtx.current = { upload, notify, views };

  const extensions = useMemo<Extension[]>(() => [embeds(fileCtx), fileUploads(uploadCtx)], []);

  // A new file list, note folder, offline copy or connection state re-resolves the embeds.
  // biome-ignore lint/correctness/useExhaustiveDependencies: these are the change signals
  useEffect(() => {
    for (const v of views) v.dispatch({ effects: filesChanged.of(null) });
  }, [files, held, offline, noteFolder, views]);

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

  /** The folder menu's "Upload here…": pick files and upload them into `folder`. */
  function uploadTo(folder: string) {
    if (!vaultId || !canEdit || offline) return;
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.addEventListener('change', () => {
      const picked = [...(input.files ?? [])];
      if (picked.length) void uploadAll(picked, folder);
    });
    input.click();
  }

  /** Uploads `picked` into `folder`, one by one, and tells how it went (also files dropped on a folder row). */
  async function uploadAll(picked: File[], folder: string) {
    if (!vaultId || !canEdit || offline) return;
    const where = folderLabel(folder);
    let done = 0;
    for (const file of picked) {
      try {
        await upload(file, file.name, () => {}, folder);
        done++;
      } catch (e) {
        notify(
          t('note.file.notUploaded', {
            name: file.name || t('note.file.fallbackName'),
            error: e instanceof Error ? e.message : String(e),
          }),
        );
      }
    }
    if (done === 1 && picked.length === 1)
      notify(t('note.file.uploadedOne', { name: picked[0]?.name ?? '', where }));
    else if (done > 0) notify(t('note.file.uploadedSome', { done, total: picked.length, where }));
  }

  async function remove(file: FileMeta) {
    if (!vaultId) return;
    await api.deleteFile(vaultId, file.id);
    cache.invalidate(file.id);
    changed(
      (fs) => fs.filter((f) => f.id !== file.id),
      (fs) => fs.filter((f) => f.id !== file.id),
    );
  }

  /** A file came back from the trash (Undo, or the trash view). */
  function restored(meta: FileMeta) {
    changed(
      (fs) => [...fs.filter((f) => f.id !== meta.id), treeFileOf(meta)],
      (fs) => [...fs.filter((f) => f.id !== meta.id), meta],
    );
  }

  /**
   * M11b: move to another folder, never the top level; Files/ (the picker's choice when the
   * vault has no folder) is created if missing. Throws PathTakenError / NotFoundError.
   */
  async function move(file: FileMeta, folder: string): Promise<FileMeta> {
    if (!vaultId) throw new Error(t('note.file.noLibrary'));
    const write = () => api.moveFile(vaultId, file.id, folder);
    const meta =
      pathKey(folder) === pathKey(FILES_FOLDER)
        ? await inFolder(api, vaultId, folder, write)
        : await write();
    changed(
      (fs) => fs.map((f) => (f.id === meta.id ? treeFileOf(meta) : f)),
      (fs) => fs.map((f) => (f.id === meta.id ? meta : f)),
    );
    return meta;
  }

  /** M11b: turn "Keep attachments offline" on or off for a folder ('' = the vault). */
  async function toggleOffline(folder: string) {
    if (!engine || !vaultId) return;
    const next = togglePin(pinned, folder);
    const adding = next.length > pinned.length;
    const where = folder ? `“${folder}”` : t('note.file.thisLibrary');
    if (adding) {
      const storage = typeof navigator === 'undefined' ? undefined : navigator.storage;
      const estimate = await storage?.estimate?.().catch(() => undefined);
      const room = checkPinSpace(treeFiles ?? [], held, folder, estimate);
      if (!room.ok) {
        notify(room.message);
        return;
      }
      // Ask once that the browser not evict what we keep (it may say no; we still keep it).
      if (storage?.persist && !(await storage.persisted?.().catch(() => false))) {
        void storage.persist().catch(() => false);
      }
      await engine.setPinned(vaultId, next);
      notify(
        room.needed > 0
          ? t('note.file.keepingSize', { where, size: formatBytes(room.needed) })
          : t('note.file.keeping', { where }),
      );
    } else {
      await engine.setPinned(vaultId, next);
      notify(t('note.file.notKept', { where }));
    }
  }

  /** The folder menu's "Keep attachments offline" toggle; undefined without a file list. */
  const pinFor =
    engine && treeFiles
      ? (folder: string): FolderPin => ({
          state: pinState(pinned, folder),
          size: filesUnder(treeFiles, folder).reduce((n, f) => n + f.size, 0),
          onToggle: () =>
            void toggleOffline(folder).catch((e) =>
              notify(
                t('note.file.pinFailed', {
                  where: folderLabel(folder),
                  error: e instanceof Error ? e.message : String(e),
                }),
              ),
            ),
        })
      : undefined;

  return {
    files,
    filesError: offline ? null : filesQ.error,
    extensions,
    attach,
    uploadTo,
    uploadFiles: uploadAll,
    open,
    asFile,
    remove,
    move,
    restored,
    held,
    pinFor,
  };
}

export type Attachments = ReturnType<typeof useAttachments>;

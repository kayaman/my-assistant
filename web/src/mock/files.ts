/**
 * Dev-only in-memory M5 attachments for the mock API. The presigned POST is simulated: the
 * create call returns a `mock-upload:` URL that `mockUploadTransport` accepts, and /url hands
 * out blob: URLs for what was "uploaded".
 */
import {
  FILES_FOLDER,
  type FileMeta,
  isUnderFolder,
  MAX_FILE_BYTES,
  MAX_IMPORT_BYTES,
  normalizePath,
  type Role,
  remapPath,
  resolveEmbed,
  type TrashedFile,
  type TreeFile,
} from '@notes/core';
import type { UploadTransport } from '../files/upload';

type Stored = { meta: FileMeta; blob?: Blob; blobUrl?: string };
type Trashed = Stored & { deletedAt: string; deletedBy: string; expiresAt: string };
const store = new Map<string, Map<string, Stored>>();
const trash = new Map<string, Map<string, Trashed>>();
const uploads = new Map<string, Blob>();
const UPLOAD_PREFIX = 'mock-upload:';
let counter = 0;

const filesOf = (vaultId: string) => {
  let m = store.get(vaultId);
  if (!m) {
    m = new Map();
    store.set(vaultId, m);
  }
  return m;
};

const trashOf = (vaultId: string) => {
  let m = trash.get(vaultId);
  if (!m) {
    m = new Map();
    trash.set(vaultId, m);
  }
  return m;
};
const TRASH_DAYS_MS = 30 * 86_400_000;

/** M11b: the vault's folders as the mock server holds them (case-insensitive lookup). */
export type FolderLookup = (path: string) => string | undefined;

const folderOf = (m: FileMeta) => m.folder ?? '';
/** The per-folder name lock, like the server's (lowercased folder/name). */
const lockKey = (folder: string, name: string) =>
  (folder ? `${folder}/${name}` : name).toLowerCase();
const taken = (vaultId: string, folder: string, name: string, except?: string) =>
  [...filesOf(vaultId).values()].some(
    (f) => f.meta.id !== except && lockKey(folderOf(f.meta), f.meta.name) === lockKey(folder, name),
  );

/**
 * The folder a request names, spelled as the vault has it; '' for the root (missing too),
 * undefined when it doesn't exist (or isn't a valid path). Writes refuse '' with 400
 * folder_required: no file sits at the top level.
 */
function resolveFolder(raw: unknown, folders: FolderLookup): string | undefined {
  if (raw === undefined || raw === null) return '';
  if (typeof raw !== 'string') return undefined;
  if (raw.trim().replace(/^\/+|\/+$/g, '') === '') return '';
  let p: string;
  try {
    p = normalizePath(raw);
  } catch {
    return undefined;
  }
  return folders(p);
}

/** A ready file from the mock's seed. */
export function seedFile(
  vaultId: string,
  folder: string,
  name: string,
  contentType: string,
  bytes: Uint8Array<ArrayBuffer>,
): void {
  const meta: FileMeta = {
    id: `f${(++counter).toString(36)}seed`,
    name,
    folder,
    size: bytes.byteLength,
    contentType,
    status: 'ready',
    createdAt: new Date().toISOString(),
    createdBy: 'u-dev',
  };
  filesOf(vaultId).set(meta.id, { meta, blob: new Blob([bytes], { type: contentType }) });
}

/** M11b: the vault's ready files as the tree lists them. */
export function treeFiles(vaultId: string): TreeFile[] {
  return [...filesOf(vaultId).values()]
    .filter((f) => f.meta.status === 'ready')
    .map(({ meta: m }) => ({
      id: m.id,
      name: m.name,
      folder: folderOf(m),
      size: m.size,
      contentType: m.contentType,
    }))
    .sort((a, b) => lockKey(a.folder, a.name).localeCompare(lockKey(b.folder, b.name)));
}

/** M11b: whether any file (pending ones too) lives in `folder` or below it. */
export function hasFilesIn(vaultId: string, folder: string): boolean {
  const k = folder.toLowerCase();
  return [...filesOf(vaultId).values()].some((f) => {
    const g = folderOf(f.meta).toLowerCase();
    return g === k || g.startsWith(`${k}/`);
  });
}

/**
 * M12: a folder move takes the files under `from` along to `to`. One whose name is taken
 * there stays put (skipped); `left` lists the folders still holding files.
 */
export function moveFilesUnder(
  vaultId: string,
  from: string,
  to: string,
): { moved: number; skipped: number; left: string[] } {
  let moved = 0;
  let skipped = 0;
  const left = new Set<string>();
  for (const f of filesOf(vaultId).values()) {
    const folder = folderOf(f.meta);
    if (!isUnderFolder(folder, from)) continue;
    const next = remapPath(folder, from, to);
    if (
      lockKey(next, f.meta.name) !== lockKey(folder, f.meta.name) &&
      taken(vaultId, next, f.meta.name, f.meta.id)
    ) {
      skipped++;
      left.add(folder);
      continue;
    }
    f.meta = { ...f.meta, folder: next };
    moved++;
  }
  return { moved, skipped, left: [...left] };
}

/** 'pic.png', 1 -> 'pic (restored).png'; 2 -> 'pic (restored) 2.png' (api.ts M9). */
export function restoredName(name: string, n: number): string {
  if (n === 0) return name;
  const dot = name.lastIndexOf('.');
  const [base, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  return `${base} (restored)${n > 1 ? ` ${n}` : ''}${ext}`;
}

/** M9 trash for attachments, called from the mock's /trash routes. */
export const fileTrash = {
  list: (vaultId: string): TrashedFile[] =>
    [...trashOf(vaultId).values()].map((t) => ({
      ...t.meta,
      deletedAt: t.deletedAt,
      deletedBy: t.deletedBy,
      expiresAt: t.expiresAt,
    })),
  /**
   * Back into its folder, or FILES_FOLDER (made by `mkdir`, which returns it as stored) when
   * that folder is gone or the file was trashed from the top level.
   */
  restore(
    vaultId: string,
    id: string,
    folders: FolderLookup,
    mkdir: (path: string) => string,
  ): FileMeta | undefined {
    const t = trashOf(vaultId).get(id);
    if (!t) return undefined;
    const files = filesOf(vaultId);
    const folder =
      (folderOf(t.meta) ? folders(folderOf(t.meta)) : undefined) ?? mkdir(FILES_FOLDER);
    let n = 0;
    while (taken(vaultId, folder, restoredName(t.meta.name, n))) n++;
    trashOf(vaultId).delete(id);
    const meta = { ...t.meta, folder, name: restoredName(t.meta.name, n) };
    files.set(id, { meta, blob: t.blob, blobUrl: t.blobUrl });
    return meta;
  },
  purge(vaultId: string, id: string): boolean {
    const t = trashOf(vaultId).get(id);
    if (t?.blobUrl) URL.revokeObjectURL(t.blobUrl);
    return trashOf(vaultId).delete(id);
  },
  empty(vaultId: string): void {
    for (const id of [...trashOf(vaultId).keys()]) fileTrash.purge(vaultId, id);
  },
};

/** The ready attachment `![[name]]` in a note of `noteFolder` points at, for the public route. */
export function mockFileUrlByName(
  vaultId: string,
  name: string,
  noteFolder = '',
): string | undefined {
  const ready = [...filesOf(vaultId).values()].filter((x) => x.meta.status === 'ready');
  const hit = resolveEmbed(
    name,
    noteFolder,
    ready.map((x) => x.meta),
  );
  const f = ready.find((x) => x.meta.id === hit?.id);
  if (!f?.blob || f.meta.status !== 'ready') return undefined;
  const type = ACTIVE.has(f.meta.contentType) ? 'application/octet-stream' : f.meta.contentType;
  f.blobUrl ??= URL.createObjectURL(new Blob([f.blob], { type }));
  return f.blobUrl;
}

/** The zip a mock import uploaded to `key` (see mockUploadTransport), if any. */
export function takeUpload(key: string): Blob | undefined {
  const b = uploads.get(key);
  uploads.delete(key);
  return b;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
const err = (status: number, error: string) => json(status, { error });

/** Never hand out a same-origin blob: URL that a browser would run as a document. */
const ACTIVE = new Set(['text/html', 'image/svg+xml', 'application/xhtml+xml', 'text/xml']);

/** `seg` is the path after /api/vaults/{id}/files, e.g. [], ['f1', 'url']. */
export async function handleFiles(
  vaultId: string,
  need: (r: Role) => boolean,
  seg: string[],
  method: string,
  body: Record<string, unknown>,
  url: URL,
  folders: FolderLookup,
): Promise<Response> {
  const files = filesOf(vaultId);
  const [id, sub] = seg;

  if (!id) {
    if (method === 'GET') {
      const list = [...files.values()]
        .map((f) => f.meta)
        .sort((a, b) => a.name.localeCompare(b.name));
      return json(200, { files: list });
    }
    if (method !== 'POST') return err(404, 'not_found');
    if (!need('editor')) return err(403, 'forbidden');
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    // biome-ignore lint/suspicious/noControlCharactersInRegex: same rule as the backend
    if (!name || name.length > 200 || /[/\\\x00-\x1f\x7f]/.test(name)) {
      return err(400, 'invalid_name');
    }
    const size = body.size;
    if (typeof size !== 'number' || !Number.isInteger(size) || size < 1) {
      return err(400, 'invalid_body');
    }
    if (size > MAX_FILE_BYTES) return err(413, 'too_large');
    const folder = resolveFolder(body.folder, folders);
    if (folder === '') return err(400, 'folder_required');
    if (folder === undefined) return err(404, 'folder_not_found');
    if (taken(vaultId, folder, name)) return err(409, 'path_taken');
    const meta: FileMeta = {
      id: `f${(++counter).toString(36)}${Date.now().toString(36).slice(-3)}`,
      name,
      folder,
      size,
      contentType: String(body.contentType ?? 'application/octet-stream'),
      status: 'pending',
      createdAt: new Date().toISOString(),
      createdBy: 'u-dev',
    };
    files.set(meta.id, { meta });
    const key = `vaults/${vaultId}/files/${meta.id}`;
    return json(201, {
      file: meta,
      upload: {
        url: `${UPLOAD_PREFIX}${key}`,
        fields: {
          key,
          'Content-Type': meta.contentType,
          Policy: 'mock',
          'X-Amz-Signature': 'mock',
        },
      },
    });
  }

  if (!sub && method === 'PATCH' && !need('editor')) return err(403, 'forbidden');
  const f = files.get(id);
  if (!f) return err(404, 'not_found');
  if (!sub && method === 'PATCH') {
    // M11b: move to another folder.
    const folder = resolveFolder(body.folder ?? '', folders);
    if (folder === '') return err(400, 'folder_required');
    if (folder === undefined) return err(404, 'folder_not_found');
    if (taken(vaultId, folder, f.meta.name, id)) return err(409, 'path_taken');
    f.meta = { ...f.meta, folder };
    return json(200, f.meta);
  }
  const key = `vaults/${vaultId}/files/${id}`;

  if (!sub && method === 'DELETE') {
    // M9: moves to the trash; the "S3 object" (blob) is kept for a restore.
    if (!need('editor')) return err(403, 'forbidden');
    files.delete(id);
    const at = Date.now();
    trashOf(vaultId).set(id, {
      ...f,
      deletedAt: new Date(at).toISOString(),
      deletedBy: 'u-dev',
      expiresAt: new Date(at + TRASH_DAYS_MS).toISOString(),
    });
    return new Response(null, { status: 204 });
  }
  if (sub === 'complete' && method === 'POST') {
    if (!need('editor')) return err(403, 'forbidden');
    const blob = uploads.get(key);
    if (!blob) return err(409, 'upload_missing');
    if (blob.size > MAX_FILE_BYTES) {
      uploads.delete(key);
      return err(413, 'too_large');
    }
    f.blob = blob;
    f.meta = { ...f.meta, status: 'ready', size: blob.size };
    return json(200, f.meta);
  }
  if (sub === 'url' && method === 'GET') {
    if (f.meta.status !== 'ready' || !f.blob) return err(409, 'upload_missing');
    const type = ACTIVE.has(f.meta.contentType) ? 'application/octet-stream' : f.meta.contentType;
    f.blobUrl ??= URL.createObjectURL(new Blob([f.blob], { type }));
    // ?download=1 only changes Content-Disposition on S3; a blob: URL has none.
    void url;
    return json(200, { url: f.blobUrl, expiresAt: new Date(Date.now() + 300_000).toISOString() });
  }
  return err(404, 'not_found');
}

/** Simulates S3 accepting the presigned POST, with progress spread over ~0.8 s. */
export const mockUploadTransport: UploadTransport = async (url, fields, file, onProgress) => {
  if (!url.startsWith(UPLOAD_PREFIX) || url.slice(UPLOAD_PREFIX.length) !== fields.key) {
    throw new Error('The upload was refused (403).');
  }
  const limit = fields.key.startsWith('imports/') ? MAX_IMPORT_BYTES : MAX_FILE_BYTES;
  if (file.size > limit) throw new Error('The upload was refused (400).');
  for (let i = 1; i <= 8; i++) {
    await new Promise((r) => setTimeout(r, 100));
    onProgress(i / 8);
  }
  uploads.set(fields.key, file);
};

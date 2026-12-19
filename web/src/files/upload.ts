/**
 * Attachment upload: POST /files (presigned S3 POST) -> multipart POST straight to S3 ->
 * POST /complete. Name collisions retry as "name (1).ext", "name (2).ext", ...
 * Every file lives in a folder (no file at the top level); a missing one is created first.
 */
import { type FileMeta, MAX_FILE_BYTES } from '@notes/core';
import { type Api, ApiError, PathTakenError } from '../api';
import { getLocale, t } from '../i18n';

export const MAX_FILE_NAME = 200;
const MAX_SUFFIX = 50;

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  const num = v < 10 ? v.toFixed(1) : String(Math.round(v));
  // Portuguese writes the decimal with a comma (1,5 MB).
  return `${getLocale() === 'pt-BR' ? num.replace('.', ',') : num} ${units[i]}`;
}

/** Error text when the file can't be uploaded because of its size; undefined when it can. */
export function checkFileSize(file: { size: number }): string | undefined {
  if (file.size < 1) return t('note.upload.empty');
  if (file.size > MAX_FILE_BYTES) {
    return t('note.upload.tooBig', {
      size: formatBytes(file.size),
      max: formatBytes(MAX_FILE_BYTES),
    });
  }
  return undefined;
}

/** Index of the extension's dot, or -1 (none, or a dotfile like '.env'). */
const extDot = (name: string) => {
  const i = name.lastIndexOf('.');
  return i > 0 ? i : -1;
};

/** 'photo.png', 2 -> 'photo (2).png'. n = 0 is the name itself. */
export function withSuffix(name: string, n: number): string {
  if (n === 0) return name;
  const dot = extDot(name);
  return dot < 0 ? `${name} (${n})` : `${name.slice(0, dot)} (${n})${name.slice(dot)}`;
}

/**
 * A name the server accepts and a ![[wikilink]] can hold: no path separators, control
 * characters or the link syntax characters [ ] | # ^; at most 200 chars, extension kept.
 */
export function cleanFileName(raw: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: replacing control characters is the point
  let name = raw.replace(/[/\\|#^[\]\x00-\x1f\x7f-\x9f]/g, '-').trim();
  if (!name) name = 'file';
  if (name.length > MAX_FILE_NAME) {
    const dot = extDot(name);
    const ext = dot < 0 || name.length - dot > 20 ? '' : name.slice(dot);
    name = name.slice(0, MAX_FILE_NAME - ext.length) + ext;
  }
  return name;
}

/** Name for a pasted file: browsers call every pasted screenshot 'image.png'. */
export function pastedName(file: File, at = new Date()): string {
  if (file.name && file.name !== 'image.png') return file.name;
  const p = (n: number) => String(n).padStart(2, '0');
  const stamp = `${at.getFullYear()}${p(at.getMonth() + 1)}${p(at.getDate())}${p(at.getHours())}${p(at.getMinutes())}${p(at.getSeconds())}`;
  const ext = file.type.startsWith('image/') ? file.type.slice(6).replace('jpeg', 'jpg') : 'bin';
  return `Pasted image ${stamp}.${ext.replace(/[^a-z0-9]/g, '') || 'bin'}`;
}

/** The file name inside ![[...]]: anything after '|' (size or alias) is not part of it. */
export function embedTarget(raw: string): string {
  return (raw.split('|')[0] ?? '').trim();
}

const MIME = /^[a-z0-9!#$&^_.+'-]+\/[a-z0-9!#$&^_.+'-]+$/;
export const contentTypeOf = (file: { type: string }) => {
  const t = file.type.toLowerCase();
  return MIME.test(t) ? t : 'application/octet-stream';
};

/** S3 POST form: every policy field first, the file last (S3 ignores fields after it). */
export function buildUploadForm(fields: Record<string, string>, file: Blob): FormData {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  form.append('file', file);
  return form;
}

/** Sends the form to the presigned URL, reporting progress as a 0..1 fraction. */
export type UploadTransport = (
  url: string,
  fields: Record<string, string>,
  file: File,
  onProgress: (fraction: number) => void,
) => Promise<void>;

/** XHR, because fetch can't report upload progress. No Authorization header: S3 uses the policy. */
export const xhrTransport: UploadTransport = (url, fields, file, onProgress) =>
  new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded / e.total);
    };
    xhr.onload = () =>
      xhr.status >= 200 && xhr.status < 300
        ? resolve()
        : reject(new Error(t('note.upload.refused', { status: xhr.status })));
    xhr.onerror = () => reject(new Error(t('note.upload.failed')));
    xhr.send(buildUploadForm(fields, file));
  });

let defaultTransport: UploadTransport = xhrTransport;
/** The dev mock swaps in an in-memory transport. */
export function setUploadTransport(t: UploadTransport): void {
  defaultTransport = t;
}
export const getUploadTransport = (): UploadTransport => defaultTransport;

/**
 * Runs `write`, which puts a file into `folder`; when the server answers that the folder
 * doesn't exist (404 folder_not_found), creates it and runs `write` once more. So the first
 * upload into Files/ (uploadFolder() in core) creates that folder.
 */
export async function inFolder<T>(
  api: Pick<Api, 'createFolder'>,
  vaultId: string,
  folder: string,
  write: () => Promise<T>,
): Promise<T> {
  try {
    return await write();
  } catch (e) {
    if (!(e instanceof ApiError && e.code === 'folder_not_found')) throw e;
  }
  await api.createFolder(vaultId, { path: folder });
  return write();
}

export async function uploadFile(
  api: Api,
  vaultId: string,
  file: File,
  opts: {
    name?: string;
    /** The folder to upload into (created if missing); never '' (no file at the top level). */
    folder: string;
    transport?: UploadTransport;
    onProgress?: (f: number) => void;
  },
): Promise<FileMeta> {
  const tooBig = checkFileSize(file);
  if (tooBig) throw new Error(tooBig);
  const base = cleanFileName(opts.name ?? file.name);
  const contentType = contentTypeOf(file);
  const progress = opts.onProgress ?? (() => {});
  progress(0);
  for (let n = 0; ; n++) {
    let created: Awaited<ReturnType<Api['createFile']>>;
    try {
      created = await inFolder(api, vaultId, opts.folder, () =>
        api.createFile(vaultId, {
          name: withSuffix(base, n),
          size: file.size,
          contentType,
          folder: opts.folder,
        }),
      );
    } catch (e) {
      if (e instanceof PathTakenError && n < MAX_SUFFIX) continue;
      throw e;
    }
    const { url, fields } = created.upload;
    await (opts.transport ?? defaultTransport)(url, fields, file, (f) => progress(f * 0.98));
    const done = await api.completeFile(vaultId, created.file.id);
    progress(1);
    return done;
  }
}

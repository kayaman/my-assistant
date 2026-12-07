/**
 * Dev-only in-memory M5 attachments for the mock API. The presigned POST is simulated: the
 * create call returns a `mock-upload:` URL that `mockUploadTransport` accepts, and /url hands
 * out blob: URLs for what was "uploaded".
 */
import { type FileMeta, MAX_FILE_BYTES, type Role } from '@notes/core';
import type { UploadTransport } from '../files/upload';

type Stored = { meta: FileMeta; blob?: Blob; blobUrl?: string };
const store = new Map<string, Map<string, Stored>>();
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
    const lower = name.toLowerCase();
    if ([...files.values()].some((f) => f.meta.name.toLowerCase() === lower)) {
      return err(409, 'path_taken');
    }
    const meta: FileMeta = {
      id: `f${(++counter).toString(36)}${Date.now().toString(36).slice(-3)}`,
      name,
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

  const f = files.get(id);
  if (!f) return err(404, 'not_found');
  const key = `vaults/${vaultId}/files/${id}`;

  if (!sub && method === 'DELETE') {
    if (!need('editor')) return err(403, 'forbidden');
    if (f.blobUrl) URL.revokeObjectURL(f.blobUrl);
    files.delete(id);
    uploads.delete(key);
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
  if (file.size > MAX_FILE_BYTES) throw new Error('The upload was refused (400).');
  for (let i = 1; i <= 8; i++) {
    await new Promise((r) => setTimeout(r, 100));
    onProgress(i / 8);
  }
  uploads.set(fields.key, file);
};

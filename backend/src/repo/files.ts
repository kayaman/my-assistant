/**
 * M5 attachments (packages/core/src/api.ts). The browser uploads straight to S3 with a
 * presigned POST whose policy pins the key, the content type and the size; downloads are
 * short-lived presigned GETs whose response headers this module controls.
 */
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectVersionsCommand,
} from '@aws-sdk/client-s3';
import { GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { createPresignedPost } from '@aws-sdk/s3-presigned-post';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { type CreateFileRes, type FileMeta, type FileUrlRes, MAX_FILE_BYTES } from '@notes/core';
import { queryAll } from '../db/batch';
import { ddb, TABLE } from '../db/client';
import { vaultLive } from '../db/guards';
import { fileObjectKey, keys } from '../db/keys';
import { BUCKET, s3 } from '../db/s3';
import type { TxItem } from '../db/tx';
import { canceledAt, isTxConflict, transact } from '../db/tx';
import { HttpError } from '../http';
import { byFolderThenName, validFolderPath } from './folders';

export const MAX_FILE_NAME = 200;
/** Presigned POST lifetime (s). */
export const UPLOAD_TTL = 600;
/** Presigned GET lifetime (s); the contract says 5 min. */
export const URL_TTL = 300;

/**
 * `folder` is missing on items written before M11b (= root). `nameKey` is the lowercased
 * vault path ('trip/photo.jpg'; just the name at the root), the suffix of the FILENAME# lock.
 */
export type FileItem = Omit<FileMeta, 'folder'> & { folder?: string; nameKey: string };

/** The FILENAME# lock suffix of `name` in `folder`: root keeps the pre-M11b `<name>` key. */
export const fileNameKey = (folder: string, name: string) =>
  (folder ? `${folder}/${name}` : name).toLowerCase();

export function toFileMeta(i: Record<string, unknown>): FileMeta {
  return {
    id: i.id as string,
    name: i.name as string,
    folder: typeof i.folder === 'string' ? i.folder : '',
    size: i.size as number,
    contentType: i.contentType as string,
    status: i.status as FileMeta['status'],
    createdAt: i.createdAt as string,
    createdBy: i.createdBy as string,
  };
}

// ---- validation ----

/** A file name: 1..200 chars, no '/', '\' or control characters, not only whitespace. */
export function validFileName(input: unknown): string {
  if (typeof input !== 'string') throw new HttpError(400, 'invalid_name');
  const name = input.trim();
  if (
    !name ||
    name.length > MAX_FILE_NAME ||
    /[/\\]/.test(name) ||
    // biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point
    /[\x00-\x1f\x7f-\x9f]/.test(name) ||
    name === '.' ||
    name === '..'
  ) {
    throw new HttpError(400, 'invalid_name');
  }
  return name;
}

const TOKEN = "[a-z0-9!#$&^_.+'-]+";
const MIME = new RegExp(`^${TOKEN}/${TOKEN}$`);

/** Lowercased `type/subtype` without parameters; 400 when it doesn't look like one. */
export function validContentType(input: unknown): string {
  if (typeof input !== 'string') throw new HttpError(400, 'invalid_body');
  const t = input.trim().toLowerCase();
  if (t.length > 127 || !MIME.test(t)) throw new HttpError(400, 'invalid_body');
  return t;
}

function validSize(input: unknown): number {
  if (typeof input !== 'number' || !Number.isSafeInteger(input) || input < 1) {
    throw new HttpError(400, 'invalid_body');
  }
  if (input > MAX_FILE_BYTES) throw new HttpError(413, 'too_large');
  return input;
}

// ---- response headers for downloads ----

/**
 * Types a browser could execute as a document from the bucket origin. They are never served
 * inline and never with their real type.
 */
const ACTIVE = new Set([
  'text/html',
  'image/svg+xml',
  'application/xhtml+xml',
  'text/xml',
  'application/xml',
]);

/** Safe to show in the browser (img, pdf viewer, media player, plain text). */
function inlineable(type: string): boolean {
  return (
    type.startsWith('image/') ||
    type.startsWith('audio/') ||
    type.startsWith('video/') ||
    type === 'application/pdf' ||
    type === 'text/plain'
  );
}

/** RFC 5987 value: encodeURIComponent plus the characters it leaves alone but 5987 forbids. */
const rfc5987 = (s: string) =>
  encodeURIComponent(s).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

export function downloadHeaders(
  name: string,
  storedType: string,
  download: boolean,
): { disposition: string; contentType: string } {
  const type = storedType.toLowerCase().split(';')[0]?.trim() ?? '';
  const active = ACTIVE.has(type);
  const inline = !download && !active && inlineable(type);
  return {
    disposition: `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${rfc5987(name)}`,
    contentType: active ? 'application/octet-stream' : type || 'application/octet-stream',
  };
}

// ---- folders ----

/**
 * The folder a file goes to: '' (root) or an existing folder in its stored casing, plus the
 * transaction item that keeps it existing until the write commits. 400 'invalid_path' for a
 * malformed path, 404 'folder_not_found' when there is no such folder.
 */
export async function fileFolder(
  v: string,
  input: unknown,
): Promise<{ folder: string; check?: TxItem }> {
  if (input === undefined || input === '') return { folder: '' };
  const requested = validFolderPath(input);
  if (requested === '') return { folder: '' };
  const { Item } = await ddb.send(
    new GetCommand({ TableName: TABLE, Key: keys.folder(v, requested), ConsistentRead: true }),
  );
  if (!Item) throw new HttpError(404, 'folder_not_found');
  return {
    folder: String(Item.path),
    check: {
      ConditionCheck: {
        TableName: TABLE,
        Key: keys.folder(v, requested),
        ConditionExpression: 'attribute_exists(PK)',
      },
    },
  };
}

// ---- data access ----

export async function getFileItem(v: string, id: string): Promise<FileItem> {
  const { Item } = await ddb.send(
    new GetCommand({ TableName: TABLE, Key: keys.file(v, id), ConsistentRead: true }),
  );
  if (!Item) throw new HttpError(404, 'not_found');
  return Item as FileItem;
}

/** Deletes every version and delete marker of one object (the bucket is versioned). */
export async function purgeObject(key: string): Promise<void> {
  let KeyMarker: string | undefined;
  let VersionIdMarker: string | undefined;
  do {
    const res = await s3.send(
      new ListObjectVersionsCommand({ Bucket: BUCKET, Prefix: key, KeyMarker, VersionIdMarker }),
    );
    const all = [...(res.Versions ?? []), ...(res.DeleteMarkers ?? [])];
    for (const o of all) {
      if (o.Key !== key) continue; // the prefix also matches longer ids
      await s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: key, VersionId: o.VersionId }));
    }
    KeyMarker = res.IsTruncated ? res.NextKeyMarker : undefined;
    VersionIdMarker = res.IsTruncated ? res.NextVersionIdMarker : undefined;
  } while (KeyMarker);
}

async function purgeQuietly(key: string): Promise<void> {
  try {
    await purgeObject(key);
  } catch (e) {
    console.warn(`could not delete ${key}`, e);
  }
}

/**
 * fileFolder for a write that puts a file somewhere: no file goes to the top level, so a
 * missing, '' or '/' folder is 400 'folder_required' (packages/core/src/api.ts, M11b).
 */
async function targetFolder(
  v: string,
  input: unknown,
): Promise<{ folder: string; check?: TxItem }> {
  const top = input === undefined || (typeof input === 'string' && !input.replace(/[\s/]/g, ''));
  if (top) throw new HttpError(400, 'folder_required');
  return fileFolder(v, input);
}

// ---- operations ----

export async function createFile(
  v: string,
  sub: string,
  input: { name: unknown; size: unknown; contentType: unknown; folder?: unknown },
): Promise<CreateFileRes> {
  const name = validFileName(input.name);
  const size = validSize(input.size);
  const contentType = validContentType(input.contentType);
  const { folder, check } = await targetFolder(v, input.folder);
  const id = crypto.randomUUID();
  const nameKey = fileNameKey(folder, name);
  const item: FileItem = {
    id,
    name,
    folder,
    nameKey,
    size,
    contentType,
    status: 'pending',
    createdAt: new Date().toISOString(),
    createdBy: sub,
  };
  try {
    await transact([
      {
        Put: {
          TableName: TABLE,
          Item: { ...keys.fileName(v, nameKey), type: 'FileName', fileId: id },
          ConditionExpression: 'attribute_not_exists(PK)',
        },
      },
      {
        Put: {
          TableName: TABLE,
          Item: { ...keys.file(v, id), type: 'File', ...item },
          ConditionExpression: 'attribute_not_exists(PK)',
        },
      },
      // No new file (and so no presigned upload) in a vault that is being purged.
      vaultLive(v),
      ...(check ? [check] : []),
    ]);
  } catch (err) {
    if (canceledAt(err, 2)) throw new HttpError(403, 'forbidden');
    if (canceledAt(err, 3)) throw new HttpError(404, 'folder_not_found');
    if (canceledAt(err, 0)) throw new HttpError(409, 'path_taken');
    if (isTxConflict(err)) throw new HttpError(503, 'busy');
    throw err;
  }

  const Key = fileObjectKey(v, id);
  const upload = await createPresignedPost(s3, {
    Bucket: BUCKET,
    Key,
    Conditions: [
      ['content-length-range', 1, MAX_FILE_BYTES],
      { key: Key },
      ['eq', '$Content-Type', contentType],
    ],
    Fields: { 'Content-Type': contentType },
    Expires: UPLOAD_TTL,
  });
  return { file: toFileMeta(item), upload: { url: upload.url, fields: upload.fields } };
}

export async function completeFile(v: string, id: string): Promise<FileMeta> {
  const item = await getFileItem(v, id);
  const key = fileObjectKey(v, id);
  let size: number;
  try {
    const head = await s3.send(new HeadObjectCommand({ Bucket: BUCKET, Key: key }));
    size = head.ContentLength ?? 0;
  } catch (err) {
    const e = err as { name?: string; $metadata?: { httpStatusCode?: number } };
    if (e?.name === 'NotFound' || e?.name === 'NoSuchKey' || e?.$metadata?.httpStatusCode === 404) {
      throw new HttpError(409, 'upload_missing');
    }
    throw err;
  }
  if (size > MAX_FILE_BYTES) {
    await purgeQuietly(key);
    throw new HttpError(413, 'too_large');
  }
  if (size < 1) throw new HttpError(409, 'upload_missing');
  await ddb.send(
    new UpdateCommand({
      TableName: TABLE,
      Key: keys.file(v, id),
      UpdateExpression: 'SET #status = :ready, #size = :size',
      ConditionExpression: 'attribute_exists(PK)',
      ExpressionAttributeNames: { '#status': 'status', '#size': 'size' },
      ExpressionAttributeValues: { ':ready': 'ready', ':size': size },
    }),
  );
  return toFileMeta({ ...item, status: 'ready', size });
}

export async function listFiles(v: string): Promise<FileMeta[]> {
  const items = await queryAll({
    KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
    ExpressionAttributeValues: { ':pk': `VAULT#${v}`, ':sk': 'FILE#' },
  });
  return items.map(toFileMeta).sort(byFolderThenName);
}

/**
 * PATCH files/{id} { folder }: moves the file, swapping its name lock in one transaction
 * conditioned on the lock and folder we read. Same folder: a no-op. 400 'folder_required'
 * for the top level, 404 'not_found' / 'folder_not_found', 409 'path_taken' when the target
 * folder has that name.
 */
export async function moveFile(v: string, id: string, input: unknown): Promise<FileMeta> {
  if (typeof input !== 'string') throw new HttpError(400, 'invalid_body');
  const { folder, check } = await targetFolder(v, input);
  const item = await getFileItem(v, id);
  const nameKey = fileNameKey(folder, item.name);
  if (nameKey === item.nameKey && folder === (item.folder ?? '')) return toFileMeta(item);
  const sameKey = nameKey === item.nameKey; // only the folder's casing changes
  try {
    await transact([
      {
        Update: {
          TableName: TABLE,
          Key: keys.file(v, id),
          UpdateExpression: 'SET #folder = :folder, #nameKey = :nk',
          ConditionExpression: '#nameKey = :old',
          ExpressionAttributeNames: { '#folder': 'folder', '#nameKey': 'nameKey' },
          ExpressionAttributeValues: { ':folder': folder, ':nk': nameKey, ':old': item.nameKey },
        },
      },
      vaultLive(v),
      ...(sameKey
        ? []
        : ([
            {
              Delete: {
                TableName: TABLE,
                Key: keys.fileName(v, item.nameKey),
                ConditionExpression: 'fileId = :id',
                ExpressionAttributeValues: { ':id': id },
              },
            },
            {
              Put: {
                TableName: TABLE,
                Item: { ...keys.fileName(v, nameKey), type: 'FileName', fileId: id },
                ConditionExpression: 'attribute_not_exists(PK)',
              },
            },
          ] satisfies TxItem[])),
      ...(check ? [check] : []),
    ]);
  } catch (err) {
    if (canceledAt(err, 1)) throw new HttpError(403, 'forbidden');
    // Moved or deleted meanwhile.
    if (canceledAt(err, 0) || (!sameKey && canceledAt(err, 2))) {
      throw new HttpError(404, 'not_found');
    }
    if (!sameKey && canceledAt(err, 3)) throw new HttpError(409, 'path_taken');
    if (canceledAt(err, sameKey ? 2 : 4)) throw new HttpError(404, 'folder_not_found');
    if (isTxConflict(err)) throw new HttpError(503, 'busy');
    throw err;
  }
  return toFileMeta({ ...item, folder, nameKey });
}

/** A URL_TTL presigned GET of a file's object, with downloadHeaders' disposition and type. */
export function signedFileUrl(
  v: string,
  item: Pick<FileMeta, 'id' | 'name' | 'contentType'>,
  download: boolean,
): Promise<string> {
  const h = downloadHeaders(item.name, item.contentType, download);
  return getSignedUrl(
    s3,
    new GetObjectCommand({
      Bucket: BUCKET,
      Key: fileObjectKey(v, item.id),
      ResponseContentDisposition: h.disposition,
      ResponseContentType: h.contentType,
    }),
    { expiresIn: URL_TTL },
  );
}

export async function fileUrl(v: string, id: string, download: boolean): Promise<FileUrlRes> {
  const item = await getFileItem(v, id);
  if (item.status !== 'ready') throw new HttpError(409, 'upload_missing');
  const expiresAt = new Date(Date.now() + URL_TTL * 1000).toISOString();
  return { url: await signedFileUrl(v, item, download), expiresAt };
}

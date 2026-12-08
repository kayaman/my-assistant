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
import { canceledAt, isTxConflict, transact } from '../db/tx';
import { HttpError } from '../http';

export const MAX_FILE_NAME = 200;
/** Presigned POST lifetime (s). */
export const UPLOAD_TTL = 600;
/** Presigned GET lifetime (s); the contract says 5 min. */
export const URL_TTL = 300;

type FileItem = FileMeta & { nameKey: string };

export function toFileMeta(i: Record<string, unknown>): FileMeta {
  return {
    id: i.id as string,
    name: i.name as string,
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

// ---- data access ----

async function getFileItem(v: string, id: string): Promise<FileItem> {
  const { Item } = await ddb.send(
    new GetCommand({ TableName: TABLE, Key: keys.file(v, id), ConsistentRead: true }),
  );
  if (!Item) throw new HttpError(404, 'not_found');
  return Item as FileItem;
}

/** Deletes every version and delete marker of one object (the bucket is versioned). */
async function purgeObject(key: string): Promise<void> {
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

// ---- operations ----

export async function createFile(
  v: string,
  sub: string,
  input: { name: unknown; size: unknown; contentType: unknown },
): Promise<CreateFileRes> {
  const name = validFileName(input.name);
  const size = validSize(input.size);
  const contentType = validContentType(input.contentType);
  const id = crypto.randomUUID();
  const nameKey = name.toLowerCase();
  const item: FileItem = {
    id,
    name,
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
    ]);
  } catch (err) {
    if (canceledAt(err, 2)) throw new HttpError(403, 'forbidden');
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
  return items.map(toFileMeta).sort((a, b) => a.name.localeCompare(b.name));
}

export async function fileUrl(v: string, id: string, download: boolean): Promise<FileUrlRes> {
  const item = await getFileItem(v, id);
  if (item.status !== 'ready') throw new HttpError(409, 'upload_missing');
  const h = downloadHeaders(item.name, item.contentType, download);
  const expiresAt = new Date(Date.now() + URL_TTL * 1000).toISOString();
  const url = await getSignedUrl(
    s3,
    new GetObjectCommand({
      Bucket: BUCKET,
      Key: fileObjectKey(v, id),
      ResponseContentDisposition: h.disposition,
      ResponseContentType: h.contentType,
    }),
    { expiresIn: URL_TTL },
  );
  return { url, expiresAt };
}

export async function deleteFile(v: string, id: string): Promise<void> {
  const item = await getFileItem(v, id);
  try {
    await transact([
      {
        Delete: {
          TableName: TABLE,
          Key: keys.file(v, id),
          ConditionExpression: 'attribute_exists(PK)',
        },
      },
      {
        Delete: {
          TableName: TABLE,
          Key: keys.fileName(v, item.nameKey),
          ConditionExpression: 'fileId = :id',
          ExpressionAttributeValues: { ':id': id },
        },
      },
    ]);
  } catch (err) {
    if (canceledAt(err, 0) || canceledAt(err, 1)) throw new HttpError(404, 'not_found');
    if (isTxConflict(err)) throw new HttpError(503, 'busy');
    throw err;
  }
  await purgeQuietly(fileObjectKey(v, id));
}

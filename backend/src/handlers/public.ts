/**
 * PublicFn: the unauthenticated M9 public-link routes (no JWT authorizer).
 *   GET /api/public/{token}               -> PublicNote
 *   GET /api/public/{token}/files/{name}  -> 302 to a short-lived presigned GET
 * Everything else, and every failure, is 404 { error: 'not_found' }: nothing tells a caller
 * whether a token ever existed, and no vault, note or user id is ever returned.
 * Env: TABLE_NAME, DATA_BUCKET.
 */
import { GetCommand } from '@aws-sdk/lib-dynamodb';
import { fenceMask, maskInlineCode, type PublicNote } from '@notes/core';
import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from 'aws-lambda';
import { ddb, TABLE } from '../db/client';
import { keys, noteObjectKey } from '../db/keys';
import { getBody } from '../db/s3';
import { type FileItem, signedFileUrl } from '../repo/files';
import { findPublished } from '../repo/publish';

const HEADERS = { 'cache-control': 'no-store', 'x-robots-tag': 'noindex' };

const json = (status: number, body: unknown): APIGatewayProxyResultV2 => ({
  statusCode: status,
  headers: { 'content-type': 'application/json', ...HEADERS },
  body: JSON.stringify(body),
});

const notFound = () => json(404, { error: 'not_found' });

const EMBED = /!\[\[([^\][\n]*)\]\]/g;

/** Lowercased targets of the `![[…]]` embeds outside code (alias and heading dropped). */
export function embedTargets(body: string): Set<string> {
  const lines = body.split('\n').map((l) => l.replace(/\r$/, ''));
  const inFence = fenceMask(lines);
  const out = new Set<string>();
  lines.forEach((line, i) => {
    if (inFence[i]) return;
    for (const m of maskInlineCode(line).matchAll(EMBED)) {
      const target = (m[1] ?? '').split('|')[0]?.split('#')[0]?.trim().toLowerCase();
      if (target) out.add(target);
    }
  });
  return out;
}

function decode(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

async function note(token: string): Promise<APIGatewayProxyResultV2> {
  const found = await findPublished(token);
  if (!found) return notFound();
  const { vaultId, note } = found;
  const body = await getBody(noteObjectKey(vaultId, note.id), note.s3VersionId);
  const res: PublicNote = { title: note.title, body, updatedAt: note.updatedAt };
  return json(200, res);
}

async function file(token: string, rawName: string): Promise<APIGatewayProxyResultV2> {
  const name = decode(rawName).trim();
  if (!name || name.length > 300) return notFound();
  const found = await findPublished(token);
  if (!found) return notFound();
  const { vaultId, note } = found;
  const body = await getBody(noteObjectKey(vaultId, note.id), note.s3VersionId);
  const nameKey = name.toLowerCase();
  if (!embedTargets(body).has(nameKey)) return notFound();

  const get = async (key: { PK: string; SK: string }) =>
    (await ddb.send(new GetCommand({ TableName: TABLE, Key: key, ConsistentRead: true })))?.Item;
  const lock = await get(keys.fileName(vaultId, nameKey));
  if (!lock?.fileId) return notFound();
  const item = (await get(keys.file(vaultId, String(lock.fileId)))) as FileItem | undefined;
  if (item?.status !== 'ready') return notFound();
  const url = await signedFileUrl(vaultId, item, false);
  return { statusCode: 302, headers: { location: url, ...HEADERS } };
}

export async function handler(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> {
  const p = event.pathParameters ?? {};
  try {
    if (event.routeKey === 'GET /api/public/{token}') return await note(p.token ?? '');
    if (event.routeKey === 'GET /api/public/{token}/files/{name}') {
      return await file(p.token ?? '', p.name ?? '');
    }
    return notFound();
  } catch (err) {
    console.error('public route failed', err);
    return notFound();
  }
}

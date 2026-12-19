import { DeleteCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import type { Tree, TreeFile } from '@notes/core';
import { batchGet, queryAll } from '../db/batch';
import { ddb, TABLE } from '../db/client';
import { vaultLive } from '../db/guards';
import { fileObjectKey, keys } from '../db/keys';
import { deleteAllVersions } from '../db/s3';
import { canceledAt, isTxConflict, transact } from '../db/tx';
import { HttpError } from '../http';
import { ancestorFolders, isNotePath, normalizePath } from '../lib/parse';
import {
  busy,
  canonicalPath,
  folderUpserts,
  listNoteItems,
  MAX_TX_ITEMS,
  toMeta,
  vaultGone,
} from './notes';

export function validFolderPath(input: unknown): string {
  if (typeof input !== 'string') throw new HttpError(400, 'invalid_path');
  let p: string;
  try {
    p = normalizePath(input);
  } catch {
    throw new HttpError(400, 'invalid_path');
  }
  if (isNotePath(p)) throw new HttpError(400, 'invalid_path');
  return p;
}

/** Creates the folder and its ancestors; idempotent. */
export async function createFolder(v: string, input: unknown): Promise<string> {
  const requested = validFolderPath(input);
  // The folder, its ancestors and the vault guard must fit in one transaction.
  if (ancestorFolders(requested).length + 2 > MAX_TX_ITEMS) {
    throw new HttpError(400, 'invalid_path');
  }
  // Adopt the stored casing of any existing ancestor (or of the folder itself).
  const path = await canonicalPath(v, requested, requested.split('/').length);
  const folders = [...ancestorFolders(path), path];
  try {
    await transact([...folderUpserts(v, folders), vaultLive(v)]);
  } catch (err) {
    if (canceledAt(err, folders.length)) throw vaultGone();
    if (isTxConflict(err)) throw busy();
    throw err;
  }
  return path;
}

async function hasAny(v: string, prefix: string): Promise<boolean> {
  const { Items = [] } = await ddb.send(
    new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
      ExpressionAttributeValues: { ':pk': `VAULT#${v}`, ':sk': prefix },
      Limit: 1,
    }),
  );
  return Items.length > 0;
}

/**
 * A pending upload this old is abandoned: its presigned POST (UPLOAD_TTL, 10 min) expired long
 * ago and nobody called /complete. It no longer keeps its folder from being deleted.
 */
export const ABANDONED_UPLOAD_MS = 60 * 60 * 1000;

/**
 * True when a file (ready, or an upload still in progress) lives in the folder or below it.
 * Abandoned uploads under it are dropped on the way (item, name lock and any object).
 */
async function holdsFiles(v: string, under: string): Promise<boolean> {
  const locks = await queryAll({
    KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
    ExpressionAttributeValues: { ':pk': `VAULT#${v}`, ':sk': `FILENAME#${under}` },
  });
  if (!locks.length) return false;
  const ids = locks.map((l) => String(l.fileId));
  const files = new Map(
    (
      await batchGet(
        ids.map((id) => keys.file(v, id)),
        { consistent: true },
      )
    ).map((f) => [String(f.id), f]),
  );
  const cutoff = Date.now() - ABANDONED_UPLOAD_MS;
  const abandoned = (f: Record<string, unknown> | undefined) =>
    f?.status === 'pending' && Date.parse(String(f.createdAt)) < cutoff;
  if (ids.some((id) => !abandoned(files.get(id)))) return true;
  for (const lock of locks) {
    const id = String(lock.fileId);
    try {
      await transact([
        {
          Delete: {
            TableName: TABLE,
            Key: keys.file(v, id),
            ConditionExpression: '#status = :pending',
            ExpressionAttributeNames: { '#status': 'status' },
            ExpressionAttributeValues: { ':pending': 'pending' },
          },
        },
        {
          Delete: {
            TableName: TABLE,
            Key: { PK: String(lock.PK), SK: String(lock.SK) },
            ConditionExpression: 'fileId = :id',
            ExpressionAttributeValues: { ':id': id },
          },
        },
      ]);
    } catch (err) {
      // Completed or moved meanwhile: the folder is not empty after all.
      if (canceledAt(err, 0) || canceledAt(err, 1)) return true;
      if (isTxConflict(err)) throw busy();
      throw err;
    }
    await deleteAllVersions(fileObjectKey(v, id), { exactKey: true });
  }
  return false;
}

/** 409 unless no note (path lock), no folder and no file lives under the folder. */
export async function deleteFolder(v: string, input: unknown): Promise<void> {
  const path = validFolderPath(input);
  const under = `${path.toLowerCase()}/`;
  const [notes, folders] = await Promise.all([
    hasAny(v, `PATH#${under}`),
    hasAny(v, `FOLDER#${under}`),
  ]);
  if (notes || folders || (await holdsFiles(v, under))) {
    throw new HttpError(409, 'folder_not_empty');
  }
  await ddb.send(new DeleteCommand({ TableName: TABLE, Key: keys.folder(v, path) }));
}

/** Sort order of file lists and the tree: folder, then name. */
export function byFolderThenName(
  a: { folder: string; name: string },
  b: { folder: string; name: string },
): number {
  return a.folder.localeCompare(b.folder) || a.name.localeCompare(b.name);
}

/**
 * M11b: the tree also lists every ready file (TreeFile), so its ETag covers them.
 * With `allowed` (a share-only caller's note ids), the tree is filtered to those
 * notes: their ancestor folders only, and no files (embedded files of a shared note
 * are read through the file-url grant, not listed here).
 */
export async function getTree(v: string, allowed?: ReadonlySet<string>): Promise<Tree> {
  const query = (sk: string) =>
    queryAll({
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
      ExpressionAttributeValues: { ':pk': `VAULT#${v}`, ':sk': sk },
    });
  const [allNotes, folders, files] = await Promise.all([
    listNoteItems(v),
    query('FOLDER#'),
    query('FILE#'),
  ]);
  const notes = allowed ? allNotes.filter((n) => allowed.has(String(n.id))) : allNotes;
  const folderPaths = folders.map((f) => f.path as string).sort((a, b) => a.localeCompare(b));
  const shownFolders = allowed
    ? folderPaths.filter((f) =>
        notes.some((n) => String(n.path).toLowerCase().startsWith(`${f.toLowerCase()}/`)),
      )
    : folderPaths;
  return {
    folders: shownFolders,
    notes: notes.map(toMeta).sort((a, b) => a.path.localeCompare(b.path)),
    files: allowed
      ? []
      : files
          .filter((f) => f.status === 'ready')
          .map(
            (f): TreeFile => ({
              id: String(f.id),
              name: String(f.name),
              folder: typeof f.folder === 'string' ? f.folder : '',
              size: Number(f.size),
              contentType: String(f.contentType),
            }),
          )
          .sort(byFolderThenName),
  };
}

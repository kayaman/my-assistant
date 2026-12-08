import { DeleteCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import type { Tree } from '@notes/core';
import { queryAll } from '../db/batch';
import { ddb, TABLE } from '../db/client';
import { vaultLive } from '../db/guards';
import { keys } from '../db/keys';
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

/** 409 unless no note (path lock) and no folder lives under the folder. */
export async function deleteFolder(v: string, input: unknown): Promise<void> {
  const path = validFolderPath(input);
  const under = `${path.toLowerCase()}/`;
  const [notes, folders] = await Promise.all([
    hasAny(v, `PATH#${under}`),
    hasAny(v, `FOLDER#${under}`),
  ]);
  if (notes || folders) throw new HttpError(409, 'folder_not_empty');
  await ddb.send(new DeleteCommand({ TableName: TABLE, Key: keys.folder(v, path) }));
}

export async function getTree(v: string): Promise<Tree> {
  const [notes, folders] = await Promise.all([
    listNoteItems(v),
    queryAll({
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
      ExpressionAttributeValues: { ':pk': `VAULT#${v}`, ':sk': 'FOLDER#' },
    }),
  ]);
  return {
    folders: folders.map((f) => f.path as string).sort((a, b) => a.localeCompare(b)),
    notes: notes.map(toMeta).sort((a, b) => a.path.localeCompare(b.path)),
  };
}

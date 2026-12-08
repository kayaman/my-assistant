/**
 * M9 public links. A published Note item carries `publicToken` plus GSI1PK = PUBLIC#<token>,
 * GSI1SK = NOTE, so handlers/public.ts finds it from the token alone, and the vault purge
 * (which deletes the partition) and trashing (the trash item drops both) revoke it for free.
 */
import { randomBytes } from 'node:crypto';
import { GetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import type { PublishRes } from '@notes/core';
import { ddb, TABLE } from '../db/client';
import { isVaultLive, vaultLive } from '../db/guards';
import { keys } from '../db/keys';
import { canceledAt, isTxConflict, transact } from '../db/tx';
import { busy, getNoteItem, type NoteItem, vaultGone } from './notes';

/** 16 random bytes, base64url (22 characters). */
export const newToken = () => randomBytes(16).toString('base64url');
export const TOKEN_SHAPE = /^[A-Za-z0-9_-]{22}$/;

const publicGsi = (token: string) => ({ GSI1PK: `PUBLIC#${token}`, GSI1SK: 'NOTE' });

export function publicUrl(token: string): string {
  const base = (process.env.PUBLIC_BASE_URL ?? '').replace(/\/+$/, '');
  return `${base}/p/${token}`;
}

/** POST publish (editor): idempotent, the existing token is returned when already published. */
export async function publishNote(v: string, id: string): Promise<PublishRes> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const cur = await getNoteItem(v, id);
    if (cur.publicToken) return { token: cur.publicToken, url: publicUrl(cur.publicToken) };
    const token = newToken();
    try {
      await transact([
        {
          Update: {
            TableName: TABLE,
            Key: keys.note(v, id),
            UpdateExpression: 'SET #t = :t, #g1pk = :g1pk, #g1sk = :g1sk',
            ConditionExpression: 'attribute_exists(PK) AND attribute_not_exists(#t)',
            ExpressionAttributeNames: { '#t': 'publicToken', '#g1pk': 'GSI1PK', '#g1sk': 'GSI1SK' },
            ExpressionAttributeValues: {
              ':t': token,
              ':g1pk': publicGsi(token).GSI1PK,
              ':g1sk': publicGsi(token).GSI1SK,
            },
          },
        },
        vaultLive(v),
      ]);
      return { token, url: publicUrl(token) };
    } catch (err) {
      if (canceledAt(err, 1)) throw vaultGone();
      // Trashed, or published by someone else meanwhile: re-read (404 or their token).
      if (canceledAt(err, 0) || isTxConflict(err)) continue;
      throw err;
    }
  }
  throw busy();
}

/** DELETE publish (editor): idempotent; 404 only for an unknown note. */
export async function unpublishNote(v: string, id: string): Promise<void> {
  const cur = await getNoteItem(v, id);
  if (!cur.publicToken) return;
  try {
    await transact([
      {
        Update: {
          TableName: TABLE,
          Key: keys.note(v, id),
          UpdateExpression: 'REMOVE #t, #g1pk, #g1sk',
          ConditionExpression: 'attribute_exists(PK)',
          ExpressionAttributeNames: { '#t': 'publicToken', '#g1pk': 'GSI1PK', '#g1sk': 'GSI1SK' },
        },
      },
    ]);
  } catch (err) {
    if (canceledAt(err, 0)) return; // trashed or purged meanwhile: no link either way
    if (isTxConflict(err)) throw busy();
    throw err;
  }
}

/**
 * The live, published note behind `token`, or undefined. GSI1 is eventually consistent, so
 * the hit is confirmed with a consistent read of the Note item (still carrying this token)
 * and of the vault (not being deleted).
 */
export async function findPublished(
  token: string,
): Promise<{ vaultId: string; note: NoteItem } | undefined> {
  if (!TOKEN_SHAPE.test(token)) return undefined;
  const res = await ddb.send(
    new QueryCommand({
      TableName: TABLE,
      IndexName: 'GSI1',
      KeyConditionExpression: 'GSI1PK = :pk',
      ExpressionAttributeValues: { ':pk': `PUBLIC#${token}` },
    }),
  );
  for (const hit of res?.Items ?? []) {
    const pk = String(hit.PK);
    const sk = String(hit.SK);
    if (!pk.startsWith('VAULT#') || !sk.startsWith('NOTE#')) continue;
    const { Item } = await ddb.send(
      new GetCommand({ TableName: TABLE, Key: { PK: pk, SK: sk }, ConsistentRead: true }),
    );
    if (!Item || Item.publicToken !== token) continue;
    const vaultId = pk.slice('VAULT#'.length);
    if (!(await isVaultLive(vaultId))) return undefined;
    return { vaultId, note: Item as NoteItem };
  }
  return undefined;
}

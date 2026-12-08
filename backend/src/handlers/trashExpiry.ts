/**
 * TrashExpiryFn: DynamoDB Stream consumer (StreamViewType OLD_IMAGE; infra filters to REMOVE
 * events made by TTL). When TTL removes a TRASH#NOTE#id item, the note's history items, any
 * leftover Tag / Link items and every S3 version of its body are purged; for TRASH#FILE#id,
 * every S3 version of the file's object.
 *
 * Defensive on its own: only REMOVE records made by the TTL service are acted on (a restore
 * or purge also removes the trash item, and must never purge a live note's data), only
 * TRASH#NOTE# / TRASH#FILE# keys, and a note or file that is live again under the same id is
 * left alone. Every step is idempotent; a failure is thrown so the stream retries the batch.
 * Env: TABLE_NAME, DATA_BUCKET.
 */
import { GetCommand } from '@aws-sdk/lib-dynamodb';
import type { AttributeValue, DynamoDBRecord, DynamoDBStreamEvent } from 'aws-lambda';
import { ddb, TABLE } from '../db/client';
import { keys } from '../db/keys';
import { purgeFileData, purgeNoteData } from '../repo/trash';

type Image = Record<string, AttributeValue>;

const str = (a: AttributeValue | undefined) => (a?.S === undefined ? undefined : a.S);
const strings = (a: AttributeValue | undefined) =>
  a?.L ? a.L.map((x) => x.S).filter((x): x is string => typeof x === 'string') : (a?.SS ?? []);

/** True when TTL (not a user or the app) removed the item. */
function byTtl(r: DynamoDBRecord): boolean {
  const u = r.userIdentity as { type?: string; principalId?: string } | undefined;
  return u?.type === 'Service' && u.principalId === 'dynamodb.amazonaws.com';
}

async function exists(key: { PK: string; SK: string }): Promise<boolean> {
  const res = await ddb.send(new GetCommand({ TableName: TABLE, Key: key, ConsistentRead: true }));
  return !!res?.Item;
}

async function expire(r: DynamoDBRecord): Promise<void> {
  if (r.eventName !== 'REMOVE' || !byTtl(r)) return;
  const img = (r.dynamodb?.OldImage ?? r.dynamodb?.Keys) as Image | undefined;
  const pk = str(img?.PK);
  const sk = str(img?.SK);
  if (!pk?.startsWith('VAULT#') || !sk) return;
  const v = pk.slice('VAULT#'.length);
  const note = /^TRASH#NOTE#(.+)$/.exec(sk)?.[1];
  const file = /^TRASH#FILE#(.+)$/.exec(sk)?.[1];
  if (note) {
    if (await exists(keys.note(v, note))) return;
    await purgeNoteData(v, note, {
      tags: strings(img?.tags),
      linkTargets: strings(img?.linkTargets),
    });
    console.info('trash expired: note purged', { vaultId: v, noteId: note });
  } else if (file) {
    if (await exists(keys.file(v, file))) return;
    await purgeFileData(v, file);
    console.info('trash expired: file purged', { vaultId: v, fileId: file });
  }
}

export async function handler(event: DynamoDBStreamEvent): Promise<void> {
  const errors: unknown[] = [];
  for (const r of event.Records ?? []) {
    try {
      await expire(r);
    } catch (err) {
      console.error('trash expiry failed', err);
      errors.push(err);
    }
  }
  if (errors.length) throw new Error(`trash expiry: ${errors.length} record(s) failed`);
}

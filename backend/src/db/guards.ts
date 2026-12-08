/**
 * Conditions shared by the writes that could (re)create data: a vault being purged must not
 * get new items, and a deleted account must not get a new profile or vault.
 */
import { GetCommand } from '@aws-sdk/lib-dynamodb';
import { ddb, TABLE } from './client';
import { keys } from './keys';
import type { TxItem } from './tx';

/** Transaction item: the vault exists and is not being deleted. */
export function vaultLive(v: string): TxItem {
  return {
    ConditionCheck: {
      TableName: TABLE,
      Key: keys.vault(v),
      ConditionExpression: 'attribute_exists(PK) AND attribute_not_exists(deleting)',
    },
  };
}

/** Transaction item: the account `sub` has not been deleted (no tombstone). */
export function notDeleted(sub: string): TxItem {
  return {
    ConditionCheck: {
      TableName: TABLE,
      Key: keys.tombstone(sub),
      ConditionExpression: 'attribute_not_exists(PK)',
    },
  };
}

/** The vault's META exists and is not marked `deleting` (consistent read). */
export async function isVaultLive(v: string): Promise<boolean> {
  const res = await ddb.send(
    new GetCommand({ TableName: TABLE, Key: keys.vault(v), ConsistentRead: true }),
  );
  return !!res?.Item && res.Item.deleting === undefined;
}

/** A tombstone exists for `sub` (consistent read). */
export async function isDeleted(sub: string): Promise<boolean> {
  const res = await ddb.send(
    new GetCommand({ TableName: TABLE, Key: keys.tombstone(sub), ConsistentRead: true }),
  );
  return !!res?.Item;
}

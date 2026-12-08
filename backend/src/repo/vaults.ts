import { TransactWriteCommand, type TransactWriteCommandInput } from '@aws-sdk/lib-dynamodb';
import type { VaultSummary } from '@notes/core';
import { queryAll } from '../db/batch';
import { ddb, TABLE } from '../db/client';
import { notDeleted } from '../db/guards';
import { keys } from '../db/keys';
import { canceledAt } from '../db/tx';
import { HttpError } from '../http';
import { MAX_TX_ITEMS } from './notes';
import { memberPut } from './users';

type TxItem = NonNullable<TransactWriteCommandInput['TransactItems']>[number];

export function validVaultName(input: unknown): string {
  const name = typeof input === 'string' ? input.trim() : '';
  if (!name || name.length > 100) throw new HttpError(400, 'invalid_name');
  return name;
}

export async function createVault(sub: string, input: unknown): Promise<VaultSummary> {
  const name = validVaultName(input);
  const id = crypto.randomUUID();
  try {
    await ddb.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Put: {
              TableName: TABLE,
              Item: {
                ...keys.vault(id),
                type: 'Vault',
                id,
                name,
                ownerId: sub,
                createdAt: new Date().toISOString(),
              },
              ConditionExpression: 'attribute_not_exists(PK)',
            },
          },
          memberPut(id, name, sub, 'owner'),
          // A deleted account must not get a fresh vault with a still-valid access token.
          notDeleted(sub),
        ],
      }),
    );
  } catch (err) {
    if (canceledAt(err, 2)) throw new HttpError(401, 'account_deleted');
    throw err;
  }
  return { id, name, role: 'owner' };
}

/** Renames META and the denormalized vaultName on every Member item (chunks of 100). */
export async function renameVault(v: string, input: unknown): Promise<string> {
  const name = validVaultName(input);
  const members = await queryAll({
    KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
    ExpressionAttributeValues: { ':pk': `VAULT#${v}`, ':sk': 'MEMBER#' },
    ProjectionExpression: 'PK, SK',
  });
  const update = (Key: Record<string, unknown>, attr: string): TxItem => ({
    Update: {
      TableName: TABLE,
      Key,
      UpdateExpression: 'SET #n = :name',
      ConditionExpression: 'attribute_exists(PK)',
      ExpressionAttributeNames: { '#n': attr },
      ExpressionAttributeValues: { ':name': name },
    },
  });
  const items: TxItem[] = [
    update(keys.vault(v), 'name'),
    ...members.map((m) => update({ PK: m.PK, SK: m.SK }, 'vaultName')),
  ];
  for (let i = 0; i < items.length; i += MAX_TX_ITEMS) {
    await ddb.send(new TransactWriteCommand({ TransactItems: items.slice(i, i + MAX_TX_ITEMS) }));
  }
  return name;
}

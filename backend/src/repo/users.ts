import { TransactionCanceledException } from '@aws-sdk/client-dynamodb';
import { GetCommand, QueryCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { normalizeEmail, type Role } from '@notes/core';
import { ddb, TABLE } from '../db/client';
import { keys } from '../db/keys';

export type VaultSummary = { id: string; name: string; role: Role };
export type Me = { user: { id: string; email: string; name: string }; vaults: VaultSummary[] };

export const DEFAULT_VAULT_NAME = 'My Notes';

export async function getProfile(sub: string): Promise<Me['user'] | null> {
  const { Item } = await ddb.send(new GetCommand({ TableName: TABLE, Key: keys.user(sub) }));
  if (!Item) return null;
  return { id: Item.id, email: Item.email, name: Item.name };
}

export async function listVaults(sub: string): Promise<VaultSummary[]> {
  const { Items = [] } = await ddb.send(
    new QueryCommand({
      TableName: TABLE,
      IndexName: 'GSI1',
      KeyConditionExpression: 'GSI1PK = :pk AND begins_with(GSI1SK, :sk)',
      ExpressionAttributeValues: { ':pk': `USER#${sub}`, ':sk': 'VAULT#' },
    }),
  );
  return Items.map((i) => ({ id: i.vaultId, name: i.vaultName, role: i.role as Role }));
}

function memberPut(vaultId: string, vaultName: string, sub: string, role: Role) {
  return {
    Put: {
      TableName: TABLE,
      Item: { ...keys.member(vaultId, sub), type: 'Member', vaultId, vaultName, role, userId: sub },
    },
  };
}

/** Accept every pending invite for this email; each invite becomes a membership atomically. */
async function acceptInvites(sub: string, email: string): Promise<VaultSummary[]> {
  const { Items = [] } = await ddb.send(
    new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: 'PK = :pk',
      ExpressionAttributeValues: { ':pk': `INVITE#${email}` },
    }),
  );
  const accepted: VaultSummary[] = [];
  for (const inv of Items) {
    await ddb.send(
      new TransactWriteCommand({
        TransactItems: [
          memberPut(inv.vaultId, inv.vaultName, sub, inv.role),
          { Delete: { TableName: TABLE, Key: keys.invite(email, inv.vaultId) } },
        ],
      }),
    );
    accepted.push({ id: inv.vaultId, name: inv.vaultName, role: inv.role });
  }
  return accepted;
}

function isUserAlreadyCreated(err: unknown): boolean {
  return (
    err instanceof TransactionCanceledException &&
    err.CancellationReasons?.[0]?.Code === 'ConditionalCheckFailed'
  );
}

/**
 * First-login setup. Idempotent: a second call (or a concurrent one that loses
 * the race on the user's conditional put) returns the existing state.
 */
export async function bootstrapUser(p: {
  sub: string;
  email: string;
  emailVerified: boolean;
  name: string;
}): Promise<Me> {
  const email = normalizeEmail(p.email);
  const user = { id: p.sub, email, name: p.name };

  const existing = await getProfile(p.sub);
  if (existing) return { user: existing, vaults: await listVaults(p.sub) };

  const vaultId = crypto.randomUUID();
  const now = new Date().toISOString();
  try {
    await ddb.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Put: {
              TableName: TABLE,
              Item: {
                ...keys.user(p.sub),
                type: 'User',
                ...user,
                GSI1PK: `EMAIL#${email}`,
                GSI1SK: 'USER',
                createdAt: now,
              },
              ConditionExpression: 'attribute_not_exists(PK)',
            },
          },
          {
            Put: {
              TableName: TABLE,
              Item: {
                ...keys.vault(vaultId),
                type: 'Vault',
                id: vaultId,
                name: DEFAULT_VAULT_NAME,
                ownerId: p.sub,
                createdAt: now,
              },
            },
          },
          memberPut(vaultId, DEFAULT_VAULT_NAME, p.sub, 'owner'),
        ],
      }),
    );
  } catch (err) {
    if (!isUserAlreadyCreated(err)) throw err;
    // A concurrent first login won; its transaction already created the vault.
    return { user, vaults: await listVaults(p.sub) };
  }

  const vaults: VaultSummary[] = [{ id: vaultId, name: DEFAULT_VAULT_NAME, role: 'owner' }];
  if (p.emailVerified) vaults.push(...(await acceptInvites(p.sub, email)));
  return { user, vaults };
}

import { GetCommand, QueryCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { normalizeEmail, type Role } from '@notes/core';
import { ddb, TABLE } from '../db/client';
import { keys } from '../db/keys';

export type VaultSummary = { id: string; name: string; role: Role };
export type Me = { user: { id: string; email: string; name: string }; vaults: VaultSummary[] };

export const DEFAULT_VAULT_NAME = 'My Notes';

export type Profile = Me['user'] & { emailVerified: boolean };

export async function getProfile(sub: string): Promise<Profile | null> {
  const { Item } = await ddb.send(
    new GetCommand({ TableName: TABLE, Key: keys.user(sub), ConsistentRead: true }),
  );
  if (!Item) return null;
  return {
    id: Item.id,
    email: Item.email,
    name: Item.name,
    emailVerified: Item.emailVerified === true,
  };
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

export function memberPut(vaultId: string, vaultName: string, sub: string, role: Role) {
  return {
    Put: {
      TableName: TABLE,
      Item: { ...keys.member(vaultId, sub), type: 'Member', vaultId, vaultName, role, userId: sub },
    },
  };
}

/**
 * Accept every pending invite for this email; each invite becomes a membership atomically.
 * Safe to re-run: an accepted invite is deleted in the same transaction that adds the member.
 */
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
    // The invite's vaultName is a snapshot; a rename since then only updated META.
    const meta = await ddb.send(
      new GetCommand({ TableName: TABLE, Key: keys.vault(inv.vaultId), ConsistentRead: true }),
    );
    const vaultName: string = meta?.Item?.name ?? inv.vaultName;
    await ddb.send(
      new TransactWriteCommand({
        TransactItems: [
          memberPut(inv.vaultId, vaultName, sub, inv.role),
          { Delete: { TableName: TABLE, Key: keys.invite(email, inv.vaultId) } },
          // The vault-side mirror (M7) that lets the vault list its pending invites.
          { Delete: { TableName: TABLE, Key: keys.inviteMirror(inv.vaultId, email) } },
        ],
      }),
    );
    accepted.push({ id: inv.vaultId, name: vaultName, role: inv.role });
  }
  return accepted;
}

/** A concurrent first login touched our User item: it either committed (ConditionalCheckFailed) or is in flight (TransactionConflict). */
function lostFirstLoginRace(err: unknown): boolean {
  const e = err as { name?: string; CancellationReasons?: { Code?: string }[] };
  const code = e?.CancellationReasons?.[0]?.Code;
  return (
    e?.name === 'TransactionCanceledException' &&
    (code === 'ConditionalCheckFailed' || code === 'TransactionConflict')
  );
}

function mergeVaults(a: VaultSummary[], b: VaultSummary[]): VaultSummary[] {
  const seen = new Map(a.map((v) => [v.id, v]));
  for (const v of b) if (!seen.has(v.id)) seen.set(v.id, v);
  return [...seen.values()];
}

/** Returning user: pick up invites that arrived since the last visit, then list vaults. */
export async function refreshMe(profile: Profile): Promise<Me> {
  const accepted = profile.emailVerified ? await acceptInvites(profile.id, profile.email) : [];
  const { emailVerified: _, ...user } = profile;
  // GSI1 is eventually consistent; merge so a just-accepted vault shows up immediately.
  return { user, vaults: mergeVaults(await listVaults(profile.id), accepted) };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * First-login setup. Idempotent: a second call (or a concurrent one that loses
 * the race on the user's conditional put) returns the existing state.
 */
export async function bootstrapUser(
  p: {
    sub: string;
    email: string;
    emailVerified: boolean;
    name: string;
  },
  attempt = 1,
): Promise<Me> {
  const email = normalizeEmail(p.email);
  const user = { id: p.sub, email, name: p.name };

  const existing = await getProfile(p.sub);
  if (existing) return refreshMe(existing);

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
                emailVerified: p.emailVerified,
                // Only verified emails are discoverable by invite lookups (M7).
                ...(p.emailVerified ? { GSI1PK: `EMAIL#${email}`, GSI1SK: 'USER' } : {}),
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
    if (!lostFirstLoginRace(err) || attempt >= 3) throw err;
    // A concurrent first login won (or is committing); re-read its state.
    await sleep(50 * attempt);
    return bootstrapUser(p, attempt + 1);
  }

  const vaults: VaultSummary[] = [{ id: vaultId, name: DEFAULT_VAULT_NAME, role: 'owner' }];
  if (p.emailVerified) vaults.push(...(await acceptInvites(p.sub, email)));
  return { user, vaults };
}

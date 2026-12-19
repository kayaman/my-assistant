import {
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import {
  DEFAULT_VAULT_SETTINGS,
  type Me,
  normalizeEmail,
  type Role,
  type VaultSummary,
} from '@notes/core';
import { ddb, TABLE } from '../db/client';
import { notDeleted, vaultLive } from '../db/guards';
import { keys } from '../db/keys';
import { canceledAt, type TxItem, transact } from '../db/tx';
import { HttpError } from '../http';
import { listSharedNotes } from './shares';
import { acceptTeamInvites, listMyTeams } from './teams';
import { settingsOf } from './vaults';

export type { Me, VaultSummary };

/** Member-derived summary; settings are filled in from META by `withSettings`. */
type MemberSummary = Omit<VaultSummary, 'settings'>;

export const DEFAULT_VAULT_NAME = 'My Prompts';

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

export async function listVaults(sub: string): Promise<MemberSummary[]> {
  const { Items = [] } = await ddb.send(
    new QueryCommand({
      TableName: TABLE,
      IndexName: 'GSI1',
      KeyConditionExpression: 'GSI1PK = :pk AND begins_with(GSI1SK, :sk)',
      ExpressionAttributeValues: { ':pk': `USER#${sub}`, ':sk': 'VAULT#' },
    }),
  );
  return Items.map((i) => ({
    id: i.vaultId,
    name: i.vaultName,
    role: i.role as Role,
    pins: Array.isArray(i.pins) ? (i.pins as string[]) : [],
  }));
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
 * Deletes of an invite (only while it still holds the role that was read) and of its
 * vault-side mirror (M7), which lets the vault list its pending invites.
 */
function inviteDeletes(email: string, vaultId: string, role: string): TxItem[] {
  return [
    {
      Delete: {
        TableName: TABLE,
        Key: keys.invite(email, vaultId),
        ConditionExpression: 'attribute_exists(PK) AND #role = :role',
        ExpressionAttributeNames: { '#role': 'role' },
        ExpressionAttributeValues: { ':role': role },
      },
    },
    {
      Delete: {
        TableName: TABLE,
        Key: keys.inviteMirror(vaultId, email),
        ConditionExpression: 'attribute_exists(PK)',
      },
    },
  ];
}

const INVITE_AT = 0;
const MIRROR_AT = 1;
const MEMBER_AT = 2;
const VAULT_AT = 3;

/**
 * Accepts one invite: the membership and the invite's removal commit together, and only if
 * the invite is unchanged since it was read and the user is not a member yet. Returns the
 * vault when it was joined with the invite's role, null otherwise.
 */
async function acceptInvite(
  sub: string,
  email: string,
  inv: Record<string, unknown>,
): Promise<MemberSummary | null> {
  const vaultId = String(inv.vaultId);
  const role = inv.role as Role;
  // The invite's vaultName is a snapshot; a rename since then only updated META.
  const meta = await ddb.send(
    new GetCommand({ TableName: TABLE, Key: keys.vault(vaultId), ConsistentRead: true }),
  );
  const vaultName = String(meta?.Item?.name ?? inv.vaultName);
  const put = memberPut(vaultId, vaultName, sub, role);
  const items = inviteDeletes(email, vaultId, role);
  items.splice(MEMBER_AT, 0, {
    Put: { ...put.Put, ConditionExpression: 'attribute_not_exists(PK)' },
  });
  // A vault being deleted (its owner deleted their account) must not gain a member.
  items.splice(VAULT_AT, 0, vaultLive(vaultId));
  try {
    await transact(items);
    return { id: vaultId, name: vaultName, role, pins: [] };
  } catch (err) {
    // Changed, downgraded or cancelled by the owner since it was read: the next /me sees that.
    if (canceledAt(err, INVITE_AT)) return null;
    if (canceledAt(err, VAULT_AT)) {
      // The purge removes it too; dropping it here just saves a pointless retry on every /me.
      await transact(inviteDeletes(email, vaultId, role)).catch(() => {});
      return null;
    }
    if (!canceledAt(err, MEMBER_AT)) throw err;
  }
  // Already a member (the invite raced the first login): the membership's current role wins,
  // so drop the stale invite without touching it. listVaults reports the real role.
  try {
    await transact(inviteDeletes(email, vaultId, role));
  } catch (err) {
    if (!canceledAt(err, INVITE_AT) && !canceledAt(err, MIRROR_AT)) throw err;
  }
  return null;
}

/**
 * Accept every pending invite for this email; each invite becomes a membership atomically.
 * Safe to re-run: an accepted invite is deleted in the same transaction that adds the member.
 * One invite's failure is logged and never fails the caller (/api/me).
 */
async function acceptInvites(sub: string, email: string): Promise<MemberSummary[]> {
  const { Items = [] } = await ddb.send(
    new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: 'PK = :pk',
      ExpressionAttributeValues: { ':pk': `INVITE#${email}` },
      // An invite the owner just cancelled or changed must not be granted from a stale read.
      ConsistentRead: true,
    }),
  );
  const accepted: MemberSummary[] = [];
  for (const inv of Items) {
    try {
      const joined = await acceptInvite(sub, email, inv);
      if (joined) accepted.push(joined);
    } catch (err) {
      console.error(`accepting invite to ${String(inv.vaultId)} for ${sub} failed`, err);
    }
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

function mergeVaults(a: MemberSummary[], b: MemberSummary[]): MemberSummary[] {
  const seen = new Map(a.map((v) => [v.id, v]));
  for (const v of b) if (!seen.has(v.id)) seen.set(v.id, v);
  return [...seen.values()];
}

/** M9: each vault's settings (from its META), keeping the member order. */
async function withSettings(vaults: MemberSummary[]): Promise<VaultSummary[]> {
  const settings = await settingsOf(vaults.map((v) => v.id));
  return vaults.map((v) => ({
    ...v,
    settings: settings.get(v.id) ?? { ...DEFAULT_VAULT_SETTINGS },
  }));
}

/**
 * Teams + shared notes for /api/me. Never fails the caller: a team-subsystem error
 * logs and reads as empty (like acceptInvites, login must not break over invites).
 */
async function teamState(sub: string): Promise<Pick<Me, 'teams' | 'sharedNotes'>> {
  try {
    // No ensureTeam here: creating the team is bootstrap's and the team endpoints' job,
    // so a plain refreshMe stays read-only for teams (existing users get their team
    // created the first time they open team settings or share with the team).
    const [teams, sharedNotes] = await Promise.all([listMyTeams(sub), listSharedNotes(sub)]);
    return { teams, sharedNotes };
  } catch (err) {
    console.error('team state for /api/me failed', err);
    return { teams: [], sharedNotes: [] };
  }
}

/** Returning user: pick up invites that arrived since the last visit, then list vaults. */
export async function refreshMe(profile: Profile): Promise<Me> {
  const accepted = profile.emailVerified ? await acceptInvites(profile.id, profile.email) : [];
  if (profile.emailVerified) {
    await acceptTeamInvites(profile.id, profile.email).catch((err) =>
      console.error('accepting team invites failed', err),
    );
  }
  const { emailVerified: _, ...user } = profile;
  // GSI1 is eventually consistent; merge so a just-accepted vault shows up immediately.
  return {
    user,
    vaults: await withSettings(mergeVaults(await listVaults(profile.id), accepted)),
    ...(await teamState(profile.id)),
  };
}

const BOOTSTRAP_TOMBSTONE_AT = 3;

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
          // An access token that outlives its deleted account must not re-create it.
          notDeleted(p.sub),
          // The user's one personal team (repo/teams.ts), created with the account.
          {
            Put: {
              TableName: TABLE,
              Item: {
                ...keys.team(p.sub),
                type: 'Team',
                id: p.sub,
                name: 'My team',
                ownerId: p.sub,
                createdAt: now,
              },
              ConditionExpression: 'attribute_not_exists(PK)',
            },
          },
          {
            Put: {
              TableName: TABLE,
              Item: {
                ...keys.teamMember(p.sub, p.sub),
                type: 'TeamMember',
                teamId: p.sub,
                userId: p.sub,
              },
              ConditionExpression: 'attribute_not_exists(PK)',
            },
          },
        ],
      }),
    );
  } catch (err) {
    if (canceledAt(err, BOOTSTRAP_TOMBSTONE_AT)) throw new HttpError(401, 'account_deleted');
    if (!lostFirstLoginRace(err) || attempt >= 3) throw err;
    // A concurrent first login won (or is committing); re-read its state.
    await sleep(50 * attempt);
    return bootstrapUser(p, attempt + 1);
  }

  const vaults: VaultSummary[] = [
    {
      id: vaultId,
      name: DEFAULT_VAULT_NAME,
      role: 'owner',
      settings: { ...DEFAULT_VAULT_SETTINGS },
      pins: [],
    },
  ];
  const accepted = p.emailVerified ? await acceptInvites(p.sub, email) : [];
  if (accepted.length) vaults.push(...(await withSettings(accepted)));
  if (p.emailVerified) {
    await acceptTeamInvites(p.sub, email).catch((err) =>
      console.error('accepting team invites failed', err),
    );
  }
  return { user, vaults, ...(await teamState(p.sub)) };
}

/**
 * Refreshes an existing profile's email, verification flag, and display name from Cognito
 * on login, moving or removing the GSI1 EMAIL# index entry to match. Returns true when an
 * existing profile was updated.
 */
export async function syncProfile(p: {
  sub: string;
  email: string;
  emailVerified: boolean;
  name: string;
}): Promise<boolean> {
  const email = normalizeEmail(p.email);
  const existing = await getProfile(p.sub);
  if (!existing) return false;
  const name = p.name.trim() || email || existing.name;
  if (
    existing.email === email &&
    existing.emailVerified === p.emailVerified &&
    existing.name === name
  ) {
    return false;
  }
  const verified = p.emailVerified && !!email;
  try {
    await ddb.send(
      new UpdateCommand({
        TableName: TABLE,
        Key: keys.user(p.sub),
        UpdateExpression: verified
          ? 'SET #email = :email, #ev = :ev, #name = :name, #g1pk = :g1pk, #g1sk = :g1sk'
          : 'SET #email = :email, #ev = :ev, #name = :name REMOVE #g1pk, #g1sk',
        ConditionExpression: 'attribute_exists(PK)',
        ExpressionAttributeNames: {
          '#email': 'email',
          '#ev': 'emailVerified',
          '#name': 'name',
          '#g1pk': 'GSI1PK',
          '#g1sk': 'GSI1SK',
        },
        ExpressionAttributeValues: {
          ':email': email,
          ':ev': p.emailVerified,
          ':name': name,
          ...(verified ? { ':g1pk': `EMAIL#${email}`, ':g1sk': 'USER' } : {}),
        },
      }),
    );
    return true;
  } catch (err) {
    if ((err as { name?: string }).name === 'ConditionalCheckFailedException') return false;
    throw err;
  }
}

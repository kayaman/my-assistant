/**
 * Teams: one personal team per user (its id is the owner's sub), invited by email.
 *
 * Membership alone grants nothing. A library or a single note becomes visible to a
 * teammate only through an explicit share (repo/shares.ts), and that grant snapshots
 * the accepted members at share time. Invite acceptance mirrors M7 vault invites: the
 * invite is keyed by the normalized email and is accepted on sign-in only when the
 * user's verified login email matches (repo/users.ts calls `acceptTeamInvites`).
 *
 * Keys: Team TEAM#ownerSub/META, TeamMember TEAM#ownerSub/MEMBER#sub (GSI1 USER#sub),
 * TeamInvite TINVITE#email/TEAM#ownerSub + mirror TEAM#ownerSub/INVITE#email
 * (see db/keys.ts). Invite + mirror always change in one transaction.
 */
import { GetCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import {
  INVITE_KEY_PREFIX,
  inviteKey,
  normalizeEmail,
  type Team,
  type TeamMemberEntry,
  type TeamSummary,
} from '@notes/core';
import { batchDelete, batchGet, queryAll } from '../db/batch';
import { ddb, TABLE } from '../db/client';
import { keys } from '../db/keys';
import { canceledAt, isTxConflict, type TxItem, transact } from '../db/tx';
import { HttpError } from '../http';
import { busy } from './notes';

type Item = Record<string, unknown>;

/** Deliberately loose (same rule as repo/members.ts validEmail; keep them in step). */
const EMAIL_SHAPE = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;
export function validTeamEmail(input: unknown): string {
  const email = typeof input === 'string' ? normalizeEmail(input) : '';
  if (email.length > 254 || !EMAIL_SHAPE.test(email)) throw new HttpError(400, 'invalid_email');
  return email;
}

/** A memberKey path parameter: a userId, or 'invite:<email>' for a pending invite. */
export function parseTeamMemberKey(raw: string): { userId?: string; email?: string } {
  let key = raw;
  try {
    key = decodeURIComponent(raw);
  } catch {
    // keep it as is; it simply won't match anything
  }
  if (key.startsWith(INVITE_KEY_PREFIX))
    return { email: normalizeEmail(key.slice(INVITE_KEY_PREFIX.length)) };
  if (!key) throw new HttpError(404, 'member_not_found');
  return { userId: key };
}

const notFound = () => new HttpError(404, 'member_not_found');
const already = () => new HttpError(409, 'already_member');
const immutable = () => new HttpError(409, 'owner_immutable');

async function write(items: TxItem[], onCondition: () => Error): Promise<void> {
  try {
    await transact(items);
  } catch (err) {
    if (items.some((_, i) => canceledAt(err, i))) throw onCondition();
    if (isTxConflict(err)) throw busy();
    throw err;
  }
}

async function getItem(key: { PK: string; SK: string }): Promise<Item | undefined> {
  const res = await ddb.send(new GetCommand({ TableName: TABLE, Key: key, ConsistentRead: true }));
  return res?.Item;
}

/** The profile for `sub`, or undefined (same read as repo/users.ts getProfile). */
async function profileOf(sub: string): Promise<Item | undefined> {
  return getItem(keys.user(sub));
}

/** Every user whose verified email is `email` (GSI1 EMAIL#email / USER). */
async function usersByEmail(email: string): Promise<Item[]> {
  const rows = await queryAll({
    IndexName: 'GSI1',
    KeyConditionExpression: 'GSI1PK = :pk AND GSI1SK = :sk',
    ExpressionAttributeValues: { ':pk': `EMAIL#${email}`, ':sk': 'USER' },
  });
  return rows.filter((u) => u.emailVerified === true && typeof u.id === 'string' && u.id);
}

export const DEFAULT_TEAM_NAME = 'My team';

/**
 * The owner's team META, created on first use (both puts are conditional, so a race or
 * a repeat is a no-op). One team per user: the team id is the owner's sub.
 */
export async function ensureTeam(ownerSub: string): Promise<Item> {
  const existing = await getItem(keys.team(ownerSub));
  if (existing) return existing;
  const now = new Date().toISOString();
  try {
    await transact([
      {
        Put: {
          TableName: TABLE,
          Item: {
            ...keys.team(ownerSub),
            type: 'Team',
            id: ownerSub,
            name: DEFAULT_TEAM_NAME,
            ownerId: ownerSub,
            createdAt: now,
          },
          ConditionExpression: 'attribute_not_exists(PK)',
        },
      },
      {
        Put: {
          TableName: TABLE,
          Item: {
            ...keys.teamMember(ownerSub, ownerSub),
            type: 'TeamMember',
            teamId: ownerSub,
            userId: ownerSub,
          },
          ConditionExpression: 'attribute_not_exists(PK)',
        },
      },
    ]);
  } catch (err) {
    if (!isTxConflict(err) && !err) throw err;
    // Lost the race (or the team appeared meanwhile): the existing META wins.
    const won = await getItem(keys.team(ownerSub));
    if (won) return won;
    if (isTxConflict(err)) throw busy();
    throw err;
  }
  return (await getItem(keys.team(ownerSub))) as Item;
}

async function teamMeta(teamId: string): Promise<Item> {
  const meta = await getItem(keys.team(teamId));
  if (!meta) throw notFound();
  return meta;
}

const summaryOf = (meta: Item, sub: string): TeamSummary => ({
  id: String(meta.id),
  name: String(meta.name),
  ownerId: String(meta.ownerId),
  role: meta.ownerId === sub ? 'owner' : 'member',
});

/** Every team `sub` belongs to (own team first), names read from each META. */
export async function listMyTeams(sub: string): Promise<TeamSummary[]> {
  const rows = await queryAll({
    IndexName: 'GSI1',
    KeyConditionExpression: 'GSI1PK = :pk AND begins_with(GSI1SK, :sk)',
    ExpressionAttributeValues: { ':pk': `USER#${sub}`, ':sk': 'TEAM#' },
  });
  if (!rows.length) return [];
  const metas = await batchGet(rows.map((r) => keys.team(String(r.teamId))));
  const byId = new Map(metas.map((m) => [String(m.id), m]));
  return rows
    .map((r) => byId.get(String(r.teamId)))
    .filter((m): m is Item => !!m)
    .map((m) => summaryOf(m, sub))
    .sort((a, b) => (a.id === sub ? -1 : b.id === sub ? 1 : a.name.localeCompare(b.name)));
}

/** The accepted members' user ids of a team (the snapshot a share is made for). */
export async function acceptedMemberIds(teamId: string): Promise<string[]> {
  const rows = await queryAll({
    KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
    ExpressionAttributeValues: { ':pk': `TEAM#${teamId}`, ':sk': 'MEMBER#' },
  });
  return rows.map((r) => String(r.userId));
}

function sortTeamMembers(members: TeamMemberEntry[]): TeamMemberEntry[] {
  const rank = (m: TeamMemberEntry) => (m.role === 'owner' ? 0 : m.status === 'active' ? 1 : 2);
  const label = (m: TeamMemberEntry) => (m.status === 'active' ? (m.name ?? m.email) : m.email);
  return [...members].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      label(a).localeCompare(label(b), undefined, { sensitivity: 'base' }) ||
      a.email.localeCompare(b.email),
  );
}

/** A team's roster: the caller must be the owner or an accepted member. */
export async function getTeam(teamId: string, callerSub: string): Promise<Team> {
  const meta = await teamMeta(teamId);
  if (callerSub !== teamId && !(await getItem(keys.teamMember(teamId, callerSub))))
    throw new HttpError(403, 'forbidden');
  const prefix = (sk: string) =>
    queryAll({
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
      ExpressionAttributeValues: { ':pk': `TEAM#${teamId}`, ':sk': sk },
    });
  const [members, invites] = await Promise.all([prefix('MEMBER#'), prefix('INVITE#')]);
  const profiles = new Map(
    (await batchGet(members.map((m) => keys.user(String(m.userId))))).map((p) => [String(p.id), p]),
  );
  const entries: TeamMemberEntry[] = [
    ...members.map((m) => {
      const userId = String(m.userId);
      const p = profiles.get(userId);
      return {
        memberKey: userId,
        userId,
        email: String(p?.email ?? ''),
        ...(p?.name ? { name: String(p.name) } : {}),
        role: (userId === teamId ? 'owner' : 'member') as TeamMemberEntry['role'],
        status: 'active' as const,
      };
    }),
    ...invites.map((i) => ({
      memberKey: inviteKey(String(i.email)),
      email: String(i.email),
      role: 'member' as const,
      status: 'invited' as const,
    })),
  ];
  return { ...summaryOf(meta, callerSub), members: sortTeamMembers(entries) };
}

/** The caller's own team (created on first use). */
export async function getOwnTeam(sub: string): Promise<Team> {
  await ensureTeam(sub);
  return getTeam(sub, sub);
}

export async function renameTeam(ownerSub: string, rawName: unknown): Promise<Team> {
  const meta = await ensureTeam(ownerSub);
  const name = typeof rawName === 'string' ? rawName.trim() : '';
  if (!name || name.length > 100) throw new HttpError(400, 'invalid_name');
  if (name !== String(meta.name)) {
    await ddb.send(
      new UpdateCommand({
        TableName: TABLE,
        Key: keys.team(ownerSub),
        UpdateExpression: 'SET #name = :name',
        ConditionExpression: 'attribute_exists(PK)',
        ExpressionAttributeNames: { '#name': 'name' },
        ExpressionAttributeValues: { ':name': name },
      }),
    );
  }
  return getTeam(ownerSub, ownerSub);
}

/**
 * Invite `email` to the caller's own team. A user who already exists with that verified
 * email becomes a member at once (status 'active'); otherwise a pending invite is
 * stored and accepted when they sign in with that same verified email.
 */
export async function inviteToTeam(ownerSub: string, rawEmail: unknown): Promise<TeamMemberEntry> {
  const email = validTeamEmail(rawEmail);
  const meta = await ensureTeam(ownerSub);
  if ((await profileOf(ownerSub))?.email === email) throw already();
  const matches = await usersByEmail(email);
  if (matches.length) {
    const added: TeamMemberEntry[] = [];
    for (const u of matches) {
      const userId = String(u.id);
      if (userId === ownerSub) continue;
      try {
        await write(
          [
            {
              Put: {
                TableName: TABLE,
                Item: {
                  ...keys.teamMember(ownerSub, userId),
                  type: 'TeamMember',
                  teamId: ownerSub,
                  userId,
                },
                ConditionExpression: 'attribute_not_exists(PK)',
              },
            },
          ],
          already,
        );
        added.push({
          memberKey: userId,
          userId,
          email,
          ...(u.name ? { name: String(u.name) } : {}),
          role: 'member',
          status: 'active',
        });
      } catch (err) {
        if (err instanceof HttpError && err.error === 'already_member') continue;
        throw err;
      }
    }
    const [first] = added;
    if (!first) throw already();
    return first;
  }
  const common = {
    teamId: ownerSub,
    email,
    invitedBy: ownerSub,
    createdAt: new Date().toISOString(),
  };
  await write(
    [
      {
        Put: {
          TableName: TABLE,
          Item: {
            ...keys.teamInvite(email, ownerSub),
            type: 'TeamInvite',
            teamName: String(meta.name),
            ...common,
          },
          ConditionExpression: 'attribute_not_exists(PK)',
        },
      },
      {
        Put: {
          TableName: TABLE,
          Item: { ...keys.teamInviteMirror(ownerSub, email), type: 'TeamInviteMirror', ...common },
          ConditionExpression: 'attribute_not_exists(PK)',
        },
      },
    ],
    already,
  );
  return { memberKey: inviteKey(email), email, role: 'member', status: 'invited' };
}

/**
 * Deletes every grant `userId` got via `teamId`: library memberships and per-note
 * shares tagged with the team. Direct shares have no tag and are kept.
 */
export async function revokeTeamGrants(teamId: string, userId: string): Promise<void> {
  const byUser = (skPrefix: string) =>
    queryAll({
      IndexName: 'GSI1',
      KeyConditionExpression: 'GSI1PK = :pk AND begins_with(GSI1SK, :sk)',
      ExpressionAttributeValues: { ':pk': `USER#${userId}`, ':sk': skPrefix },
    });
  const [members, shares] = await Promise.all([byUser('VAULT#'), byUser('NOTE-SHARE#')]);
  const tagged = (i: Item) => i.sharedViaTeamId === teamId;
  await batchDelete(members.filter(tagged).map((i) => ({ PK: String(i.PK), SK: String(i.SK) })));
  await batchDelete(shares.filter(tagged).map((i) => ({ PK: String(i.PK), SK: String(i.SK) })));
}

function invitePairDeletes(email: string, teamId: string, invitedBy: string): TxItem[] {
  return [
    {
      Delete: {
        TableName: TABLE,
        Key: keys.teamInvite(email, teamId),
        ConditionExpression: 'attribute_exists(PK) AND #by = :by',
        ExpressionAttributeNames: { '#by': 'invitedBy' },
        ExpressionAttributeValues: { ':by': invitedBy },
      },
    },
    {
      Delete: {
        TableName: TABLE,
        Key: keys.teamInviteMirror(teamId, email),
        ConditionExpression: 'attribute_exists(PK)',
      },
    },
  ];
}

/** Owner removes a member (revoking their team-shared access) or cancels an invite. */
export async function removeOwnTeamMember(ownerSub: string, rawKey: string): Promise<void> {
  await ensureTeam(ownerSub);
  const target = parseTeamMemberKey(rawKey);
  if (target.email) {
    await write(
      [
        {
          Delete: {
            TableName: TABLE,
            Key: keys.teamInvite(target.email, ownerSub),
            ConditionExpression: 'attribute_exists(PK)',
          },
        },
        {
          Delete: {
            TableName: TABLE,
            Key: keys.teamInviteMirror(ownerSub, target.email),
            ConditionExpression: 'attribute_exists(PK)',
          },
        },
      ],
      notFound,
    );
    return;
  }
  const userId = target.userId as string;
  if (userId === ownerSub) throw immutable();
  await write(
    [
      {
        Delete: {
          TableName: TABLE,
          Key: keys.teamMember(ownerSub, userId),
          ConditionExpression: 'attribute_exists(PK)',
        },
      },
    ],
    notFound,
  );
  await revokeTeamGrants(ownerSub, userId);
}

/** A member leaves someone else's team (revoking everything gained via that team). */
export async function leaveTeam(teamId: string, sub: string): Promise<void> {
  if (teamId === sub) throw immutable();
  await write(
    [
      {
        Delete: {
          TableName: TABLE,
          Key: keys.teamMember(teamId, sub),
          ConditionExpression: 'attribute_exists(PK)',
        },
      },
    ],
    notFound,
  );
  await revokeTeamGrants(teamId, sub);
}

/**
 * Accept every pending team invite for this (verified) email. Each becomes a
 * TeamMember atomically with the invite's removal; membership alone grants no
 * resource access. Safe to re-run; one invite's failure never fails the caller.
 */
export async function acceptTeamInvites(sub: string, email: string): Promise<void> {
  const { Items = [] } = await ddb.send(
    new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: 'PK = :pk',
      ExpressionAttributeValues: { ':pk': `TINVITE#${email}` },
      ConsistentRead: true,
    }),
  );
  for (const inv of Items) {
    if (typeof inv.teamId !== 'string' || !inv.teamId) continue;
    const teamId = inv.teamId;
    try {
      await transact([
        {
          Put: {
            TableName: TABLE,
            Item: { ...keys.teamMember(teamId, sub), type: 'TeamMember', teamId, userId: sub },
            ConditionExpression: 'attribute_not_exists(PK)',
          },
        },
        ...invitePairDeletes(email, teamId, String(inv.invitedBy)),
      ]);
    } catch (err) {
      if (canceledAt(err, 0)) {
        // Already a member (the invite raced a sign-in): drop the stale invite.
        await transact(invitePairDeletes(email, teamId, String(inv.invitedBy))).catch(() => {});
        continue;
      }
      if (canceledAt(err, 1) || canceledAt(err, 2)) continue; // changed/cancelled since read
      console.error(`accepting team invite to ${teamId} for ${sub} failed`, err);
    }
  }
}

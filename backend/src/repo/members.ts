/**
 * M7 sharing: invite by email, list, change role, remove / leave.
 * Keys: Member VAULT#v/MEMBER#sub, Invite INVITE#email/VAULT#v plus its mirror
 * VAULT#v/INVITE#email (see db/keys.ts). Invite + mirror always change in one transaction.
 */
import { GetCommand } from '@aws-sdk/lib-dynamodb';
import {
  INVITE_KEY_PREFIX,
  type InviteReq,
  inviteKey,
  type Member,
  normalizeEmail,
  type Role,
  sortMembers,
} from '@notes/core';
import { batchGet, queryAll } from '../db/batch';
import { ddb, TABLE } from '../db/client';
import { keys } from '../db/keys';
import { canceledAt, isTxConflict, type TxItem, transact } from '../db/tx';
import { HttpError } from '../http';
import { busy } from './notes';
import { getProfile, memberPut } from './users';

type GrantRole = InviteReq['role'];
type Item = Record<string, unknown>;

/** Deliberately loose: one '@', a dot in the domain, no whitespace. Google verifies the rest. */
const EMAIL_SHAPE = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;

export function validEmail(input: unknown): string {
  const email = typeof input === 'string' ? normalizeEmail(input) : '';
  if (email.length > 254 || !EMAIL_SHAPE.test(email)) throw new HttpError(400, 'invalid_email');
  return email;
}

export function validGrantRole(input: unknown): GrantRole {
  if (input !== 'editor' && input !== 'viewer') throw new HttpError(400, 'invalid_body');
  return input;
}

/** API Gateway may hand over the path parameter still percent-encoded ('invite%3Aa%40b.c'). */
export type Target = { kind: 'user'; userId: string } | { kind: 'invite'; email: string };
export function parseMemberKey(raw: string): Target {
  let key = raw;
  try {
    key = decodeURIComponent(raw);
  } catch {
    // keep it as is; it simply won't match anything
  }
  if (key.startsWith(INVITE_KEY_PREFIX)) {
    return { kind: 'invite', email: normalizeEmail(key.slice(INVITE_KEY_PREFIX.length)) };
  }
  if (!key) throw new HttpError(404, 'member_not_found');
  return { kind: 'user', userId: key };
}

const notFound = () => new HttpError(404, 'member_not_found');
const already = () => new HttpError(409, 'already_member');
const immutable = () => new HttpError(409, 'owner_immutable');

/** transact() with the usual mapping: a TransactionConflict that outlived the retries is 503. */
async function write(items: TxItem[], onCondition: () => Error | Promise<Error>): Promise<void> {
  try {
    await transact(items);
  } catch (err) {
    if (items.some((_, i) => canceledAt(err, i))) throw await onCondition();
    if (isTxConflict(err)) throw busy();
    throw err;
  }
}

async function getItem(key: { PK: string; SK: string }): Promise<Item | undefined> {
  const res = await ddb.send(new GetCommand({ TableName: TABLE, Key: key, ConsistentRead: true }));
  return res?.Item;
}

async function vaultMeta(v: string): Promise<{ name: string; ownerId: string }> {
  const meta = await getItem(keys.vault(v));
  // A vault being deleted takes no new members or invites.
  if (!meta || meta.deleting !== undefined) throw new HttpError(404, 'not_found');
  return { name: String(meta.name), ownerId: String(meta.ownerId) };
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

const activeMember = (
  userId: string,
  role: Role,
  profile: { email?: unknown; name?: unknown } | undefined,
): Member => ({
  memberKey: userId,
  userId,
  email: String(profile?.email ?? ''),
  ...(profile?.name ? { name: String(profile.name) } : {}),
  role,
  status: 'active',
});

const invitedMember = (email: string, role: Role): Member => ({
  memberKey: inviteKey(email),
  email,
  role,
  status: 'invited',
});

export async function inviteMember(v: string, sub: string, req: Item): Promise<Member> {
  const email = validEmail(req.email);
  const role = validGrantRole(req.role);
  const meta = await vaultMeta(v);

  // The owner (and the caller) is already in: there is nothing to invite.
  for (const id of new Set([sub, meta.ownerId])) {
    if ((await getProfile(id))?.email === email) throw already();
  }

  const now = new Date().toISOString();
  const matches = await usersByEmail(email);
  if (matches.length) {
    const added: Member[] = [];
    for (const u of matches) {
      const userId = String(u.id);
      if (userId === meta.ownerId) continue;
      const put = memberPut(v, meta.name, userId, role);
      try {
        await write(
          [
            {
              Put: {
                ...put.Put,
                Item: { ...put.Put.Item, email, name: u.name, status: 'active', createdAt: now },
                ConditionExpression: 'attribute_not_exists(PK)',
              },
            },
          ],
          already,
        );
        added.push(activeMember(userId, role, u));
      } catch (err) {
        if (err instanceof HttpError && err.error === 'already_member') continue;
        throw err;
      }
    }
    const [first] = added;
    if (!first) throw already();
    return first;
  }

  const common = { vaultId: v, email, role, invitedBy: sub, createdAt: now };
  await write(
    [
      {
        Put: {
          TableName: TABLE,
          Item: { ...keys.invite(email, v), type: 'Invite', vaultName: meta.name, ...common },
          ConditionExpression: 'attribute_not_exists(PK)',
        },
      },
      {
        Put: {
          TableName: TABLE,
          Item: { ...keys.inviteMirror(v, email), type: 'InviteMirror', ...common },
          ConditionExpression: 'attribute_not_exists(PK)',
        },
      },
    ],
    already,
  );
  return invitedMember(email, role);
}

export async function listMembers(v: string): Promise<Member[]> {
  const prefix = (sk: string) =>
    queryAll({
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
      ExpressionAttributeValues: { ':pk': `VAULT#${v}`, ':sk': sk },
    });
  const [members, invites] = await Promise.all([prefix('MEMBER#'), prefix('INVITE#')]);
  // Members made by bootstrapUser / acceptInvites carry no email or name: read the profiles.
  const profiles = new Map(
    (await batchGet(members.map((m) => keys.user(String(m.userId))))).map((p) => [String(p.id), p]),
  );
  return sortMembers([
    ...members.map((m) => {
      const userId = String(m.userId);
      return activeMember(userId, m.role as Role, profiles.get(userId) ?? m);
    }),
    ...invites.map((i) => invitedMember(String(i.email), i.role as Role)),
  ]);
}

export async function changeRole(v: string, rawKey: string, req: Item): Promise<Member> {
  const role = validGrantRole(req.role);
  const target = parseMemberKey(rawKey);
  const setRole = (Key: { PK: string; SK: string }, extra = ''): TxItem => ({
    Update: {
      TableName: TABLE,
      Key,
      UpdateExpression: 'SET #role = :role',
      ConditionExpression: `attribute_exists(PK)${extra}`,
      ExpressionAttributeNames: { '#role': 'role' },
      ExpressionAttributeValues: { ':role': role, ...(extra ? { ':owner': 'owner' } : {}) },
    },
  });

  if (target.kind === 'invite') {
    const { email } = target;
    await write([setRole(keys.invite(email, v)), setRole(keys.inviteMirror(v, email))], notFound);
    return invitedMember(email, role);
  }

  const { PK, SK } = keys.member(v, target.userId);
  const current = await getItem({ PK, SK });
  if (!current) throw notFound();
  if (current.role === 'owner') throw immutable();
  // The GSI1 projection carries role, so listVaults sees the change too.
  await write([setRole({ PK, SK }, ' AND #role <> :owner')], async () =>
    (await getItem({ PK, SK })) ? immutable() : notFound(),
  );
  const profile = await getProfile(target.userId);
  return activeMember(target.userId, role, profile ?? current);
}

/** Owner removes anyone but themself; any other member may remove only themself (leave). */
export async function removeMember(
  v: string,
  sub: string,
  callerRole: Role,
  rawKey: string,
): Promise<void> {
  const target = parseMemberKey(rawKey);
  const self = target.kind === 'user' && target.userId === sub;
  if (callerRole !== 'owner' && !self) throw new HttpError(403, 'forbidden');

  if (target.kind === 'invite') {
    const del = (Key: { PK: string; SK: string }): TxItem => ({
      Delete: { TableName: TABLE, Key, ConditionExpression: 'attribute_exists(PK)' },
    });
    await write(
      [del(keys.invite(target.email, v)), del(keys.inviteMirror(v, target.email))],
      notFound,
    );
    return;
  }

  if (self && callerRole === 'owner') throw immutable();
  const { PK, SK } = keys.member(v, target.userId);
  const current = await getItem({ PK, SK });
  if (!current) throw notFound();
  if (current.role === 'owner') throw immutable();
  await write(
    [
      {
        Delete: {
          TableName: TABLE,
          Key: { PK, SK },
          ConditionExpression: 'attribute_exists(PK) AND #role <> :owner',
          ExpressionAttributeNames: { '#role': 'role' },
          ExpressionAttributeValues: { ':owner': 'owner' },
        },
      },
    ],
    async () => ((await getItem({ PK, SK })) ? immutable() : notFound()),
  );
}

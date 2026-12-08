/**
 * Claude (MCP) connections: one item per Cognito sign-in of the MCP client, keyed by the
 * access token's `origin_jti` (constant across refreshes, new on every sign-in). A connection
 * starts 'pending' the first time its token calls a tool; the user approves or revokes it in
 * Notes (handlers/mcpConnections.ts). Only approved connections may use the tools
 * (mcp/connections.ts).
 *
 * The table has no `<`/`>` conditions in our vocabulary (and the TTL can lag by days), so time
 * checks are made in code after a consistent Get, and the writes are conditional on the status
 * (and createdAt) that was read.
 */
import { GetCommand, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { batchDelete, queryAll } from '../db/batch';
import { ddb, TABLE } from '../db/client';
import { keys, TTL_ATTR } from '../db/keys';
import { HttpError } from '../http';

export type McpConnectionStatus = 'pending' | 'approved' | 'revoked';

/** What the API returns for a connection. */
export type McpConnection = {
  id: string;
  status: McpConnectionStatus;
  createdAt: string;
  approvedAt?: string;
  revokedAt?: string;
  lastUsedAt?: string;
};

type ConnItem = McpConnection & { userId: string; expiresAt?: number };

/** A pending connection can be approved for this long after it was (re-)created. */
export const PENDING_TTL_SECONDS = 24 * 60 * 60;
/**
 * Approved: kept until no token can carry its origin_jti any more (sign-in + 30 d refresh
 * validity + 1 h access token, and sign-in <= createdAt). Revoked: kept as long after the
 * revocation, so a still-valid token keeps being refused instead of starting a new pending one.
 */
export const KEEP_SECONDS = 31 * 24 * 60 * 60;
/** Live pending connections per user; more are refused until some are approved or revoked. */
export const MAX_PENDING = 10;
/** lastUsedAt is written at most this often per connection. */
export const TOUCH_INTERVAL_MS = 5 * 60 * 1000;

/** origin_jti values are UUIDs; anything else cannot be one of ours. */
const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

const sec = (d: Date) => Math.floor(d.getTime() / 1000);
const isConditional = (err: unknown) =>
  (err as { name?: string })?.name === 'ConditionalCheckFailedException';

const notFound = () => new HttpError(404, 'connection_not_found');

function toPublic(i: ConnItem): McpConnection {
  return {
    id: i.id,
    status: i.status,
    createdAt: i.createdAt,
    ...(i.approvedAt ? { approvedAt: i.approvedAt } : {}),
    ...(i.revokedAt ? { revokedAt: i.revokedAt } : {}),
    ...(i.lastUsedAt ? { lastUsedAt: i.lastUsedAt } : {}),
  };
}

/** A pending connection older than PENDING_TTL_SECONDS (its TTL may not have run yet). */
export function pendingExpired(c: Pick<McpConnection, 'status' | 'createdAt'>, now: Date): boolean {
  return (
    c.status === 'pending' && Date.parse(c.createdAt) + PENDING_TTL_SECONDS * 1000 <= now.getTime()
  );
}

/**
 * An approved or revoked item past its TTL but not yet removed by DynamoDB: treated as gone.
 * (A pending one past its window is reported as expired instead, see pendingExpired.)
 */
const ttlPassed = (i: ConnItem, now: Date) =>
  i.status !== 'pending' && typeof i.expiresAt === 'number' && i.expiresAt <= sec(now);

export async function getConnection(sub: string, id: string): Promise<ConnItem | undefined> {
  if (!ID_RE.test(id)) return undefined;
  const res = await ddb.send(
    new GetCommand({ TableName: TABLE, Key: keys.mcpConn(sub, id), ConsistentRead: true }),
  );
  return res?.Item as ConnItem | undefined;
}

async function allItems(sub: string): Promise<ConnItem[]> {
  return (await queryAll({
    KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
    ExpressionAttributeValues: { ':pk': `USER#${sub}`, ':sk': keys.mcpConnPrefix },
    ConsistentRead: true,
  })) as ConnItem[];
}

/** The user's connections: pending first, then newest first. Expired pending ones are hidden. */
export async function listConnections(sub: string, now = new Date()): Promise<McpConnection[]> {
  const live = (await allItems(sub)).filter((i) => !ttlPassed(i, now) && !pendingExpired(i, now));
  const rank = (c: ConnItem) => (c.status === 'pending' ? 0 : 1);
  return live
    .sort((a, b) => rank(a) - rank(b) || b.createdAt.localeCompare(a.createdAt))
    .map(toPublic);
}

async function livePendingCount(sub: string, except: string, now: Date): Promise<number> {
  return (await allItems(sub)).filter(
    (i) => i.id !== except && i.status === 'pending' && !pendingExpired(i, now),
  ).length;
}

export type EnsureResult =
  | { ok: true; item: McpConnection }
  | { ok: false; reason: 'too_many' | 'not_pending' };

/**
 * Makes sure an unapproved connection `id` is pending and approvable: creates it, or re-arms an
 * expired pending one (createdAt = now). Refused when the user already has MAX_PENDING live
 * pending connections. A connection that is approved or revoked meanwhile is left as is
 * ('not_pending'; the caller re-reads it).
 */
export async function ensurePending(sub: string, id: string, now: Date): Promise<EnsureResult> {
  const cur = await getConnection(sub, id);
  if (cur && cur.status !== 'pending') return { ok: false, reason: 'not_pending' };
  if (cur && !pendingExpired(cur, now)) return { ok: true, item: toPublic(cur) };
  if ((await livePendingCount(sub, id, now)) >= MAX_PENDING) {
    return { ok: false, reason: 'too_many' };
  }
  const createdAt = now.toISOString();
  const expiresAt = sec(now) + PENDING_TTL_SECONDS;
  try {
    if (cur) {
      await ddb.send(
        new UpdateCommand({
          TableName: TABLE,
          Key: keys.mcpConn(sub, id),
          UpdateExpression: 'SET createdAt = :now, #ttl = :exp',
          ConditionExpression: '#s = :pending AND createdAt = :old',
          ExpressionAttributeNames: { '#s': 'status', '#ttl': TTL_ATTR },
          ExpressionAttributeValues: {
            ':now': createdAt,
            ':exp': expiresAt,
            ':pending': 'pending',
            ':old': cur.createdAt,
          },
        }),
      );
    } else {
      await ddb.send(
        new PutCommand({
          TableName: TABLE,
          Item: {
            ...keys.mcpConn(sub, id),
            type: 'McpConn',
            id,
            userId: sub,
            status: 'pending',
            createdAt,
            [TTL_ATTR]: expiresAt,
          },
          ConditionExpression: 'attribute_not_exists(PK)',
        }),
      );
    }
  } catch (err) {
    if (!isConditional(err)) throw err;
    // Another request created, re-armed, approved or revoked it meanwhile.
    const now2 = await getConnection(sub, id);
    if (now2?.status === 'pending') return { ok: true, item: toPublic(now2) };
    return { ok: false, reason: 'not_pending' };
  }
  return { ok: true, item: { id, status: 'pending', createdAt } };
}

/** Records use of an approved connection; never creates an item. */
export async function touch(sub: string, id: string, now: Date): Promise<void> {
  try {
    await ddb.send(
      new UpdateCommand({
        TableName: TABLE,
        Key: keys.mcpConn(sub, id),
        UpdateExpression: 'SET lastUsedAt = :now',
        ConditionExpression: '#s = :approved',
        ExpressionAttributeNames: { '#s': 'status' },
        ExpressionAttributeValues: { ':now': now.toISOString(), ':approved': 'approved' },
      }),
    );
  } catch (err) {
    if (!isConditional(err)) throw err;
  }
}

async function transition(
  sub: string,
  cur: ConnItem,
  set: Record<string, unknown>,
): Promise<McpConnection> {
  const names: Record<string, string> = { '#s': 'status' };
  const values: Record<string, unknown> = { ':from': cur.status, ':created': cur.createdAt };
  const parts = Object.entries(set).map(([k, v], i) => {
    names[`#a${i}`] = k;
    values[`:v${i}`] = v;
    return `#a${i} = :v${i}`;
  });
  try {
    await ddb.send(
      new UpdateCommand({
        TableName: TABLE,
        Key: keys.mcpConn(sub, cur.id),
        UpdateExpression: `SET ${parts.join(', ')}`,
        ConditionExpression: '#s = :from AND createdAt = :created',
        ExpressionAttributeNames: names,
        ExpressionAttributeValues: values,
      }),
    );
  } catch (err) {
    if (isConditional(err)) throw new HttpError(409, 'connection_state');
    throw err;
  }
  return toPublic({ ...cur, ...set } as ConnItem);
}

/** pending -> approved. 409 connection_expired once the pending window has passed. */
export async function approve(sub: string, id: string, now = new Date()): Promise<McpConnection> {
  const cur = await getConnection(sub, id);
  if (!cur || ttlPassed(cur, now)) throw notFound();
  if (cur.status !== 'pending') throw new HttpError(409, 'connection_state');
  if (pendingExpired(cur, now)) throw new HttpError(409, 'connection_expired');
  return transition(sub, cur, {
    status: 'approved',
    approvedAt: now.toISOString(),
    [TTL_ATTR]: sec(new Date(cur.createdAt)) + KEEP_SECONDS,
  });
}

/** pending | approved -> revoked. */
export async function revoke(sub: string, id: string, now = new Date()): Promise<McpConnection> {
  const cur = await getConnection(sub, id);
  if (!cur || ttlPassed(cur, now)) throw notFound();
  if (cur.status === 'revoked') throw new HttpError(409, 'connection_state');
  return transition(sub, cur, {
    status: 'revoked',
    revokedAt: now.toISOString(),
    [TTL_ATTR]: sec(now) + KEEP_SECONDS,
  });
}

/** Account deletion: every connection of the user. */
export async function deleteAllConnections(sub: string): Promise<void> {
  const items = (await allItems(sub)) as (ConnItem & { PK: string; SK: string })[];
  await batchDelete(items.map((i) => ({ PK: i.PK, SK: i.SK })));
}

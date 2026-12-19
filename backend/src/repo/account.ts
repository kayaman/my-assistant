/**
 * Account deletion (DELETE /api/me, packages/core/src/api.ts "Account deletion").
 *
 * The request (MeFn, `deleteAccount`) does only what must be visible at once, then hands the
 * rest to an asynchronous, retried worker so a failure half way is finished without the client:
 *
 *   0. The caller must use an access token with a username (http.ts accessTokenClaims).
 *   1. confirm must equal the email on the profile (or, on a retry, on the tombstone).
 *   2. PROFILE (and with it the EMAIL# GSI entry) is swapped for a tombstone
 *      { status: 'pending', email, username, requestedAt } in one transaction. It has no
 *      expiresAt, so a pending deletion never expires. From here on GET /api/me cannot
 *      re-create the account and every other route answers 401 'account_deleted'.
 *   3. META of each vault the user owns (per GSI1) is marked `deleting` (write guards and the
 *      indexer stop touching it); these ids are the response's `deletedVaults`.
 *   4. PurgeFn is invoked asynchronously with { kind: 'account', sub }. A repeated DELETE while
 *      the tombstone is pending repeats 2-4; once it is 'done' DELETE is a no-op.
 *
 * The worker (PurgeFn, `runAccountDeletion`) is idempotent; Lambda retries a failed event and
 * then parks it in PurgeFailures (alarmed). Each pass:
 *
 *   a. Each owned vault: META marked `deleting` (if not yet), every other member and pending
 *      invite removed so the vault leaves their /me, the vault purge invoked, and the owner's
 *      own Member item last (so a retry still finds the vault through GSI1).
 *   b. Memberships in other people's vaults and invites addressed to the user's email go, and
 *      so do the user's Claude (MCP) connections (USER#sub / MCPCONN#).
 *   c. Cognito (until `cognitoDeletedAt` is recorded): global sign-out (revokes refresh tokens),
 *      then the user is deleted. UserNotFound is success only once an earlier sign-out was
 *      recorded (`cognitoSignedOutAt`); before that it is an error that keeps the tombstone
 *      pending, so a wrong username can never report success with the Cognito user alive.
 *   d. Pass 1 schedules pass 2 on the delayed queue, because GSI1 is eventually consistent: a
 *      vault or membership written just before the deletion may be missing from the first
 *      query. Pass 2 repeats a-c and only then marks the tombstone 'done' with expiresAt
 *      (+2 h, outliving every access token issued before the Cognito user was deleted).
 */
import {
  AdminDeleteUserCommand,
  AdminGetUserCommand,
  AdminUserGlobalSignOutCommand,
  CognitoIdentityProviderClient,
} from '@aws-sdk/client-cognito-identity-provider';
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { DeleteCommand, GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { type DeleteAccountRes, normalizeEmail } from '@notes/core';
import { batchDelete, queryAll } from '../db/batch';
import { ddb, TABLE } from '../db/client';
import { type Key, keys } from '../db/keys';
import { type TxItem, transact } from '../db/tx';
import { HttpError } from '../http';
import { deleteAllConnections } from './mcpConnections';
import { type AccountEvent, sendDelayed } from './purgeEvents';
import { revokeTeamGrants } from './teams';

export const cognito = new CognitoIdentityProviderClient({});
export const lambda = new LambdaClient({});

/** A done tombstone outlives every access token issued before the deletion (1 h) with margin. */
export const TOMBSTONE_TTL_SECONDS = 2 * 60 * 60;
/** Delay before the worker's second pass; GSI1 normally catches up within a second. */
export const GSI_SETTLE_SECONDS = 60;

type Item = Record<string, unknown>;

async function getItem(key: Key): Promise<Item | undefined> {
  const res = await ddb.send(new GetCommand({ TableName: TABLE, Key: key, ConsistentRead: true }));
  return res?.Item;
}

const isNotFound = (err: unknown) => (err as { name?: string })?.name === 'UserNotFoundException';

/** A tombstone whose deletion has finished (legacy tombstones have no status but a TTL). */
const isDone = (tomb: Item) =>
  tomb.status === 'done' || (tomb.status === undefined && tomb.expiresAt !== undefined);

/** The email the user must type: profile, else tombstone (retry), else Cognito (no profile yet). */
async function accountEmail(username: string, profile?: Item, tomb?: Item): Promise<string> {
  const stored = profile?.email ?? tomb?.email;
  if (typeof stored === 'string') return stored;
  try {
    const { UserAttributes = [] } = await cognito.send(
      new AdminGetUserCommand({ UserPoolId: process.env.USER_POOL_ID, Username: username }),
    );
    return UserAttributes.find((a) => a.Name === 'email')?.Value ?? '';
  } catch (err) {
    if (isNotFound(err)) return '';
    throw err;
  }
}

/** Unconditional deletes of invite + mirror pairs, one transaction per 50 pairs. */
async function deleteInvitePairs(pairs: { email: string; vaultId: string }[]): Promise<void> {
  const del = (Key: Key): TxItem => ({ Delete: { TableName: TABLE, Key } });
  for (let i = 0; i < pairs.length; i += 50) {
    await transact(
      pairs
        .slice(i, i + 50)
        .flatMap((p) => [
          del(keys.invite(p.email, p.vaultId)),
          del(keys.inviteMirror(p.vaultId, p.email)),
        ]),
    );
  }
}

/**
 * Marks META deleting (`deleting` ISO time, `deletingAt` epoch ms; a retry keeps the first
 * mark, which starts the purge's wait for late uploads); false when it is gone already or
 * belongs to someone else.
 */
async function markDeleting(v: string, sub: string): Promise<boolean> {
  const now = Date.now();
  try {
    await ddb.send(
      new UpdateCommand({
        TableName: TABLE,
        Key: keys.vault(v),
        UpdateExpression:
          'SET #deleting = if_not_exists(#deleting, :now), ' +
          '#deletingAt = if_not_exists(#deletingAt, :nowMs)',
        ConditionExpression: 'attribute_exists(PK) AND #ownerId = :sub',
        ExpressionAttributeNames: {
          '#deleting': 'deleting',
          '#deletingAt': 'deletingAt',
          '#ownerId': 'ownerId',
        },
        ExpressionAttributeValues: {
          ':now': new Date(now).toISOString(),
          ':nowMs': now,
          ':sub': sub,
        },
      }),
    );
    return true;
  } catch (err) {
    if ((err as { name?: string })?.name === 'ConditionalCheckFailedException') return false;
    throw err;
  }
}

/** Async invocation of PurgeFn (Lambda retries and the on-failure queue take over). */
async function invokeAsync(FunctionName: string, payload: unknown): Promise<void> {
  await lambda.send(
    new InvokeCommand({
      FunctionName,
      InvocationType: 'Event',
      Payload: Buffer.from(JSON.stringify(payload)),
    }),
  );
}

/** The user's memberships (GSI1 USER#sub / VAULT#v; eventually consistent). */
function memberships(sub: string): Promise<Item[]> {
  return queryAll({
    IndexName: 'GSI1',
    KeyConditionExpression: 'GSI1PK = :pk AND begins_with(GSI1SK, :sk)',
    ExpressionAttributeValues: { ':pk': `USER#${sub}`, ':sk': 'VAULT#' },
  });
}

async function deleteOwnedVault(v: string, sub: string, purgeFn: string): Promise<boolean> {
  if (!(await markDeleting(v, sub))) return false;
  const [members, invites] = await Promise.all(
    ['MEMBER#', 'INVITE#'].map((sk) =>
      queryAll({
        KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
        ExpressionAttributeValues: { ':pk': `VAULT#${v}`, ':sk': sk },
        ConsistentRead: true,
      }),
    ) as [Promise<Item[]>, Promise<Item[]>],
  );
  await deleteInvitePairs(invites.map((i) => ({ email: String(i.email), vaultId: v })));
  await batchDelete(
    members.filter((m) => m.userId !== sub).map((m) => ({ PK: String(m.PK), SK: String(m.SK) })),
  );
  await invokeAsync(purgeFn, { vaultId: v });
  const { PK, SK } = keys.member(v, sub);
  await ddb.send(new DeleteCommand({ TableName: TABLE, Key: { PK, SK } }));
  return true;
}

/**
 * Runs a Cognito call; UserNotFoundException counts as success only when `goneIsDone`, i.e.
 * the user is known to have existed under this username (an earlier sign-out succeeded).
 * Otherwise it is an error: the username may be wrong and the user alive, so the deletion
 * stays pending and the event is retried, then parked in PurgeFailures (alarmed).
 */
async function cognitoCall(p: Promise<unknown>, goneIsDone: boolean, username: string) {
  try {
    await p;
  } catch (err) {
    if (!isNotFound(err)) throw err;
    if (!goneIsDone) {
      throw new Error(`Cognito user ${username} not found; the deletion stays pending`, {
        cause: err,
      });
    }
  }
}

async function setOnTombstone(sub: string, values: Record<string, unknown>): Promise<void> {
  const names = Object.keys(values);
  await ddb.send(
    new UpdateCommand({
      TableName: TABLE,
      Key: keys.tombstone(sub),
      UpdateExpression: `SET ${names.map((n) => `#${n} = :${n}`).join(', ')}`,
      ConditionExpression: 'attribute_exists(PK)',
      ExpressionAttributeNames: Object.fromEntries(names.map((n) => [`#${n}`, n])),
      ExpressionAttributeValues: Object.fromEntries(names.map((n) => [`:${n}`, values[n]])),
    }),
  );
}

async function deleteCognitoUser(sub: string, tomb: Item): Promise<void> {
  if (tomb.cognitoDeletedAt !== undefined) return;
  const username = typeof tomb.username === 'string' ? tomb.username : '';
  if (!username) throw new Error(`tombstone of ${sub} has no username`);
  const input = { UserPoolId: process.env.USER_POOL_ID, Username: username };
  // An earlier attempt's sign-out proves the user existed under this username: if it is gone
  // now, that attempt (or its delete) got through and only the bookkeeping failed.
  const reachedBefore = tomb.cognitoSignedOutAt !== undefined;
  await cognitoCall(
    cognito.send(new AdminUserGlobalSignOutCommand(input)),
    reachedBefore,
    username,
  );
  if (!reachedBefore) await setOnTombstone(sub, { cognitoSignedOutAt: new Date().toISOString() });
  await cognitoCall(cognito.send(new AdminDeleteUserCommand(input)), true, username);
  await setOnTombstone(sub, { cognitoDeletedAt: new Date().toISOString() });
}

export async function deleteAccount(
  sub: string,
  username: string,
  req: Record<string, unknown>,
): Promise<DeleteAccountRes> {
  if (typeof req.confirm !== 'string') throw new HttpError(400, 'invalid_body');
  const [profile, tomb] = await Promise.all([
    getItem(keys.user(sub)),
    getItem(keys.tombstone(sub)),
  ]);
  const email = normalizeEmail(await accountEmail(username, profile, tomb));
  if (!email || normalizeEmail(req.confirm) !== email) {
    throw new HttpError(400, 'confirm_mismatch');
  }
  // Finished already: nothing left to do (and nothing to re-arm).
  if (tomb && isDone(tomb)) return { deletedVaults: [] };

  // 2. Tombstone, pending and without a TTL. A retry keeps requestedAt and any progress marks.
  await transact([
    {
      Update: {
        TableName: TABLE,
        Key: keys.tombstone(sub),
        UpdateExpression:
          'SET #type = :type, #id = :id, #email = :email, #username = :username, ' +
          '#status = :pending, #requestedAt = if_not_exists(#requestedAt, :now)',
        ExpressionAttributeNames: {
          '#type': 'type',
          '#id': 'id',
          '#email': 'email',
          '#username': 'username',
          '#status': 'status',
          '#requestedAt': 'requestedAt',
        },
        ExpressionAttributeValues: {
          ':type': 'Tombstone',
          ':id': sub,
          ':email': email,
          ':username': username,
          ':pending': 'pending',
          ':now': new Date().toISOString(),
        },
      },
    },
    { Delete: { TableName: TABLE, Key: keys.user(sub) } },
  ]);

  // 3. Owned vaults stop accepting writes now; the worker does the rest.
  const deletedVaults: string[] = [];
  for (const m of await memberships(sub)) {
    const v = String(m.vaultId);
    if (m.role === 'owner' && (await markDeleting(v, sub))) deletedVaults.push(v);
  }

  // 4. Hand off. A failure here is a 500; the tombstone stays pending and a retry re-arms.
  const FunctionName = process.env.PURGE_FUNCTION_NAME;
  if (!FunctionName) throw new Error('PURGE_FUNCTION_NAME is not set');
  const event: AccountEvent = { kind: 'account', sub };
  await invokeAsync(FunctionName, event);
  return { deletedVaults };
}

export type AccountResult = {
  sub: string;
  pass: number;
  done: boolean;
  skipped?: 'no_tombstone' | 'already_done';
};

/**
 * The worker: one pass of steps a-d (see the top of this file). `purgeFn` is PurgeFn itself,
 * which purges each owned vault. Throws on any failure so the event is retried.
 */
export async function runAccountDeletion(
  ev: AccountEvent,
  purgeFn: string,
): Promise<AccountResult> {
  const { sub } = ev;
  const pass = ev.pass ?? 1;
  const tomb = await getItem(keys.tombstone(sub));
  if (!tomb) {
    console.error(`account deletion of ${sub} refused: no tombstone`);
    return { sub, pass, done: false, skipped: 'no_tombstone' };
  }
  if (isDone(tomb)) return { sub, pass, done: true, skipped: 'already_done' };
  const email = normalizeEmail(String(tomb.email ?? ''));

  // a + b. Memberships, owned vaults first.
  const leave: Key[] = [];
  for (const m of await memberships(sub)) {
    const v = String(m.vaultId);
    if (m.role !== 'owner' || !(await deleteOwnedVault(v, sub, purgeFn))) {
      leave.push(keys.member(v, sub));
    }
  }
  await batchDelete(leave.map(({ PK, SK }) => ({ PK, SK })));
  if (email) {
    const invites = await queryAll({
      KeyConditionExpression: 'PK = :pk',
      ExpressionAttributeValues: { ':pk': `INVITE#${email}` },
      ConsistentRead: true,
    });
    await deleteInvitePairs(invites.map((i) => ({ email, vaultId: String(i.vaultId) })));
  }
  // Teams: leave others' teams (revoking team-shared grants), delete the owned team
  // partition (META, members, invite mirrors + primaries), drop team invites addressed
  // to the user's email, and every per-note share granted to the user.
  const teamRows = await queryAll({
    IndexName: 'GSI1',
    KeyConditionExpression: 'GSI1PK = :pk AND begins_with(GSI1SK, :sk)',
    ExpressionAttributeValues: { ':pk': `USER#${sub}`, ':sk': 'TEAM#' },
  });
  for (const r of teamRows) {
    const teamId = String(r.teamId);
    if (teamId !== sub) await revokeTeamGrants(teamId, sub);
  }
  await batchDelete(teamRows.map((r) => ({ PK: String(r.PK), SK: String(r.SK) })));
  const ownedTeam = await queryAll({
    KeyConditionExpression: 'PK = :pk',
    ExpressionAttributeValues: { ':pk': `TEAM#${sub}` },
  });
  const ownedInvitePrimaries = ownedTeam
    .filter((i) => String(i.SK).startsWith('INVITE#'))
    .map((i) => keys.teamInvite(String(i.email), sub));
  await batchDelete([
    ...ownedTeam.map((i) => ({ PK: String(i.PK), SK: String(i.SK) })),
    ...ownedInvitePrimaries,
  ]);
  if (email) {
    const teamInvites = await queryAll({
      KeyConditionExpression: 'PK = :pk',
      ExpressionAttributeValues: { ':pk': `TINVITE#${email}` },
      ConsistentRead: true,
    });
    await batchDelete([
      ...teamInvites.map((i) => ({ PK: String(i.PK), SK: String(i.SK) })),
      ...teamInvites.map((i) => keys.teamInviteMirror(String(i.teamId), email)),
    ]);
  }
  const myShares = await queryAll({
    IndexName: 'GSI1',
    KeyConditionExpression: 'GSI1PK = :pk AND begins_with(GSI1SK, :sk)',
    ExpressionAttributeValues: { ':pk': `USER#${sub}`, ':sk': 'NOTE-SHARE#' },
  });
  await batchDelete(myShares.map((i) => ({ PK: String(i.PK), SK: String(i.SK) })));

  // Claude (MCP) connections; pass 2 catches one stored by a tool call racing pass 1.
  await deleteAllConnections(sub);

  // c. Cognito.
  await deleteCognitoUser(sub, tomb);

  // d. Second pass later, or done.
  if (pass < 2) {
    await sendDelayed({ kind: 'account', sub, pass: 2 }, GSI_SETTLE_SECONDS);
    console.info(`account deletion of ${sub}: pass ${pass} done, pass 2 scheduled`);
    return { sub, pass, done: false };
  }
  const now = new Date();
  await setOnTombstone(sub, {
    status: 'done',
    doneAt: now.toISOString(),
    expiresAt: Math.floor(now.getTime() / 1000) + TOMBSTONE_TTL_SECONDS,
  });
  console.info(`account deletion of ${sub}: done`);
  return { sub, pass, done: true };
}

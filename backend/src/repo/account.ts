/**
 * Account deletion (DELETE /api/me, packages/core/src/api.ts "Account deletion").
 *
 * Every step is idempotent and tolerant of items that are already gone, so a call that failed
 * half way is finished by calling again (the access token stays valid for up to an hour, and
 * DELETE /api/me is the one route that keeps working after the tombstone is written):
 *
 *   1. confirm must equal the email on the profile (or, on a retry, on the tombstone).
 *   2. PROFILE (and with it the EMAIL# GSI entry) is swapped for a tombstone in one
 *      transaction. From here on GET /api/me cannot re-create the account and every other
 *      route answers 401 'account_deleted'.
 *   3. Each vault the user owns: META is marked `deleting` (write guards and the indexer stop
 *      touching it), every other member and pending invite is removed so the vault leaves their
 *      /me at once, the async purge is invoked, and the owner's own Member item goes last (so a
 *      retry still finds the vault through GSI1 if anything before it failed).
 *   4. Memberships in other people's vaults and invites addressed to the user's email go.
 *   5. Cognito: global sign-out (revokes refresh tokens), then the user is deleted.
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

export const cognito = new CognitoIdentityProviderClient({});
export const lambda = new LambdaClient({});

/** Tombstones outlive every access token issued before the deletion (1 h) with margin. */
export const TOMBSTONE_TTL_SECONDS = 2 * 60 * 60;

type Item = Record<string, unknown>;

async function getItem(key: Key): Promise<Item | undefined> {
  const res = await ddb.send(new GetCommand({ TableName: TABLE, Key: key, ConsistentRead: true }));
  return res?.Item;
}

const isNotFound = (err: unknown) => (err as { name?: string })?.name === 'UserNotFoundException';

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

/** Marks META deleting; false when it is gone already or belongs to someone else. */
async function markDeleting(v: string, sub: string): Promise<boolean> {
  try {
    await ddb.send(
      new UpdateCommand({
        TableName: TABLE,
        Key: keys.vault(v),
        UpdateExpression: 'SET #deleting = :now',
        ConditionExpression: 'attribute_exists(PK) AND #ownerId = :sub',
        ExpressionAttributeNames: { '#deleting': 'deleting', '#ownerId': 'ownerId' },
        ExpressionAttributeValues: { ':now': new Date().toISOString(), ':sub': sub },
      }),
    );
    return true;
  } catch (err) {
    if ((err as { name?: string })?.name === 'ConditionalCheckFailedException') return false;
    throw err;
  }
}

/** Hands one vault to PurgeFn (async; Lambda retries and the on-failure queue take over). */
export async function invokePurge(vaultId: string): Promise<void> {
  const FunctionName = process.env.PURGE_FUNCTION_NAME;
  if (!FunctionName) throw new Error('PURGE_FUNCTION_NAME is not set');
  await lambda.send(
    new InvokeCommand({
      FunctionName,
      InvocationType: 'Event',
      Payload: Buffer.from(JSON.stringify({ vaultId })),
    }),
  );
}

async function deleteOwnedVault(v: string, sub: string): Promise<boolean> {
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
  await invokePurge(v);
  const { PK, SK } = keys.member(v, sub);
  await ddb.send(new DeleteCommand({ TableName: TABLE, Key: { PK, SK } }));
  return true;
}

async function ignoreNotFound(p: Promise<unknown>): Promise<void> {
  try {
    await p;
  } catch (err) {
    if (!isNotFound(err)) throw err;
  }
}

async function deleteCognitoUser(username: string): Promise<void> {
  const input = { UserPoolId: process.env.USER_POOL_ID, Username: username };
  await ignoreNotFound(cognito.send(new AdminUserGlobalSignOutCommand(input)));
  await ignoreNotFound(cognito.send(new AdminDeleteUserCommand(input)));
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

  // 2. Tombstone. Unconditional: a retry just pushes expiresAt a little further out.
  const now = new Date();
  await transact([
    {
      Put: {
        TableName: TABLE,
        Item: {
          ...keys.tombstone(sub),
          type: 'Tombstone',
          id: sub,
          email,
          username,
          deletedAt: String(tomb?.deletedAt ?? now.toISOString()),
          expiresAt: Math.floor(now.getTime() / 1000) + TOMBSTONE_TTL_SECONDS,
        },
      },
    },
    { Delete: { TableName: TABLE, Key: keys.user(sub) } },
  ]);

  // 3 + 4. Memberships (GSI1 USER#sub / VAULT#v), owned vaults first.
  const memberships = await queryAll({
    IndexName: 'GSI1',
    KeyConditionExpression: 'GSI1PK = :pk AND begins_with(GSI1SK, :sk)',
    ExpressionAttributeValues: { ':pk': `USER#${sub}`, ':sk': 'VAULT#' },
  });
  const deletedVaults: string[] = [];
  const leave: Key[] = [];
  for (const m of memberships) {
    const v = String(m.vaultId);
    if (m.role === 'owner' && (await deleteOwnedVault(v, sub))) deletedVaults.push(v);
    else leave.push(keys.member(v, sub));
  }
  await batchDelete(leave.map(({ PK, SK }) => ({ PK, SK })));

  const invites = await queryAll({
    KeyConditionExpression: 'PK = :pk',
    ExpressionAttributeValues: { ':pk': `INVITE#${email}` },
    ConsistentRead: true,
  });
  await deleteInvitePairs(invites.map((i) => ({ email, vaultId: String(i.vaultId) })));

  // 5. Cognito last: everything above can be retried with the same access token meanwhile.
  await deleteCognitoUser(username);
  return { deletedVaults };
}

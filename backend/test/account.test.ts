import {
  AdminDeleteUserCommand,
  AdminGetUserCommand,
  AdminUserGlobalSignOutCommand,
  CognitoIdentityProviderClient,
  UserNotFoundException,
} from '@aws-sdk/client-cognito-identity-provider';
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { S3Client } from '@aws-sdk/client-s3';
import { SendMessageCommand, SQSClient } from '@aws-sdk/client-sqs';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it } from 'vitest';
import { type FakeTable, fakeTable } from './fake-ddb';

process.env.TABLE_NAME = 'T';
process.env.DATA_BUCKET = 'B';
process.env.USER_POOL_ID = 'us-east-1_pool';
process.env.PURGE_FUNCTION_NAME = 'notes-dev-purge';
process.env.PURGE_QUEUE_URL = 'https://sqs.us-east-1.amazonaws.com/111/purge';
const me = await import('../src/handlers/me');
const api = await import('../src/handlers/api');
const purge = await import('../src/handlers/purge');
const { txRetry } = await import('../src/db/tx');
txRetry.sleep = async () => {};

const ddb = mockClient(DynamoDBDocumentClient);
const s3 = mockClient(S3Client);
const cognito = mockClient(CognitoIdentityProviderClient);
const lambda = mockClient(LambdaClient);
const sqs = mockClient(SQSClient);

const FN_ARN = 'arn:aws:lambda:us-east-1:111:function:notes-dev-purge';
const ctx = { getRemainingTimeInMillis: () => 900_000, invokedFunctionArn: FN_ARN };
/** Runs the account-deletion worker (PurgeFn) the way Lambda would deliver the event. */
const worker = (pass?: number, sub = 'u1') =>
  purge.handler({ kind: 'account', sub, ...(pass ? { pass } : {}) }, ctx);

const payloadOf = (p: unknown) => JSON.parse(Buffer.from(p as Uint8Array).toString());
const invokes = () => lambda.commandCalls(InvokeCommand).map((c) => c.args[0].input);
const purgedVaults = () =>
  invokes()
    .map((i) => payloadOf(i.Payload))
    .filter((p) => p.vaultId)
    .map((p) => p.vaultId as string)
    .sort();
const sent = () =>
  sqs.commandCalls(SendMessageCommand).map((c) => ({
    body: JSON.parse(String(c.args[0].input.MessageBody)),
    delay: c.args[0].input.DelaySeconds,
    url: c.args[0].input.QueueUrl,
  }));

type Res = { status: number; json: unknown };

/** An access token's claims (what web and Flutter send); override for ID tokens etc. */
type Claims = Record<string, string>;
const accessClaims = (sub: string, username: string): Claims => ({
  sub,
  username,
  token_use: 'access',
  client_id: 'web',
});

function event(
  routeKey: string,
  body?: unknown,
  sub = 'u1',
  username = 'Google_123',
  claims: Claims = accessClaims(sub, username),
) {
  return {
    routeKey,
    pathParameters: { vaultId: 'v2', noteId: 'n1', fileId: 'f1', memberKey: 'u2', version: '1' },
    headers: { 'if-match': '"1"' },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    isBase64Encoded: false,
    requestContext: { authorizer: { jwt: { claims, scopes: [] } } },
  } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer;
}

const out = (r: unknown): Res => {
  const res = r as { statusCode: number; body?: string };
  return { status: res.statusCode, json: res.body ? JSON.parse(res.body) : undefined };
};

const del = async (body: unknown, sub?: string) =>
  out(await me.handler(event('DELETE /api/me', body, sub)));

const member = (v: string, sub: string, role: string, vaultName = v) => ({
  PK: `VAULT#${v}`,
  SK: `MEMBER#${sub}`,
  GSI1PK: `USER#${sub}`,
  GSI1SK: `VAULT#${v}`,
  type: 'Member',
  vaultId: v,
  vaultName,
  role,
  userId: sub,
});

const meta = (v: string, ownerId: string) => ({
  PK: `VAULT#${v}`,
  SK: 'META',
  type: 'Vault',
  id: v,
  name: v,
  ownerId,
});

function invitePair(email: string, v: string) {
  const common = { vaultId: v, email, role: 'viewer', invitedBy: 'x', createdAt: 'now' };
  return [
    { PK: `INVITE#${email}`, SK: `VAULT#${v}`, type: 'Invite', vaultName: v, ...common },
    { PK: `VAULT#${v}`, SK: `INVITE#${email}`, type: 'InviteMirror', ...common },
  ];
}

let table: FakeTable;

/**
 * u1 (marco@gmail.com) owns v1 (shared with u2, plus a pending invite to c@x.com) and v4;
 * is a viewer of u2's v2; has a pending invite to u3's v3.
 */
function seed() {
  table.put({
    PK: 'USER#u1',
    SK: 'PROFILE',
    type: 'User',
    id: 'u1',
    email: 'marco@gmail.com',
    name: 'Marco',
    emailVerified: true,
    GSI1PK: 'EMAIL#marco@gmail.com',
    GSI1SK: 'USER',
  });
  for (const i of [
    meta('v1', 'u1'),
    member('v1', 'u1', 'owner'),
    member('v1', 'u2', 'editor'),
    ...invitePair('c@x.com', 'v1'),
    { PK: 'VAULT#v1', SK: 'NOTE#n1', id: 'n1', type: 'Note' },
    meta('v4', 'u1'),
    member('v4', 'u1', 'owner'),
    meta('v2', 'u2'),
    member('v2', 'u2', 'owner'),
    member('v2', 'u1', 'viewer'),
    meta('v3', 'u3'),
    member('v3', 'u3', 'owner'),
    ...invitePair('marco@gmail.com', 'v3'),
  ]) {
    table.put(i);
  }
}

beforeEach(() => {
  ddb.reset();
  s3.reset();
  cognito.reset();
  lambda.reset();
  sqs.reset();
  table = fakeTable(ddb);
  sqs.on(SendMessageCommand).resolves({});
  cognito.on(AdminUserGlobalSignOutCommand).resolves({});
  cognito.on(AdminDeleteUserCommand).resolves({});
  lambda.on(InvokeCommand).resolves({ StatusCode: 202 });
  seed();
});

const keysOf = (pk: string) =>
  table
    .all()
    .filter((i) => i.PK === pk)
    .map((i) => i.SK)
    .sort();

describe('DELETE /api/me: input', () => {
  it('401 unauthorized for an ID token (no username claim), and nothing is touched', async () => {
    const before = JSON.stringify(table.all());
    const idToken = {
      sub: 'u1',
      'cognito:username': 'Google_123',
      token_use: 'id',
      aud: 'web',
      email: 'marco@gmail.com',
    };
    const res = out(
      await me.handler(event('DELETE /api/me', { confirm: 'marco@gmail.com' }, 'u1', 'x', idToken)),
    );
    expect(res).toEqual({ status: 401, json: { error: 'unauthorized' } });
    expect(JSON.stringify(table.all())).toBe(before);
    expect(cognito.calls()).toHaveLength(0);
    expect(lambda.calls()).toHaveLength(0);
  });

  it('401 unauthorized for an access token without a username', async () => {
    for (const claims of <Claims[]>[
      { sub: 'u1', token_use: 'access' },
      { sub: 'u1', token_use: 'access', username: '' },
      { sub: 'u1', username: 'Google_123' }, // token_use missing
    ]) {
      const res = out(
        await me.handler(
          event('DELETE /api/me', { confirm: 'marco@gmail.com' }, 'u1', 'x', claims),
        ),
      );
      expect(res).toEqual({ status: 401, json: { error: 'unauthorized' } });
    }
    expect(table.get('USER#u1', 'DELETED')).toBeUndefined();
  });

  it('400 invalid_json for a missing or malformed body', async () => {
    expect(await del(undefined)).toEqual({ status: 400, json: { error: 'invalid_json' } });
    expect(await del('{nope')).toEqual({ status: 400, json: { error: 'invalid_json' } });
  });

  it('400 invalid_body when confirm is not a string', async () => {
    expect(await del({ confirm: 3 })).toEqual({ status: 400, json: { error: 'invalid_body' } });
    expect(await del({})).toEqual({ status: 400, json: { error: 'invalid_body' } });
  });

  it('400 confirm_mismatch, and nothing is touched, unless confirm is the email', async () => {
    const before = JSON.stringify(table.all());
    expect(await del({ confirm: 'someone@else.com' })).toEqual({
      status: 400,
      json: { error: 'confirm_mismatch' },
    });
    expect(JSON.stringify(table.all())).toBe(before);
    expect(cognito.calls()).toHaveLength(0);
    expect(lambda.calls()).toHaveLength(0);
  });
});

describe('DELETE /api/me: the request', () => {
  it('tombstones (pending, no expiry), marks owned vaults deleting and hands the rest to the worker', async () => {
    const res = await del({ confirm: '  Marco@Gmail.COM ' });

    expect(res.status).toBe(200);
    expect((res.json as { deletedVaults: string[] }).deletedVaults.sort()).toEqual(['v1', 'v4']);

    // Tombstone replaces the profile; pending, so it has no TTL yet.
    expect(table.get('USER#u1', 'PROFILE')).toBeUndefined();
    const tomb = table.get('USER#u1', 'DELETED');
    expect(tomb).toMatchObject({
      type: 'Tombstone',
      status: 'pending',
      email: 'marco@gmail.com',
      username: 'Google_123',
      requestedAt: expect.any(String),
    });
    expect(tomb?.expiresAt).toBeUndefined();
    expect(tomb?.GSI1PK).toBeUndefined();

    // Owned vaults are marked at once (write guards, indexer); nothing else is touched yet.
    expect(table.get('VAULT#v1', 'META')?.deleting).toEqual(expect.any(String));
    expect(table.get('VAULT#v4', 'META')?.deleting).toEqual(expect.any(String));
    expect(table.get('VAULT#v2', 'META')?.deleting).toBeUndefined();
    expect(table.get('VAULT#v1', 'MEMBER#u2')).toBeDefined();

    // The rest is one async worker event; no Cognito call in the request.
    expect(invokes()).toHaveLength(1);
    expect(invokes()[0]).toMatchObject({
      FunctionName: 'notes-dev-purge',
      InvocationType: 'Event',
    });
    expect(payloadOf(invokes()[0]?.Payload)).toEqual({ kind: 'account', sub: 'u1' });
    expect(cognito.calls()).toHaveLength(0);
    // deletingAt (epoch ms) starts the purge's wait for late uploads; a retry keeps it.
    const at = table.get('VAULT#v1', 'META')?.deletingAt as number;
    expect(Math.abs(at - Date.now())).toBeLessThan(5000);
    await del({ confirm: 'marco@gmail.com' });
    expect(table.get('VAULT#v1', 'META')?.deletingAt).toBe(at);
  });

  it('a repeated DELETE re-triggers the worker while the deletion is pending', async () => {
    await del({ confirm: 'marco@gmail.com' });
    const requestedAt = table.get('USER#u1', 'DELETED')?.requestedAt;
    const again = await del({ confirm: 'marco@gmail.com' });
    expect(again.status).toBe(200);
    expect(invokes().map((i) => payloadOf(i.Payload))).toEqual([
      { kind: 'account', sub: 'u1' },
      { kind: 'account', sub: 'u1' },
    ]);
    expect(table.get('USER#u1', 'DELETED')?.requestedAt).toBe(requestedAt);
    expect(table.get('USER#u1', 'DELETED')?.expiresAt).toBeUndefined();
  });

  it('a failed worker hand-off is a 500 with the tombstone kept pending; a retry hands off', async () => {
    lambda.on(InvokeCommand).rejectsOnce(new Error('throttled')).resolves({ StatusCode: 202 });
    expect((await del({ confirm: 'marco@gmail.com' })).status).toBe(500);
    expect(table.get('USER#u1', 'DELETED')).toMatchObject({ status: 'pending' });
    expect((await del({ confirm: 'marco@gmail.com' })).status).toBe(200);
  });

  it('a retry still checks confirm against the email kept on the tombstone', async () => {
    expect((await del({ confirm: 'marco@gmail.com' })).status).toBe(200);
    expect(await del({ confirm: 'other@x.com' })).toEqual({
      status: 400,
      json: { error: 'confirm_mismatch' },
    });
  });

  it('falls back to the Cognito email when there is no profile yet', async () => {
    table.items.delete('USER#u1\u0000PROFILE');
    cognito.on(AdminGetUserCommand).resolves({
      UserAttributes: [{ Name: 'email', Value: 'marco@gmail.com' }],
    });
    const res = await del({ confirm: 'marco@gmail.com' });
    expect(res.status).toBe(200);
    expect(table.get('USER#u1', 'DELETED')).toBeDefined();
  });
});

describe('account deletion worker', () => {
  beforeEach(async () => {
    expect((await del({ confirm: 'marco@gmail.com' })).status).toBe(200);
    lambda.resetHistory();
  });

  it('pass 1: removes memberships and invites, purges owned vaults, deletes the Cognito user, schedules pass 2', async () => {
    await worker();

    // Owned v1: members and invite pair gone; META marked; data left for the purge.
    expect(keysOf('VAULT#v1')).toEqual(['META', 'NOTE#n1']);
    expect(table.get('INVITE#c@x.com', 'VAULT#v1')).toBeUndefined();
    expect(keysOf('VAULT#v4')).toEqual(['META']);
    const u2Vaults = table
      .all()
      .filter((i) => i.GSI1PK === 'USER#u2')
      .map((i) => i.vaultId);
    expect(u2Vaults).toEqual(['v2']);
    // Non-owned membership removed, owner untouched; invites to u1's email gone with mirror.
    expect(keysOf('VAULT#v2')).toEqual(['MEMBER#u2', 'META']);
    expect(table.get('INVITE#marco@gmail.com', 'VAULT#v3')).toBeUndefined();
    expect(table.get('VAULT#v3', 'INVITE#marco@gmail.com')).toBeUndefined();
    expect(table.all().filter((i) => i.GSI1PK === 'USER#u1')).toEqual([]);

    // One async purge per owned vault, on this very function.
    expect(purgedVaults()).toEqual(['v1', 'v4']);
    for (const i of invokes()) {
      expect(i).toMatchObject({ FunctionName: FN_ARN, InvocationType: 'Event' });
    }

    // Cognito: global sign-out first (kills refresh tokens), then delete, by stored username.
    const calls = cognito.calls().map((c) => c.args[0]);
    expect(calls.map((c) => c.constructor.name)).toEqual([
      'AdminUserGlobalSignOutCommand',
      'AdminDeleteUserCommand',
    ]);
    for (const c of calls) {
      expect(c.input).toEqual({ UserPoolId: 'us-east-1_pool', Username: 'Google_123' });
    }

    // Still pending (no TTL) until the delayed second pass.
    expect(table.get('USER#u1', 'DELETED')).toMatchObject({ status: 'pending' });
    expect(table.get('USER#u1', 'DELETED')?.expiresAt).toBeUndefined();
    expect(sent()).toEqual([
      {
        url: 'https://sqs.us-east-1.amazonaws.com/111/purge',
        body: { kind: 'account', sub: 'u1', pass: 2 },
        delay: 60,
      },
    ]);
  });

  it('pass 2 marks the tombstone done and only then sets the 2 h TTL', async () => {
    await worker();
    await worker(2);
    const tomb = table.get('USER#u1', 'DELETED');
    expect(tomb?.status).toBe('done');
    const now = Math.floor(Date.now() / 1000);
    expect(tomb?.expiresAt).toBeGreaterThanOrEqual(now + 7200 - 5);
    expect(tomb?.expiresAt).toBeLessThanOrEqual(now + 7200 + 5);
    expect(sent()).toHaveLength(1); // no third pass
  });

  it('a worker failure leaves the tombstone pending; the retry completes the deletion', async () => {
    cognito.on(AdminDeleteUserCommand).rejectsOnce(new Error('throttled')).resolves({});
    await expect(worker()).rejects.toThrow(/throttled/);
    expect(table.get('USER#u1', 'DELETED')).toMatchObject({ status: 'pending' });
    expect(table.get('USER#u1', 'DELETED')?.expiresAt).toBeUndefined();
    expect(sent()).toEqual([]);

    // Lambda retries the same event.
    await worker();
    expect(cognito.commandCalls(AdminDeleteUserCommand)).toHaveLength(2);
    expect(keysOf('VAULT#v1')).toEqual(['META', 'NOTE#n1']);
    expect(table.get('INVITE#marco@gmail.com', 'VAULT#v3')).toBeUndefined();
    await worker(2);
    expect(table.get('USER#u1', 'DELETED')).toMatchObject({ status: 'done' });
  });

  it('Cognito UserNotFound on a first attempt is an error: the deletion stays pending', async () => {
    const gone = () => new UserNotFoundException({ message: 'gone', $metadata: {} });
    cognito.on(AdminUserGlobalSignOutCommand).rejects(gone());
    cognito.on(AdminDeleteUserCommand).rejects(gone());

    await expect(worker()).rejects.toThrow(/Cognito user Google_123 not found/);
    // Lambda retries: still an error, never silently "done" with the Cognito user alive.
    await expect(worker()).rejects.toThrow(/not found/);
    await expect(worker(2)).rejects.toThrow(/not found/);
    const tomb = table.get('USER#u1', 'DELETED');
    expect(tomb).toMatchObject({ status: 'pending' });
    expect(tomb?.expiresAt).toBeUndefined();
    expect(tomb?.cognitoDeletedAt).toBeUndefined();
  });

  it('Cognito UserNotFound on a retry after an earlier attempt reached Cognito is success', async () => {
    // The first attempt signed out and deleted the user, then failed before recording it.
    let failOnce = true;
    table.failWhen = (command, input) => {
      const values = (input as { ExpressionAttributeValues?: Record<string, unknown> })
        .ExpressionAttributeValues;
      if (failOnce && command === 'Update' && values?.[':cognitoDeletedAt'] !== undefined) {
        failOnce = false;
        return new Error('throttled');
      }
      return undefined;
    };
    await expect(worker()).rejects.toThrow(/throttled/);
    expect(table.get('USER#u1', 'DELETED')?.cognitoSignedOutAt).toEqual(expect.any(String));

    const gone = () => new UserNotFoundException({ message: 'gone', $metadata: {} });
    cognito.on(AdminUserGlobalSignOutCommand).rejects(gone());
    cognito.on(AdminDeleteUserCommand).rejects(gone());
    await worker();
    await worker(2);
    expect(table.get('USER#u1', 'DELETED')).toMatchObject({
      status: 'done',
      cognitoDeletedAt: expect.any(String),
    });
  });

  it('the TTL is never set while the Cognito user could not be deleted', async () => {
    cognito.on(AdminDeleteUserCommand).rejects(new Error('boom'));
    await expect(worker()).rejects.toThrow(/boom/);
    await expect(worker(2)).rejects.toThrow(/boom/);
    expect(table.get('USER#u1', 'DELETED')).toMatchObject({ status: 'pending' });
    expect(table.get('USER#u1', 'DELETED')?.expiresAt).toBeUndefined();
  });

  it('each pass removes the user’s Claude (MCP) connections, and only theirs', async () => {
    const conn = (sub: string, id: string, status: string) => ({
      PK: `USER#${sub}`,
      SK: `MCPCONN#${id}`,
      type: 'McpConn',
      id,
      userId: sub,
      status,
      createdAt: '2026-12-01T00:00:00.000Z',
    });
    table.put(conn('u1', 'a', 'approved'));
    table.put(conn('u1', 'b', 'pending'));
    table.put(conn('u2', 'c', 'approved'));
    await worker();
    expect(keysOf('USER#u1')).toEqual(['DELETED']);
    expect(table.get('USER#u2', 'MCPCONN#c')).toBeDefined();
    // One stored between the passes (a tool call racing the deletion) goes on pass 2.
    table.put(conn('u1', 'late', 'pending'));
    await worker(2);
    expect(keysOf('USER#u1')).toEqual(['DELETED']);
  });

  it('the second pass picks up a vault and a membership missing from GSI1 on the first', async () => {
    await worker();
    // Created just before the deletion; their GSI1 entries only now became visible.
    table.put(meta('v6', 'u1'));
    table.put(member('v6', 'u1', 'owner'));
    table.put(member('v6', 'u2', 'viewer'));
    table.put(member('v2', 'u1', 'editor'));
    lambda.resetHistory();

    await worker(2);

    expect(table.get('VAULT#v6', 'META')?.deleting).toEqual(expect.any(String));
    expect(keysOf('VAULT#v6')).toEqual(['META']);
    expect(purgedVaults()).toEqual(['v6']);
    expect(keysOf('VAULT#v2')).toEqual(['MEMBER#u2', 'META']);
    expect(table.get('USER#u1', 'DELETED')).toMatchObject({ status: 'done' });
  });

  it('does not delete a vault whose META names another owner, only the membership', async () => {
    // Inconsistent data: a Member item claims owner but META disagrees.
    table.put(member('v5', 'u1', 'owner'));
    table.put(meta('v5', 'u9'));
    table.put(member('v5', 'u9', 'owner'));

    await worker();

    expect(purgedVaults()).not.toContain('v5');
    expect(keysOf('VAULT#v5')).toEqual(['MEMBER#u9', 'META']);
    expect(table.get('VAULT#v5', 'META')?.deleting).toBeUndefined();
  });

  it('ignores an event for an account without a tombstone', async () => {
    const res = await worker(undefined, 'u2');
    expect(res).toMatchObject({ skipped: 'no_tombstone' });
    expect(keysOf('VAULT#v2')).toEqual(['MEMBER#u1', 'MEMBER#u2', 'META']);
    expect(cognito.calls()).toHaveLength(0);
  });

  it('a DELETE after completion is a no-op 200 that triggers nothing', async () => {
    await worker();
    await worker(2);
    lambda.resetHistory();
    expect(await del({ confirm: 'marco@gmail.com' })).toEqual({
      status: 200,
      json: { deletedVaults: [] },
    });
    expect(invokes()).toEqual([]);
    expect(table.get('USER#u1', 'DELETED')?.status).toBe('done');
  });
});

describe.each(['pending', 'done'])(
  'after deletion (%s): every route answers 401 account_deleted',
  (state) => {
    beforeEach(async () => {
      expect((await del({ confirm: 'marco@gmail.com' })).status).toBe(200);
      if (state === 'done') {
        await worker();
        await worker(2);
        expect(table.get('USER#u1', 'DELETED')?.status).toBe('done');
      }
      cognito.reset();
    });

    it('GET /api/me does not re-create the account', async () => {
      const before = JSON.stringify(table.all());
      const res = out(await me.handler(event('GET /api/me')));
      expect(res).toEqual({ status: 401, json: { error: 'account_deleted' } });
      expect(cognito.commandCalls(AdminGetUserCommand)).toHaveLength(0);
      expect(table.get('USER#u1', 'PROFILE')).toBeUndefined();
      expect(JSON.stringify(table.all())).toBe(before);
      if (state === 'done') expect(table.all().filter((i) => i.GSI1PK === 'USER#u1')).toEqual([]);
    });

    it.each(Object.keys(api.routes))('%s', async (routeKey) => {
      const body = {
        name: 'x',
        path: 'a.md',
        body: 'b',
        version: 1,
        email: 'a@b.co',
        role: 'viewer',
      };
      const res = out(await api.handler(event(routeKey, body)));
      expect(res).toEqual({ status: 401, json: { error: 'account_deleted' } });
    });

    it('POST /api/vaults cannot slip a vault in for a deleted user', async () => {
      await api.handler(event('POST /api/vaults', { name: 'Sneaky' }));
      expect(
        table
          .all()
          .filter((i) => i.type === 'Vault' && i.ownerId === 'u1')
          .map((i) => i.id),
      ).toEqual(['v1', 'v4']);
    });

    it('other users are unaffected', async () => {
      const res = out(
        await api.handler(event('GET /api/vaults/{vaultId}/members', undefined, 'u2')),
      );
      expect(res.status).toBe(200);
    });
  },
);

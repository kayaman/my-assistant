import {
  AdminDeleteUserCommand,
  AdminGetUserCommand,
  AdminUserGlobalSignOutCommand,
  CognitoIdentityProviderClient,
  UserNotFoundException,
} from '@aws-sdk/client-cognito-identity-provider';
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { S3Client } from '@aws-sdk/client-s3';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it } from 'vitest';
import { type FakeTable, fakeTable } from './fake-ddb';

process.env.TABLE_NAME = 'T';
process.env.DATA_BUCKET = 'B';
process.env.USER_POOL_ID = 'us-east-1_pool';
process.env.PURGE_FUNCTION_NAME = 'notes-dev-purge';
const me = await import('../src/handlers/me');
const api = await import('../src/handlers/api');
const { txRetry } = await import('../src/db/tx');
txRetry.sleep = async () => {};

const ddb = mockClient(DynamoDBDocumentClient);
const s3 = mockClient(S3Client);
const cognito = mockClient(CognitoIdentityProviderClient);
const lambda = mockClient(LambdaClient);

type Res = { status: number; json: unknown };

function event(routeKey: string, body?: unknown, sub = 'u1', username = 'Google_123') {
  return {
    routeKey,
    pathParameters: { vaultId: 'v2', noteId: 'n1', fileId: 'f1', memberKey: 'u2', version: '1' },
    headers: { 'if-match': '"1"' },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    isBase64Encoded: false,
    requestContext: { authorizer: { jwt: { claims: { sub, username }, scopes: [] } } },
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
  table = fakeTable(ddb);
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

describe('DELETE /api/me: effects', () => {
  it('deletes owned vaults for everyone, leaves others, drops invites, tombstones, deletes Cognito user', async () => {
    const res = await del({ confirm: '  Marco@Gmail.COM ' });

    expect(res.status).toBe(200);
    expect((res.json as { deletedVaults: string[] }).deletedVaults.sort()).toEqual(['v1', 'v4']);

    // Owned v1: members and invite pair gone at once; META marked; data left for the purge.
    expect(keysOf('VAULT#v1')).toEqual(['META', 'NOTE#n1']);
    expect(table.get('VAULT#v1', 'META')?.deleting).toEqual(expect.any(String));
    expect(table.get('INVITE#c@x.com', 'VAULT#v1')).toBeUndefined();
    expect(keysOf('VAULT#v4')).toEqual(['META']);

    // u2 no longer sees v1 in /me (GSI1 USER#u2), but keeps v2.
    const u2Vaults = table
      .all()
      .filter((i) => i.GSI1PK === 'USER#u2')
      .map((i) => i.vaultId);
    expect(u2Vaults).toEqual(['v2']);

    // Non-owned membership removed, owner untouched.
    expect(keysOf('VAULT#v2')).toEqual(['MEMBER#u2', 'META']);
    // Invite to u1's email removed together with its mirror.
    expect(table.get('INVITE#marco@gmail.com', 'VAULT#v3')).toBeUndefined();
    expect(table.get('VAULT#v3', 'INVITE#marco@gmail.com')).toBeUndefined();

    // One async purge per owned vault.
    const invokes = lambda.commandCalls(InvokeCommand).map((c) => c.args[0].input);
    expect(invokes).toHaveLength(2);
    for (const i of invokes) {
      expect(i.FunctionName).toBe('notes-dev-purge');
      expect(i.InvocationType).toBe('Event');
    }
    const payloads = invokes.map((i) =>
      JSON.parse(Buffer.from(i.Payload as Uint8Array).toString()),
    );
    expect(payloads.map((p) => p.vaultId).sort()).toEqual(['v1', 'v4']);

    // Tombstone replaces the profile, no longer discoverable by email, expires in ~2 h.
    expect(table.get('USER#u1', 'PROFILE')).toBeUndefined();
    const tomb = table.get('USER#u1', 'DELETED');
    expect(tomb).toMatchObject({ type: 'Tombstone', email: 'marco@gmail.com' });
    expect(tomb?.GSI1PK).toBeUndefined();
    const now = Math.floor(Date.now() / 1000);
    expect(tomb?.expiresAt).toBeGreaterThanOrEqual(now + 7200 - 5);
    expect(tomb?.expiresAt).toBeLessThanOrEqual(now + 7200 + 5);
    expect(table.all().filter((i) => i.GSI1PK === 'USER#u1')).toEqual([]);

    // Cognito: global sign-out first (kills refresh tokens), then delete, by username claim.
    const calls = cognito.calls().map((c) => c.args[0]);
    expect(calls.map((c) => c.constructor.name)).toEqual([
      'AdminUserGlobalSignOutCommand',
      'AdminDeleteUserCommand',
    ]);
    for (const c of calls) {
      expect(c.input).toEqual({ UserPoolId: 'us-east-1_pool', Username: 'Google_123' });
    }
  });

  it('a retry after a partial failure finishes the job', async () => {
    // The first purge invocation fails (after the tombstone and v1's members are handled).
    lambda.on(InvokeCommand).rejectsOnce(new Error('throttled')).resolves({ StatusCode: 202 });
    const first = await del({ confirm: 'marco@gmail.com' });
    expect(first.status).toBe(500);
    expect(table.get('USER#u1', 'DELETED')).toBeDefined();

    // The retry still has the same (still valid) access token and the Cognito user may be gone.
    cognito
      .on(AdminUserGlobalSignOutCommand)
      .rejects(new UserNotFoundException({ message: 'gone', $metadata: {} }));
    cognito
      .on(AdminDeleteUserCommand)
      .rejects(new UserNotFoundException({ message: 'gone', $metadata: {} }));
    const second = await del({ confirm: 'marco@gmail.com' });

    expect(second.status).toBe(200);
    expect((second.json as { deletedVaults: string[] }).deletedVaults.sort()).toEqual(['v1', 'v4']);
    const purged = lambda
      .commandCalls(InvokeCommand)
      .map(
        (c) => JSON.parse(Buffer.from(c.args[0].input.Payload as Uint8Array).toString()).vaultId,
      );
    expect(new Set(purged)).toEqual(new Set(['v1', 'v4']));
    expect(keysOf('VAULT#v1')).toEqual(['META', 'NOTE#n1']);
    expect(keysOf('VAULT#v2')).toEqual(['MEMBER#u2', 'META']);
    expect(table.get('INVITE#marco@gmail.com', 'VAULT#v3')).toBeUndefined();
    expect(table.get('USER#u1', 'PROFILE')).toBeUndefined();

    // A third call is a harmless no-op.
    const third = await del({ confirm: 'marco@gmail.com' });
    expect(third).toEqual({ status: 200, json: { deletedVaults: [] } });
  });

  it('a retry still checks confirm against the email kept on the tombstone', async () => {
    expect((await del({ confirm: 'marco@gmail.com' })).status).toBe(200);
    expect(await del({ confirm: 'other@x.com' })).toEqual({
      status: 400,
      json: { error: 'confirm_mismatch' },
    });
  });

  it('does not delete a vault whose META names another owner, only the membership', async () => {
    // Inconsistent data: a Member item claims owner but META disagrees.
    table.put(member('v5', 'u1', 'owner'));
    table.put(meta('v5', 'u9'));
    table.put(member('v5', 'u9', 'owner'));

    const res = await del({ confirm: 'marco@gmail.com' });

    expect((res.json as { deletedVaults: string[] }).deletedVaults).not.toContain('v5');
    expect(keysOf('VAULT#v5')).toEqual(['MEMBER#u9', 'META']);
    expect(table.get('VAULT#v5', 'META')?.deleting).toBeUndefined();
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

describe('after deletion: every route answers 401 account_deleted', () => {
  beforeEach(async () => {
    expect((await del({ confirm: 'marco@gmail.com' })).status).toBe(200);
    cognito.reset();
  });

  it('GET /api/me does not re-create the account', async () => {
    const res = out(await me.handler(event('GET /api/me')));
    expect(res).toEqual({ status: 401, json: { error: 'account_deleted' } });
    expect(cognito.commandCalls(AdminGetUserCommand)).toHaveLength(0);
    expect(table.get('USER#u1', 'PROFILE')).toBeUndefined();
    expect(table.all().filter((i) => i.GSI1PK === 'USER#u1')).toEqual([]);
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
    const res = out(await api.handler(event('GET /api/vaults/{vaultId}/members', undefined, 'u2')));
    expect(res.status).toBe(200);
  });
});

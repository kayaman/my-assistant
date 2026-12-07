import { TransactionCanceledException } from '@aws-sdk/client-dynamodb';
import {
  BatchGetCommand,
  DynamoDBDocumentClient,
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
} from '@aws-sdk/lib-dynamodb';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it } from 'vitest';

process.env.TABLE_NAME = 'T';
process.env.DATA_BUCKET = 'B';
const { handler } = await import('../src/handlers/api');
const { txRetry } = await import('../src/db/tx');
txRetry.sleep = async () => {};

const ddb = mockClient(DynamoDBDocumentClient);

type Item = Record<string, unknown>;
type Opts = { params?: Record<string, string>; body?: unknown; sub?: string };

async function call(routeKey: string, o: Opts = {}) {
  const event = {
    routeKey,
    pathParameters: { vaultId: 'v1', ...o.params },
    headers: {},
    body: o.body === undefined ? undefined : JSON.stringify(o.body),
    isBase64Encoded: false,
    requestContext: {
      authorizer: { jwt: { claims: { sub: o.sub ?? 'u1', username: 'google_1' }, scopes: [] } },
    },
  } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer;
  const res = (await handler(event)) as { statusCode: number; body?: string };
  return { status: res.statusCode, json: res.body ? JSON.parse(res.body) : undefined };
}

const LIST = 'GET /api/vaults/{vaultId}/members';
const INVITE = 'POST /api/vaults/{vaultId}/members';
const PATCH = 'PATCH /api/vaults/{vaultId}/members/{memberKey}';
const DELETE = 'DELETE /api/vaults/{vaultId}/members/{memberKey}';

const member = (sub: string, role: string, extra: Item = {}): Item => ({
  PK: 'VAULT#v1',
  SK: `MEMBER#${sub}`,
  GSI1PK: `USER#${sub}`,
  GSI1SK: 'VAULT#v1',
  type: 'Member',
  vaultId: 'v1',
  vaultName: 'Team',
  role,
  userId: sub,
  ...extra,
});
const user = (sub: string, email: string, name: string, verified = true): Item => ({
  PK: `USER#${sub}`,
  SK: 'PROFILE',
  type: 'User',
  id: sub,
  email,
  name,
  emailVerified: verified,
  ...(verified ? { GSI1PK: `EMAIL#${email}`, GSI1SK: 'USER' } : {}),
});
const invite = (email: string, role: string): Item[] => [
  { PK: `INVITE#${email}`, SK: 'VAULT#v1', type: 'Invite', vaultId: 'v1', email, role },
  { PK: 'VAULT#v1', SK: `INVITE#${email}`, type: 'InviteMirror', vaultId: 'v1', email, role },
];

/** A tiny table: Get, Query (base table and GSI1) and BatchGet answer from `items`. */
function table(items: Item[]) {
  const find = (k: { PK: string; SK: string }) => items.find((i) => i.PK === k.PK && i.SK === k.SK);
  ddb.on(GetCommand).callsFake((input) => ({ Item: find(input.Key) }));
  ddb.on(QueryCommand).callsFake((input) => {
    const v = input.ExpressionAttributeValues ?? {};
    const [pkAttr, skAttr] = input.IndexName === 'GSI1' ? ['GSI1PK', 'GSI1SK'] : ['PK', 'SK'];
    const exact = !String(input.KeyConditionExpression).includes('begins_with');
    return {
      Items: items.filter(
        (i) =>
          i[pkAttr] === v[':pk'] &&
          (v[':sk'] === undefined ||
            (exact ? i[skAttr] === v[':sk'] : String(i[skAttr]).startsWith(v[':sk']))),
      ),
    };
  });
  ddb.on(BatchGetCommand).callsFake((input) => ({
    Responses: { T: input.RequestItems.T.Keys.map(find).filter(Boolean) },
  }));
  ddb.on(TransactWriteCommand).resolves({});
}

const meta: Item = { PK: 'VAULT#v1', SK: 'META', id: 'v1', name: 'Team', ownerId: 'u1' };
const owner = user('u1', 'owner@x.com', 'Olga Owner');
/** Owner u1, editor u2, viewer u3; u2 and u3 joined via bootstrap so their Member items lack email/name. */
const base = (): Item[] => [
  meta,
  owner,
  user('u2', 'bob@x.com', 'Bob'),
  user('u3', 'amy@x.com', 'Amy'),
  member('u1', 'owner'),
  member('u2', 'editor'),
  member('u3', 'viewer'),
];

const cancelled = (codes: string[]) =>
  new TransactionCanceledException({
    message: 'cancelled',
    $metadata: {},
    CancellationReasons: codes.map((Code) => ({ Code })),
  });
const txCalls = () => ddb.commandCalls(TransactWriteCommand);
const txItems = (i = 0) => txCalls()[i]!.args[0].input.TransactItems!;

beforeEach(() => ddb.reset());

describe('invite', () => {
  it('an existing verified user becomes an active Member at once', async () => {
    table([...base(), user('u9', 'carol@x.com', 'Carol')]);
    const res = await call(INVITE, { body: { email: ' Carol@X.com ', role: 'editor' } });
    expect(res.status).toBe(201);
    expect(res.json).toEqual({
      memberKey: 'u9',
      userId: 'u9',
      email: 'carol@x.com',
      name: 'Carol',
      role: 'editor',
      status: 'active',
    });
    const items = txItems();
    expect(items).toHaveLength(1);
    expect(items[0]!.Put!.ConditionExpression).toBe('attribute_not_exists(PK)');
    expect(items[0]!.Put!.Item).toMatchObject({
      PK: 'VAULT#v1',
      SK: 'MEMBER#u9',
      GSI1PK: 'USER#u9',
      GSI1SK: 'VAULT#v1',
      vaultId: 'v1',
      vaultName: 'Team',
      role: 'editor',
      userId: 'u9',
      email: 'carol@x.com',
      name: 'Carol',
      status: 'active',
    });
    const lookup = ddb.commandCalls(QueryCommand).find((c) => c.args[0].input.IndexName === 'GSI1');
    expect(lookup!.args[0].input.ExpressionAttributeValues).toMatchObject({
      ':pk': 'EMAIL#carol@x.com',
    });
  });

  it('an unknown email stores the invite and its vault mirror', async () => {
    table(base());
    const res = await call(INVITE, { body: { email: 'New@X.com', role: 'viewer' } });
    expect(res.status).toBe(201);
    expect(res.json).toEqual({
      memberKey: 'invite:new@x.com',
      email: 'new@x.com',
      role: 'viewer',
      status: 'invited',
    });
    const items = txItems();
    expect(items).toHaveLength(2);
    for (const i of items) expect(i.Put!.ConditionExpression).toBe('attribute_not_exists(PK)');
    expect(items[0]!.Put!.Item).toMatchObject({
      PK: 'INVITE#new@x.com',
      SK: 'VAULT#v1',
      vaultId: 'v1',
      vaultName: 'Team',
      role: 'viewer',
      invitedBy: 'u1',
    });
    expect(items[0]!.Put!.Item!.createdAt).toEqual(expect.any(String));
    expect(items[1]!.Put!.Item).toMatchObject({
      PK: 'VAULT#v1',
      SK: 'INVITE#new@x.com',
      email: 'new@x.com',
      role: 'viewer',
    });
  });

  it('an unverified account is not discoverable: it gets an invite', async () => {
    table([...base(), user('u9', 'carol@x.com', 'Carol', false)]);
    const res = await call(INVITE, { body: { email: 'carol@x.com', role: 'viewer' } });
    expect(res.status).toBe(201);
    expect(res.json.status).toBe('invited');
  });

  it('a duplicate invite is 409 already_member', async () => {
    table(base());
    ddb
      .on(TransactWriteCommand)
      .rejects(cancelled(['ConditionalCheckFailed', 'ConditionalCheckFailed']));
    const res = await call(INVITE, { body: { email: 'new@x.com', role: 'viewer' } });
    expect(res.status).toBe(409);
    expect(res.json).toEqual({ error: 'already_member' });
  });

  it('inviting an existing member is 409 already_member', async () => {
    table(base());
    ddb.on(TransactWriteCommand).rejects(cancelled(['ConditionalCheckFailed']));
    const res = await call(INVITE, { body: { email: 'bob@x.com', role: 'viewer' } });
    expect(res.status).toBe(409);
    expect(res.json).toEqual({ error: 'already_member' });
  });

  it('inviting yourself (the owner) is 409 already_member, nothing written', async () => {
    table(base());
    const res = await call(INVITE, { body: { email: 'OWNER@x.com', role: 'editor' } });
    expect(res.status).toBe(409);
    expect(res.json).toEqual({ error: 'already_member' });
    expect(txCalls()).toHaveLength(0);
  });

  it('a non-owner cannot invite: 403', async () => {
    table(base());
    const res = await call(INVITE, { sub: 'u2', body: { email: 'new@x.com', role: 'viewer' } });
    expect(res.status).toBe(403);
    expect(txCalls()).toHaveLength(0);
  });

  it('400 invalid_email on a malformed address, invalid_body on a bad role', async () => {
    table(base());
    for (const email of ['', 'nope', 'a@b', 'a b@x.com', 42]) {
      const res = await call(INVITE, { body: { email, role: 'viewer' } });
      expect(res.status).toBe(400);
      expect(res.json).toEqual({ error: 'invalid_email' });
    }
    const res = await call(INVITE, { body: { email: 'a@x.com', role: 'owner' } });
    expect(res.status).toBe(400);
    expect(res.json).toEqual({ error: 'invalid_body' });
    expect(txCalls()).toHaveLength(0);
  });

  it('retries a TransactionConflict, then succeeds', async () => {
    table(base());
    ddb
      .on(TransactWriteCommand)
      .rejectsOnce(cancelled(['TransactionConflict', 'None']))
      .resolves({});
    const res = await call(INVITE, { body: { email: 'new@x.com', role: 'viewer' } });
    expect(res.status).toBe(201);
    expect(txCalls()).toHaveLength(2);
  });

  it('TransactionConflict on every attempt: 503 busy', async () => {
    table(base());
    ddb.on(TransactWriteCommand).rejects(cancelled(['TransactionConflict', 'None']));
    const res = await call(INVITE, { body: { email: 'new@x.com', role: 'viewer' } });
    expect(res.status).toBe(503);
    expect(res.json).toEqual({ error: 'busy' });
  });
});

describe('list', () => {
  it('merges members and invites: owner, active by name, then invites', async () => {
    table([...base(), ...invite('zz@x.com', 'viewer'), ...invite('aa@x.com', 'editor')]);
    const res = await call(LIST);
    expect(res.status).toBe(200);
    expect(res.json.members).toEqual([
      {
        memberKey: 'u1',
        userId: 'u1',
        email: 'owner@x.com',
        name: 'Olga Owner',
        role: 'owner',
        status: 'active',
      },
      {
        memberKey: 'u3',
        userId: 'u3',
        email: 'amy@x.com',
        name: 'Amy',
        role: 'viewer',
        status: 'active',
      },
      {
        memberKey: 'u2',
        userId: 'u2',
        email: 'bob@x.com',
        name: 'Bob',
        role: 'editor',
        status: 'active',
      },
      { memberKey: 'invite:aa@x.com', email: 'aa@x.com', role: 'editor', status: 'invited' },
      { memberKey: 'invite:zz@x.com', email: 'zz@x.com', role: 'viewer', status: 'invited' },
    ]);
    // Profiles come from one BatchGet, not a Get per member.
    expect(ddb.commandCalls(BatchGetCommand)).toHaveLength(1);
  });

  it('a viewer can list', async () => {
    table(base());
    const res = await call(LIST, { sub: 'u3' });
    expect(res.status).toBe(200);
    expect(res.json.members).toHaveLength(3);
  });

  it('a non-member cannot list: 403', async () => {
    table(base());
    const res = await call(LIST, { sub: 'stranger' });
    expect(res.status).toBe(403);
  });
});

describe('change role', () => {
  it('updates role on an active member', async () => {
    table(base());
    const res = await call(PATCH, { params: { memberKey: 'u2' }, body: { role: 'viewer' } });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({
      memberKey: 'u2',
      userId: 'u2',
      email: 'bob@x.com',
      name: 'Bob',
      role: 'viewer',
      status: 'active',
    });
    const [item] = txItems();
    expect(item!.Update!.Key).toEqual({ PK: 'VAULT#v1', SK: 'MEMBER#u2' });
    expect(item!.Update!.ExpressionAttributeValues).toMatchObject({ ':role': 'viewer' });
  });

  it('updates both invite items for a pending invite (URL-encoded key)', async () => {
    table([...base(), ...invite('new@x.com', 'viewer')]);
    const res = await call(PATCH, {
      params: { memberKey: 'invite%3Anew%40x.com' },
      body: { role: 'editor' },
    });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({
      memberKey: 'invite:new@x.com',
      email: 'new@x.com',
      role: 'editor',
      status: 'invited',
    });
    const items = txItems();
    expect(items.map((i) => i.Update!.Key)).toEqual([
      { PK: 'INVITE#new@x.com', SK: 'VAULT#v1' },
      { PK: 'VAULT#v1', SK: 'INVITE#new@x.com' },
    ]);
    for (const i of items) {
      expect(i.Update!.ConditionExpression).toBe('attribute_exists(PK)');
      expect(i.Update!.ExpressionAttributeValues).toMatchObject({ ':role': 'editor' });
    }
  });

  it('the owner cannot be demoted: 409 owner_immutable', async () => {
    table(base());
    const res = await call(PATCH, { params: { memberKey: 'u1' }, body: { role: 'editor' } });
    expect(res.status).toBe(409);
    expect(res.json).toEqual({ error: 'owner_immutable' });
    expect(txCalls()).toHaveLength(0);
  });

  it('unknown member or invite: 404 member_not_found', async () => {
    table(base());
    let res = await call(PATCH, { params: { memberKey: 'nobody' }, body: { role: 'editor' } });
    expect(res.status).toBe(404);
    expect(res.json).toEqual({ error: 'member_not_found' });
    ddb.on(TransactWriteCommand).rejects(cancelled(['ConditionalCheckFailed', 'None']));
    res = await call(PATCH, { params: { memberKey: 'invite:x@x.com' }, body: { role: 'editor' } });
    expect(res.status).toBe(404);
    expect(res.json).toEqual({ error: 'member_not_found' });
  });

  it('only the owner changes roles: 403', async () => {
    table(base());
    const res = await call(PATCH, {
      sub: 'u2',
      params: { memberKey: 'u3' },
      body: { role: 'editor' },
    });
    expect(res.status).toBe(403);
  });

  it('cannot promote anyone to owner: 400', async () => {
    table(base());
    const res = await call(PATCH, { params: { memberKey: 'u2' }, body: { role: 'owner' } });
    expect(res.status).toBe(400);
  });
});

describe('remove', () => {
  it('the owner removes a member: 204', async () => {
    table(base());
    const res = await call(DELETE, { params: { memberKey: 'u2' } });
    expect(res.status).toBe(204);
    const [item] = txItems();
    expect(item!.Delete!.Key).toEqual({ PK: 'VAULT#v1', SK: 'MEMBER#u2' });
  });

  it('the owner removes an invite: both invite items go', async () => {
    table([...base(), ...invite('new@x.com', 'viewer')]);
    const res = await call(DELETE, { params: { memberKey: 'invite:new@x.com' } });
    expect(res.status).toBe(204);
    expect(txItems().map((i) => i.Delete!.Key)).toEqual([
      { PK: 'INVITE#new@x.com', SK: 'VAULT#v1' },
      { PK: 'VAULT#v1', SK: 'INVITE#new@x.com' },
    ]);
  });

  it('the owner cannot remove themself: 409 owner_immutable', async () => {
    table(base());
    const res = await call(DELETE, { params: { memberKey: 'u1' } });
    expect(res.status).toBe(409);
    expect(res.json).toEqual({ error: 'owner_immutable' });
    expect(txCalls()).toHaveLength(0);
  });

  it.each([
    ['editor', 'u2'],
    ['viewer', 'u3'],
  ])('%s can leave the vault', async (_role, sub) => {
    table(base());
    const res = await call(DELETE, { sub, params: { memberKey: sub } });
    expect(res.status).toBe(204);
    expect(txItems()[0]!.Delete!.Key).toEqual({ PK: 'VAULT#v1', SK: `MEMBER#${sub}` });
  });

  it('a non-owner cannot remove someone else: 403', async () => {
    table([...base(), ...invite('new@x.com', 'viewer')]);
    for (const memberKey of ['u3', 'u1', 'invite:new@x.com']) {
      const res = await call(DELETE, { sub: 'u2', params: { memberKey } });
      expect(res.status).toBe(403);
    }
    expect(txCalls()).toHaveLength(0);
  });

  it('unknown member: 404 member_not_found', async () => {
    table(base());
    const res = await call(DELETE, { params: { memberKey: 'nobody' } });
    expect(res.status).toBe(404);
    expect(res.json).toEqual({ error: 'member_not_found' });
  });
});

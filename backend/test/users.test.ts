import { TransactionCanceledException } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
} from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it } from 'vitest';

process.env.TABLE_NAME = 'T';
const { bootstrapUser, refreshMe } = await import('../src/repo/users');

const ddb = mockClient(DynamoDBDocumentClient);
const me = { sub: 'u1', email: 'Marco@Gmail.com', emailVerified: true, name: 'Marco' };

const memberItem = (vaultId: string, vaultName: string, role: string) => ({
  PK: `VAULT#${vaultId}`,
  SK: 'MEMBER#u1',
  GSI1PK: 'USER#u1',
  GSI1SK: `VAULT#${vaultId}`,
  vaultId,
  vaultName,
  role,
});

beforeEach(() => ddb.reset());

describe('bootstrapUser', () => {
  it('creates user, default vault "My Notes", owner member on first call', async () => {
    ddb.on(GetCommand).resolves({});
    ddb.on(QueryCommand).resolves({ Items: [] });
    ddb.on(TransactWriteCommand).resolves({});

    const res = await bootstrapUser(me);

    const tx = ddb.commandCalls(TransactWriteCommand);
    expect(tx).toHaveLength(1);
    const items = tx[0]!.args[0].input.TransactItems!;
    expect(items).toHaveLength(3);
    const userPut = items.find((i) => i.Put?.Item?.SK === 'PROFILE')!.Put!;
    expect(userPut.ConditionExpression).toBe('attribute_not_exists(PK)');
    expect(userPut.Item).toMatchObject({ PK: 'USER#u1', email: 'marco@gmail.com', name: 'Marco' });
    expect(res.user).toEqual({ id: 'u1', email: 'marco@gmail.com', name: 'Marco' });
    expect(res.vaults).toHaveLength(1);
    expect(res.vaults[0]).toMatchObject({ name: 'My Notes', role: 'owner' });
  });

  it('is idempotent when profile exists', async () => {
    ddb.on(GetCommand).resolves({
      Item: { PK: 'USER#u1', SK: 'PROFILE', id: 'u1', email: 'marco@gmail.com', name: 'Marco' },
    });
    ddb.on(QueryCommand).resolves({ Items: [memberItem('v1', 'My Notes', 'owner')] });

    const res = await bootstrapUser(me);

    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
    expect(res.vaults).toEqual([{ id: 'v1', name: 'My Notes', role: 'owner' }]);
  });

  it('bootstrapUser race: concurrent first login returns the winner’s vaults', async () => {
    // First read misses; after losing the conditional put, the winner's profile is there.
    ddb
      .on(GetCommand)
      .resolvesOnce({})
      .resolves({
        Item: {
          PK: 'USER#u1',
          SK: 'PROFILE',
          id: 'u1',
          email: 'marco@gmail.com',
          name: 'Marco',
          emailVerified: true,
        },
      });
    ddb.on(QueryCommand, { KeyConditionExpression: 'PK = :pk' }).resolves({ Items: [] });
    ddb
      .on(QueryCommand, { IndexName: 'GSI1' })
      .resolves({ Items: [memberItem('v1', 'My Notes', 'owner')] });
    ddb.on(TransactWriteCommand).rejects(
      new TransactionCanceledException({
        message: 'cancelled',
        $metadata: {},
        CancellationReasons: [
          { Code: 'ConditionalCheckFailed' },
          { Code: 'None' },
          { Code: 'None' },
        ],
      }),
    );

    const res = await bootstrapUser(me);

    expect(res.vaults).toEqual([{ id: 'v1', name: 'My Notes', role: 'owner' }]);
    expect(res.user.id).toBe('u1');
  });

  it('accepts pending invites for normalized email', async () => {
    ddb.on(GetCommand).resolves({});
    ddb.on(QueryCommand, { KeyConditionExpression: 'PK = :pk' }).resolves({
      Items: [
        {
          PK: 'INVITE#marco@gmail.com',
          SK: 'VAULT#v2',
          vaultId: 'v2',
          role: 'editor',
          vaultName: 'Shared',
        },
      ],
    });
    ddb.on(TransactWriteCommand).resolves({});

    const res = await bootstrapUser(me);

    const inviteQuery = ddb.commandCalls(QueryCommand)[0]!.args[0].input;
    expect(inviteQuery.ExpressionAttributeValues).toEqual({ ':pk': 'INVITE#marco@gmail.com' });
    const allItems = ddb
      .commandCalls(TransactWriteCommand)
      .flatMap((c) => c.args[0].input.TransactItems!);
    const accept = ddb
      .commandCalls(TransactWriteCommand)
      .map((c) => c.args[0].input.TransactItems!)
      .find((items) => items.some((i) => i.Delete));
    expect(accept).toBeDefined();
    expect(
      accept!.some((i) => i.Put?.Item?.PK === 'VAULT#v2' && i.Put.Item.SK === 'MEMBER#u1'),
    ).toBe(true);
    expect(accept!.find((i) => i.Delete)!.Delete!.Key).toEqual({
      PK: 'INVITE#marco@gmail.com',
      SK: 'VAULT#v2',
    });
    expect(allItems.length).toBeGreaterThan(0);
    expect(res.vaults.map((v) => v.id)).toContain('v2');
    expect(res.vaults.find((v) => v.id === 'v2')).toEqual({
      id: 'v2',
      name: 'Shared',
      role: 'editor',
    });
  });

  it('acceptance deletes the vault-side invite mirror in the same transaction', async () => {
    ddb.on(GetCommand).resolves({});
    ddb.on(GetCommand, { Key: { PK: 'VAULT#v2', SK: 'META' } }).resolves({
      Item: { PK: 'VAULT#v2', SK: 'META', id: 'v2', name: 'Renamed', ownerId: 'u0' },
    });
    ddb.on(QueryCommand, { KeyConditionExpression: 'PK = :pk' }).resolves({
      Items: [
        {
          PK: 'INVITE#marco@gmail.com',
          SK: 'VAULT#v2',
          vaultId: 'v2',
          role: 'viewer',
          vaultName: 'Shared',
        },
      ],
    });
    ddb.on(TransactWriteCommand).resolves({});

    const res = await bootstrapUser(me);

    const accept = ddb
      .commandCalls(TransactWriteCommand)
      .map((c) => c.args[0].input.TransactItems!)
      .find((items) => items.some((i) => i.Delete))!;
    expect(accept.filter((i) => i.Delete).map((i) => i.Delete!.Key)).toEqual([
      { PK: 'INVITE#marco@gmail.com', SK: 'VAULT#v2' },
      { PK: 'VAULT#v2', SK: 'INVITE#marco@gmail.com' },
    ]);
    // The vault was renamed after the invite: the membership takes the current name.
    const put = accept.find((i) => i.Put)!.Put!.Item!;
    expect(put).toMatchObject({ SK: 'MEMBER#u1', vaultName: 'Renamed', role: 'viewer' });
    expect(res.vaults.find((v) => v.id === 'v2')).toEqual({
      id: 'v2',
      name: 'Renamed',
      role: 'viewer',
    });
  });

  it('skips invites when email unverified', async () => {
    ddb.on(GetCommand).resolves({});
    ddb.on(QueryCommand).resolves({ Items: [] });
    ddb.on(TransactWriteCommand).resolves({});

    await bootstrapUser({ ...me, emailVerified: false });

    const inviteQueries = ddb
      .commandCalls(QueryCommand)
      .filter((c) =>
        String(c.args[0].input.ExpressionAttributeValues?.[':pk']).startsWith('INVITE#'),
      );
    expect(inviteQueries).toHaveLength(0);
  });

  it('bootstrapUser race: TransactionConflict retries and returns the winner’s state', async () => {
    ddb
      .on(GetCommand)
      .resolvesOnce({})
      .resolves({
        Item: {
          PK: 'USER#u1',
          SK: 'PROFILE',
          id: 'u1',
          email: 'marco@gmail.com',
          name: 'Marco',
          emailVerified: true,
        },
      });
    ddb
      .on(QueryCommand, { IndexName: 'GSI1' })
      .resolves({ Items: [memberItem('v1', 'My Notes', 'owner')] });
    ddb.on(QueryCommand, { KeyConditionExpression: 'PK = :pk' }).resolves({ Items: [] });
    ddb.on(TransactWriteCommand).rejects(
      Object.assign(new Error('conflict'), {
        name: 'TransactionCanceledException',
        CancellationReasons: [{ Code: 'TransactionConflict' }, { Code: 'None' }, { Code: 'None' }],
      }),
    );

    const res = await bootstrapUser(me);

    expect(res.vaults).toEqual([{ id: 'v1', name: 'My Notes', role: 'owner' }]);
    expect(ddb.commandCalls(GetCommand).every((c) => c.args[0].input.ConsistentRead === true)).toBe(
      true,
    );
  });

  it('stores emailVerified and indexes EMAIL# only for verified emails', async () => {
    ddb.on(GetCommand).resolves({});
    ddb.on(QueryCommand).resolves({ Items: [] });
    ddb.on(TransactWriteCommand).resolves({});

    await bootstrapUser({ ...me, emailVerified: false });
    const unverified = ddb
      .commandCalls(TransactWriteCommand)[0]!
      .args[0].input.TransactItems!.find((i) => i.Put?.Item?.SK === 'PROFILE')!.Put!.Item!;
    expect(unverified.emailVerified).toBe(false);
    expect(unverified.GSI1PK).toBeUndefined();

    ddb.reset();
    ddb.on(GetCommand).resolves({});
    ddb.on(QueryCommand).resolves({ Items: [] });
    ddb.on(TransactWriteCommand).resolves({});
    await bootstrapUser(me);
    const verified = ddb
      .commandCalls(TransactWriteCommand)[0]!
      .args[0].input.TransactItems!.find((i) => i.Put?.Item?.SK === 'PROFILE')!.Put!.Item!;
    expect(verified).toMatchObject({ emailVerified: true, GSI1PK: 'EMAIL#marco@gmail.com' });
  });
});

describe('refreshMe (returning user)', () => {
  const profile = { id: 'u1', email: 'marco@gmail.com', name: 'Marco', emailVerified: true };

  it('accepts invites that arrived after first login and merges them into vaults', async () => {
    ddb.on(QueryCommand, { KeyConditionExpression: 'PK = :pk' }).resolves({
      Items: [
        {
          PK: 'INVITE#marco@gmail.com',
          SK: 'VAULT#v2',
          vaultId: 'v2',
          role: 'viewer',
          vaultName: 'Shared',
        },
      ],
    });
    // GSI1 is eventually consistent: the just-accepted membership may not be visible yet.
    ddb
      .on(QueryCommand, { IndexName: 'GSI1' })
      .resolves({ Items: [memberItem('v1', 'My Notes', 'owner')] });
    ddb.on(TransactWriteCommand).resolves({});

    const res = await refreshMe(profile);

    expect(res.user).toEqual({ id: 'u1', email: 'marco@gmail.com', name: 'Marco' });
    expect(res.vaults).toEqual([
      { id: 'v1', name: 'My Notes', role: 'owner' },
      { id: 'v2', name: 'Shared', role: 'viewer' },
    ]);
  });

  it('never queries invites for an unverified profile', async () => {
    ddb.on(QueryCommand).resolves({ Items: [] });
    await refreshMe({ ...profile, emailVerified: false });
    const inviteQueries = ddb
      .commandCalls(QueryCommand)
      .filter((c) =>
        String(c.args[0].input.ExpressionAttributeValues?.[':pk']).startsWith('INVITE#'),
      );
    expect(inviteQueries).toHaveLength(0);
  });
});

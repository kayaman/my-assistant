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
const { bootstrapUser } = await import('../src/repo/users');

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
    ddb.on(GetCommand).resolves({});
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
});

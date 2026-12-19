import { TransactionCanceledException } from '@aws-sdk/client-dynamodb';
import {
  BatchGetCommand,
  DynamoDBDocumentClient,
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
} from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it } from 'vitest';

process.env.TABLE_NAME = 'T';
const { bootstrapUser, refreshMe } = await import('../src/repo/users');
const { txRetry } = await import('../src/db/tx');
txRetry.sleep = async () => {};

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

beforeEach(() => {
  ddb.reset();
  // M9: vault settings come from META (BatchGet); none stored = defaults.
  ddb.on(BatchGetCommand).resolves({ Responses: { T: [] } });
});

describe('bootstrapUser', () => {
  it('creates user, default vault "My Prompts", owner member on first call', async () => {
    ddb.on(GetCommand).resolves({});
    ddb.on(QueryCommand).resolves({ Items: [] });
    ddb.on(TransactWriteCommand).resolves({});

    const res = await bootstrapUser(me);

    const tx = ddb.commandCalls(TransactWriteCommand);
    expect(tx).toHaveLength(1);
    const items = tx[0]!.args[0].input.TransactItems!;
    // profile, default vault, owner member, tombstone check, personal team, its member row.
    expect(items).toHaveLength(6);
    // A tombstone (deleted account) blocks re-creation atomically.
    expect(items[3]!.ConditionCheck).toMatchObject({
      Key: { PK: 'USER#u1', SK: 'DELETED' },
      ConditionExpression: 'attribute_not_exists(PK)',
    });
    const userPut = items.find((i) => i.Put?.Item?.SK === 'PROFILE')!.Put!;
    expect(userPut.ConditionExpression).toBe('attribute_not_exists(PK)');
    expect(userPut.Item).toMatchObject({ PK: 'USER#u1', email: 'marco@gmail.com', name: 'Marco' });
    expect(res.user).toEqual({ id: 'u1', email: 'marco@gmail.com', name: 'Marco' });
    expect(res.vaults).toHaveLength(1);
    expect(res.vaults[0]).toMatchObject({ name: 'My Prompts', role: 'owner' });
    expect(items.map((i) => i.Put?.Item?.type).filter(Boolean)).toEqual(
      expect.arrayContaining(['Team', 'TeamMember']),
    );
  });

  it('a tombstoned (deleted) account is not re-created: 401 account_deleted', async () => {
    ddb.on(GetCommand).resolves({});
    ddb.on(QueryCommand).resolves({ Items: [] });
    ddb.on(TransactWriteCommand).rejects(
      new TransactionCanceledException({
        message: 'cancelled',
        $metadata: {},
        CancellationReasons: [
          { Code: 'None' },
          { Code: 'None' },
          { Code: 'None' },
          { Code: 'ConditionalCheckFailed' },
        ],
      }),
    );

    await expect(bootstrapUser(me)).rejects.toMatchObject({
      status: 401,
      error: 'account_deleted',
    });
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(1);
  });

  it('is idempotent when profile exists', async () => {
    ddb.on(GetCommand).resolves({
      Item: { PK: 'USER#u1', SK: 'PROFILE', id: 'u1', email: 'marco@gmail.com', name: 'Marco' },
    });
    ddb.on(QueryCommand).resolves({ Items: [memberItem('v1', 'My Notes', 'owner')] });

    const res = await bootstrapUser(me);

    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
    expect(res.vaults).toMatchObject([{ id: 'v1', name: 'My Notes', role: 'owner' }]);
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

    expect(res.vaults).toMatchObject([{ id: 'v1', name: 'My Notes', role: 'owner' }]);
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
    expect(res.vaults.find((v) => v.id === 'v2')).toMatchObject({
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
    expect(res.vaults.find((v) => v.id === 'v2')).toMatchObject({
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

    expect(res.vaults).toMatchObject([{ id: 'v1', name: 'My Notes', role: 'owner' }]);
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
    expect(res.vaults).toMatchObject([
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

describe('acceptInvites: races with the owner and with existing memberships', () => {
  const profile = { id: 'u1', email: 'marco@gmail.com', name: 'Marco', emailVerified: true };
  const invite = (vaultId: string, role: string) => ({
    PK: 'INVITE#marco@gmail.com',
    SK: `VAULT#${vaultId}`,
    vaultId,
    role,
    vaultName: `Vault ${vaultId}`,
  });
  type Items = { Put?: { Item?: Record<string, unknown> }; Delete?: { Key?: unknown } }[];
  const txCalls = () => ddb.commandCalls(TransactWriteCommand);
  /** A cancellation whose reason is `code` at the items `which` picks, None elsewhere. */
  const cancelAt = (
    items: Items,
    which: (i: Items[number]) => boolean,
    code = 'ConditionalCheckFailed',
  ) =>
    Object.assign(new Error('cancelled'), {
      name: 'TransactionCanceledException',
      CancellationReasons: items.map((i) => ({ Code: which(i) ? code : 'None' })),
    });
  const isMemberPut = (i: Items[number]) => i.Put?.Item?.SK === 'MEMBER#u1';
  const isInviteDelete = (i: Items[number]) =>
    (i.Delete?.Key as { PK?: string } | undefined)?.PK === 'INVITE#marco@gmail.com';
  const invitesAre = (...items: Record<string, unknown>[]) =>
    ddb.on(QueryCommand, { KeyConditionExpression: 'PK = :pk' }).resolves({ Items: items });
  const membershipsAre = (...items: Record<string, unknown>[]) =>
    ddb.on(QueryCommand, { IndexName: 'GSI1' }).resolves({ Items: items });

  it('reads invites consistently and conditions every write of the acceptance', async () => {
    invitesAre(invite('v2', 'editor'));
    membershipsAre();
    ddb.on(TransactWriteCommand).resolves({});

    await refreshMe(profile);

    const q = ddb
      .commandCalls(QueryCommand)
      .find(
        (c) => c.args[0].input.ExpressionAttributeValues?.[':pk'] === 'INVITE#marco@gmail.com',
      )!;
    expect(q.args[0].input.ConsistentRead).toBe(true);

    const items = txCalls()[0]!.args[0].input.TransactItems!;
    const put = items.find((i) => i.Put)!.Put!;
    expect(put.ConditionExpression).toBe('attribute_not_exists(PK)');
    const [inv, mirror] = items.filter((i) => i.Delete).map((i) => i.Delete!);
    expect(inv!.Key).toEqual({ PK: 'INVITE#marco@gmail.com', SK: 'VAULT#v2' });
    expect(inv!.ConditionExpression).toBe('attribute_exists(PK) AND #role = :role');
    expect(inv!.ExpressionAttributeNames).toEqual({ '#role': 'role' });
    expect(inv!.ExpressionAttributeValues).toEqual({ ':role': 'editor' });
    expect(mirror!.Key).toEqual({ PK: 'VAULT#v2', SK: 'INVITE#marco@gmail.com' });
    expect(mirror!.ConditionExpression).toBe('attribute_exists(PK)');
  });

  it('a member already in the vault keeps their role; the stale invite and mirror go away', async () => {
    invitesAre(invite('v2', 'editor'));
    // The owner downgraded the member to viewer after the invite raced their first login.
    membershipsAre(memberItem('v2', 'Vault v2', 'viewer'));
    ddb.on(TransactWriteCommand).callsFake((input: { TransactItems: Items }) => {
      if (input.TransactItems.some(isMemberPut)) throw cancelAt(input.TransactItems, isMemberPut);
      return {};
    });

    const res = await refreshMe(profile);

    expect(txCalls()).toHaveLength(2);
    const cleanup = txCalls()[1]!.args[0].input.TransactItems!;
    // The member is not touched at all.
    expect(cleanup.every((i) => i.Delete)).toBe(true);
    expect(cleanup.map((i) => i.Delete!.Key)).toEqual([
      { PK: 'INVITE#marco@gmail.com', SK: 'VAULT#v2' },
      { PK: 'VAULT#v2', SK: 'INVITE#marco@gmail.com' },
    ]);
    expect(cleanup[0]!.Delete!.ConditionExpression).toBe('attribute_exists(PK) AND #role = :role');
    expect(cleanup[0]!.Delete!.ExpressionAttributeValues).toEqual({ ':role': 'editor' });
    expect(cleanup[1]!.Delete!.ConditionExpression).toBe('attribute_exists(PK)');
    // The real role, from the membership, not the invite's.
    expect(res.vaults).toMatchObject([{ id: 'v2', name: 'Vault v2', role: 'viewer' }]);
  });

  it('an invite changed or cancelled since it was read is skipped; the rest go through', async () => {
    invitesAre(invite('v2', 'editor'), invite('v3', 'viewer'));
    membershipsAre(memberItem('v1', 'My Notes', 'owner'));
    ddb.on(TransactWriteCommand).callsFake((input: { TransactItems: Items }) => {
      if (input.TransactItems.some((i) => i.Put?.Item?.vaultId === 'v2'))
        throw cancelAt(input.TransactItems, isInviteDelete);
      return {};
    });

    const res = await refreshMe(profile);

    // Only the two acceptance attempts: no cleanup and no member write for v2.
    expect(txCalls()).toHaveLength(2);
    expect(res.vaults).toMatchObject([
      { id: 'v1', name: 'My Notes', role: 'owner' },
      { id: 'v3', name: 'Vault v3', role: 'viewer' },
    ]);
  });

  it('an invite to a vault being deleted is not accepted and is dropped', async () => {
    invitesAre(invite('v2', 'editor'));
    membershipsAre();
    const isVaultCheck = (i: Items[number]) =>
      (i as { ConditionCheck?: { Key?: { SK?: string } } }).ConditionCheck?.Key?.SK === 'META';
    ddb.on(TransactWriteCommand).callsFake((input: { TransactItems: Items }) => {
      if (input.TransactItems.some(isMemberPut)) throw cancelAt(input.TransactItems, isVaultCheck);
      return {};
    });

    const res = await refreshMe(profile);

    const first = txCalls()[0]!.args[0].input.TransactItems!;
    expect(first.find((i) => i.ConditionCheck)!.ConditionCheck).toEqual({
      TableName: 'T',
      Key: { PK: 'VAULT#v2', SK: 'META' },
      ConditionExpression: 'attribute_exists(PK) AND attribute_not_exists(deleting)',
    });
    expect(res.vaults).toEqual([]);
    const cleanup = txCalls()[1]!.args[0].input.TransactItems!;
    expect(cleanup.map((i) => i.Delete!.Key)).toEqual([
      { PK: 'INVITE#marco@gmail.com', SK: 'VAULT#v2' },
      { PK: 'VAULT#v2', SK: 'INVITE#marco@gmail.com' },
    ]);
  });

  it('an unexpected error on one invite is logged and does not fail /me', async () => {
    invitesAre(invite('v2', 'editor'), invite('v3', 'viewer'));
    membershipsAre(memberItem('v1', 'My Notes', 'owner'));
    ddb.on(TransactWriteCommand).callsFake((input: { TransactItems: Items }) => {
      if (input.TransactItems.some((i) => i.Put?.Item?.vaultId === 'v2')) throw new Error('boom');
      return {};
    });

    const res = await refreshMe(profile);

    expect(res.vaults.map((v) => v.id)).toEqual(['v1', 'v3']);
  });

  it('retries a TransactionConflict', async () => {
    invitesAre(invite('v2', 'editor'));
    membershipsAre();
    let calls = 0;
    ddb.on(TransactWriteCommand).callsFake((input: { TransactItems: Items }) => {
      if (++calls === 1) throw cancelAt(input.TransactItems, () => true, 'TransactionConflict');
      return {};
    });

    const res = await refreshMe(profile);

    expect(txCalls()).toHaveLength(2);
    expect(res.vaults).toMatchObject([{ id: 'v2', name: 'Vault v2', role: 'editor' }]);
  });
});

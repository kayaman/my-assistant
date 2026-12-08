import { GetCommand } from '@aws-sdk/lib-dynamodb';
import { type Role, roleAtLeast } from '@notes/core';
import { ddb, TABLE } from './db/client';
import { keys } from './db/keys';
import { HttpError } from './http';

/**
 * The one authorization check: 403 unless `sub` is a member of the vault with at least
 * `minRole`, and 401 'account_deleted' once `sub` has a tombstone. The tombstone is read in
 * parallel with the membership because a deleted account keeps its memberships until the
 * asynchronous deletion worker (repo/account.ts) has removed them.
 */
export async function requireRole(vaultId: string, sub: string, minRole: Role): Promise<Role> {
  const { PK, SK } = keys.member(vaultId, sub);
  const [member, tomb] = await Promise.all([
    ddb.send(new GetCommand({ TableName: TABLE, Key: { PK, SK }, ConsistentRead: true })),
    ddb.send(new GetCommand({ TableName: TABLE, Key: keys.tombstone(sub), ConsistentRead: true })),
  ]);
  if (tomb?.Item) throw new HttpError(401, 'account_deleted');
  const role = member?.Item?.role as Role | undefined;
  if (!role || !roleAtLeast(role, minRole)) throw new HttpError(403, 'forbidden');
  return role;
}

import { GetCommand } from '@aws-sdk/lib-dynamodb';
import { type Role, roleAtLeast } from '@notes/core';
import { ddb, TABLE } from './db/client';
import { keys } from './db/keys';
import { HttpError } from './http';

/** The one authorization check: 403 unless `sub` is a member of the vault with at least `minRole`. */
export async function requireRole(vaultId: string, sub: string, minRole: Role): Promise<Role> {
  const { PK, SK } = keys.member(vaultId, sub);
  const { Item } = await ddb.send(
    new GetCommand({ TableName: TABLE, Key: { PK, SK }, ConsistentRead: true }),
  );
  const role = Item?.role as Role | undefined;
  if (!role || !roleAtLeast(role, minRole)) throw new HttpError(403, 'forbidden');
  return role;
}

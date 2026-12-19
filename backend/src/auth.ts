import { GetCommand } from '@aws-sdk/lib-dynamodb';
import { type Role, roleAtLeast } from '@notes/core';
import { queryAll } from './db/batch';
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
  const role = await vaultRole(vaultId, sub);
  if (!role || !roleAtLeast(role, minRole)) throw new HttpError(403, 'forbidden');
  return role;
}

/** The caller's vault role, or undefined when not a member. Tombstoned accounts throw. */
export async function vaultRole(vaultId: string, sub: string): Promise<Role | undefined> {
  const { PK, SK } = keys.member(vaultId, sub);
  const [member, tomb] = await Promise.all([
    ddb.send(new GetCommand({ TableName: TABLE, Key: { PK, SK }, ConsistentRead: true })),
    ddb.send(new GetCommand({ TableName: TABLE, Key: keys.tombstone(sub), ConsistentRead: true })),
  ]);
  if (tomb?.Item) throw new HttpError(401, 'account_deleted');
  return member?.Item?.role as Role | undefined;
}

/** The caller's per-note share role for one note, or undefined (no grant). */
export async function noteShareRole(
  vaultId: string,
  noteId: string,
  sub: string,
): Promise<Role | undefined> {
  const { PK, SK } = keys.noteShare(vaultId, noteId, sub);
  const res = await ddb.send(
    new GetCommand({ TableName: TABLE, Key: { PK, SK }, ConsistentRead: true }),
  );
  return res?.Item?.role as Role | undefined;
}

/** Every per-note grant `sub` holds in a vault: noteId -> role (the filtered-access set). */
export async function noteShareRoles(vaultId: string, sub: string): Promise<Map<string, Role>> {
  try {
    const rows = await queryAll({
      IndexName: 'GSI1',
      KeyConditionExpression: 'GSI1PK = :pk AND begins_with(GSI1SK, :sk)',
      ExpressionAttributeValues: { ':pk': `USER#${sub}`, ':sk': `NOTE-SHARE#${vaultId}#` },
    });
    return new Map(rows.map((r) => [String(r.noteId), r.role as Role]));
  } catch {
    // Fail closed: a failed share lookup grants nothing (the caller gets 403).
    return new Map();
  }
}

/**
 * Vault membership OR an explicit per-note share, at least `minRole`: the effective
 * role is the better of the two. This is what makes a shared note readable/editable by
 * a teammate who is not a member of its library at all.
 */
export async function requireNoteAccess(
  vaultId: string,
  noteId: string,
  sub: string,
  minRole: Role,
): Promise<Role> {
  const [member, share] = await Promise.all([
    vaultRole(vaultId, sub),
    noteShareRole(vaultId, noteId, sub),
  ]);
  const role = member && share ? (roleAtLeast(member, share) ? member : share) : (member ?? share);
  if (!role || !roleAtLeast(role, minRole)) throw new HttpError(403, 'forbidden');
  return role;
}

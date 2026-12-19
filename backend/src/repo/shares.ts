/**
 * Explicit team shares: a library or a single note shared with the owner's team.
 *
 * A share is a snapshot: it grants the team's accepted members *at share time* (later
 * joiners get nothing until the owner shares again). Library shares reuse the vault
 * Member item with a `sharedViaTeamId` tag (so every existing ACL check — requireRole,
 * /api/me, MCP, search — works unchanged); note shares are per-note NoteShare items
 * (see db/keys.ts) checked by `requireNoteAccess` in auth.ts. Removing a teammate
 * revokes only the tagged grants (repo/teams.ts `revokeTeamGrants`); direct member
 * and invite flows (repo/members.ts) are untouched and carry no tag.
 */
import { GetCommand } from '@aws-sdk/lib-dynamodb';
import type { NoteShareEntry, Role, SharedNote, ShareTeamRes } from '@notes/core';
import { batchDelete, batchGet, queryAll } from '../db/batch';
import { ddb, TABLE } from '../db/client';
import { keys } from '../db/keys';
import { canceledAt, transact } from '../db/tx';
import { HttpError } from '../http';
import { getFileItem } from './files';
import { getNoteItem, type NoteItem, readNote } from './notes';
import { acceptedMemberIds, ensureTeam } from './teams';

type Item = Record<string, unknown>;
type GrantRole = Exclude<Role, 'owner'>;

/** Same rule as repo/members.ts validGrantRole (kept local to avoid a module cycle). */
export function validShareRole(input: unknown): GrantRole {
  if (input !== 'editor' && input !== 'viewer') throw new HttpError(400, 'invalid_body');
  return input;
}

async function getItem(key: { PK: string; SK: string }): Promise<Item | undefined> {
  const res = await ddb.send(new GetCommand({ TableName: TABLE, Key: key, ConsistentRead: true }));
  return res?.Item;
}

async function vaultMeta(v: string): Promise<{ name: string; ownerId: string }> {
  const meta = await getItem(keys.vault(v));
  if (!meta || meta.deleting !== undefined) throw new HttpError(404, 'not_found');
  return { name: String(meta.name), ownerId: String(meta.ownerId) };
}

const memberSharePut = (
  v: string,
  vaultName: string,
  sub: string,
  role: GrantRole,
  teamId: string,
) => ({
  Put: {
    TableName: TABLE,
    Item: {
      ...keys.member(v, sub),
      type: 'Member',
      vaultId: v,
      vaultName,
      role,
      userId: sub,
      sharedViaTeamId: teamId,
      sharedBy: teamId,
      createdAt: new Date().toISOString(),
    },
    ConditionExpression: 'attribute_not_exists(PK)',
  },
});

/**
 * Share library `v` with the owner's team at `role`, for the members of right now.
 * Members who already have direct access keep it (and are reported as alreadyMember,
 * untagged — revoking the team share later will not remove their direct access).
 */
export async function shareVaultWithTeam(
  v: string,
  ownerSub: string,
  rawRole: unknown,
): Promise<ShareTeamRes> {
  const role = validShareRole(rawRole);
  const meta = await vaultMeta(v);
  if (meta.ownerId !== ownerSub) throw new HttpError(403, 'forbidden');
  await ensureTeam(ownerSub);
  const granted: string[] = [];
  const alreadyMember: string[] = [];
  for (const uid of await acceptedMemberIds(ownerSub)) {
    if (uid === ownerSub) continue;
    const existing = await getItem(keys.member(v, uid));
    if (existing) {
      // A team-tagged grant can be re-rolled to the new role; a direct one is left alone.
      if (existing.sharedViaTeamId === ownerSub && existing.role !== role) {
        await transact([
          {
            Update: {
              TableName: TABLE,
              Key: keys.member(v, uid),
              UpdateExpression: 'SET #role = :role',
              ConditionExpression: 'attribute_exists(PK) AND #teamId = :teamId',
              ExpressionAttributeNames: { '#role': 'role', '#teamId': 'sharedViaTeamId' },
              ExpressionAttributeValues: { ':role': role, ':teamId': ownerSub },
            },
          },
        ]);
        granted.push(uid);
      } else {
        alreadyMember.push(uid);
      }
      continue;
    }
    try {
      await transact([memberSharePut(v, meta.name, uid, role, ownerSub)]);
      granted.push(uid);
    } catch (err) {
      if (canceledAt(err, 0)) alreadyMember.push(uid);
      else throw err;
    }
  }
  return { vaultId: v, granted, alreadyMember };
}

/** Undo a team library share: delete only memberships granted via this team. */
export async function revokeVaultTeamShare(v: string, ownerSub: string): Promise<void> {
  const meta = await vaultMeta(v);
  if (meta.ownerId !== ownerSub) throw new HttpError(403, 'forbidden');
  const members = await queryAll({
    KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
    ExpressionAttributeValues: { ':pk': `VAULT#${v}`, ':sk': 'MEMBER#' },
  });
  await batchDelete(
    members
      .filter((m) => m.sharedViaTeamId === ownerSub && String(m.userId) !== ownerSub)
      .map((m) => ({ PK: String(m.PK), SK: String(m.SK) })),
  );
}

const noteSharePut = (
  v: string,
  vaultName: string,
  noteId: string,
  sub: string,
  role: GrantRole,
  teamId: string,
) => ({
  Put: {
    TableName: TABLE,
    Item: {
      ...keys.noteShare(v, noteId, sub),
      type: 'NoteShare',
      vaultId: v,
      vaultName,
      noteId,
      userId: sub,
      role,
      sharedViaTeamId: teamId,
      sharedBy: teamId,
      createdAt: new Date().toISOString(),
    },
    ConditionExpression: 'attribute_not_exists(PK)',
  },
});

/** Share one note (and only that note) with the owner's current team members. */
export async function shareNoteWithTeam(
  v: string,
  noteId: string,
  ownerSub: string,
  rawRole: unknown,
): Promise<ShareTeamRes> {
  const role = validShareRole(rawRole);
  const meta = await vaultMeta(v);
  if (meta.ownerId !== ownerSub) throw new HttpError(403, 'forbidden');
  await getNoteItem(v, noteId); // 404 when the note does not exist here
  await ensureTeam(ownerSub);
  const granted: string[] = [];
  const alreadyMember: string[] = [];
  for (const uid of await acceptedMemberIds(ownerSub)) {
    if (uid === ownerSub) continue;
    const existing = await getItem(keys.noteShare(v, noteId, uid));
    if (existing) {
      // A team-tagged grant can be re-rolled to the new role; a direct one is left alone.
      if (existing.sharedViaTeamId === ownerSub && existing.role !== role) {
        await transact([
          {
            Update: {
              TableName: TABLE,
              Key: keys.noteShare(v, noteId, uid),
              UpdateExpression: 'SET #role = :role',
              ConditionExpression: 'attribute_exists(PK) AND #teamId = :teamId',
              ExpressionAttributeNames: { '#role': 'role', '#teamId': 'sharedViaTeamId' },
              ExpressionAttributeValues: { ':role': role, ':teamId': ownerSub },
            },
          },
        ]);
        granted.push(uid);
      } else {
        alreadyMember.push(uid);
      }
      continue;
    }
    try {
      await transact([noteSharePut(v, meta.name, noteId, uid, role, ownerSub)]);
      granted.push(uid);
    } catch (err) {
      if (canceledAt(err, 0)) alreadyMember.push(uid);
      else throw err;
    }
  }
  return { vaultId: v, noteId, granted, alreadyMember };
}

/** Undo a team note share: delete only this note's shares granted via the team. */
export async function revokeNoteTeamShare(
  v: string,
  noteId: string,
  ownerSub: string,
): Promise<void> {
  const meta = await vaultMeta(v);
  if (meta.ownerId !== ownerSub) throw new HttpError(403, 'forbidden');
  const shares = await queryAll({
    KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
    ExpressionAttributeValues: { ':pk': `VAULT#${v}`, ':sk': keys.noteSharePrefix(noteId) },
  });
  await batchDelete(
    shares
      .filter((s) => s.sharedViaTeamId === ownerSub)
      .map((s) => ({ PK: String(s.PK), SK: String(s.SK) })),
  );
}

/** Who a note is shared with (for the share dialog), profiles filled in. */
export async function listNoteShares(v: string, noteId: string): Promise<NoteShareEntry[]> {
  const shares = await queryAll({
    KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
    ExpressionAttributeValues: { ':pk': `VAULT#${v}`, ':sk': keys.noteSharePrefix(noteId) },
  });
  if (!shares.length) return [];
  const profiles = new Map(
    (await batchGet(shares.map((s) => keys.user(String(s.userId))))).map((p) => [String(p.id), p]),
  );
  return shares
    .map((s) => {
      const userId = String(s.userId);
      const p = profiles.get(userId);
      return {
        userId,
        email: String(p?.email ?? ''),
        ...(p?.name ? { name: String(p.name) } : {}),
        role: s.role as GrantRole,
      };
    })
    .sort((a, b) => (a.name ?? a.email).localeCompare(b.name ?? b.email));
}

/**
 * Notes explicitly shared with `sub` (per-note grants only; vault memberships are
 * listVaults' job). Trashed/deleted notes drop out because their Note item is gone.
 */
export async function listSharedNotes(sub: string): Promise<SharedNote[]> {
  const shares = await queryAll({
    IndexName: 'GSI1',
    KeyConditionExpression: 'GSI1PK = :pk AND begins_with(GSI1SK, :sk)',
    ExpressionAttributeValues: { ':pk': `USER#${sub}`, ':sk': 'NOTE-SHARE#' },
  });
  if (!shares.length) return [];
  const [notes, metas] = await Promise.all([
    batchGet(shares.map((s) => keys.note(String(s.vaultId), String(s.noteId)))),
    batchGet([...new Set(shares.map((s) => keys.vault(String(s.vaultId))))]),
  ]);
  const vaultOf = (n: Item) =>
    typeof n.vaultId === 'string' ? n.vaultId : String(n.PK ?? '').replace(/^VAULT#/, '');
  const noteByKey = new Map(notes.map((n) => [`${vaultOf(n)}#${String(n.id)}`, n]));
  const nameByVault = new Map(metas.map((m) => [String(m.id), String(m.name)]));
  const out: SharedNote[] = [];
  for (const s of shares) {
    const n = noteByKey.get(`${String(s.vaultId)}#${String(s.noteId)}`);
    if (!n) continue;
    out.push({
      vaultId: String(s.vaultId),
      vaultName: nameByVault.get(String(s.vaultId)) ?? String(s.vaultName ?? ''),
      noteId: String(s.noteId),
      title: String(n.title ?? ''),
      path: String(n.path ?? ''),
      role: s.role as GrantRole,
    });
  }
  return out.sort((a, b) => a.vaultName.localeCompare(b.vaultName) || a.path.localeCompare(b.path));
}

/**
 * May `sub` read file `fileId` because a note shared with them embeds it? (Files have
 * no shares of their own; the grant follows the embedding note's read access.)
 */
export async function canReadEmbeddedFile(
  v: string,
  fileId: string,
  sub: string,
): Promise<boolean> {
  try {
    return await canReadEmbeddedFileInner(v, fileId, sub);
  } catch {
    return false;
  }
}

async function canReadEmbeddedFileInner(v: string, fileId: string, sub: string): Promise<boolean> {
  let file: Item;
  try {
    file = (await getFileItem(v, fileId)) as Item;
  } catch {
    return false;
  }
  const name = String(file.name ?? '');
  if (!name) return false;
  const shares = await queryAll({
    IndexName: 'GSI1',
    KeyConditionExpression: 'GSI1PK = :pk AND begins_with(GSI1SK, :sk)',
    ExpressionAttributeValues: { ':pk': `USER#${sub}`, ':sk': `NOTE-SHARE#${v}#` },
  });
  if (!shares.length) return false;
  const picks = shares.map((s) => String(s.noteId));
  const items = await batchGet(picks.map((id) => keys.note(v, id)));
  for (const item of items) {
    try {
      const note = await readNote(v, item as NoteItem);
      for (const m of note.body.matchAll(/!\[\[([^\]]+)\]\]/g)) {
        const target = (m[1] ?? '').split('|')[0]?.trim().toLowerCase() ?? '';
        if (target === name.toLowerCase() || target.endsWith(`/${name.toLowerCase()}`)) return true;
      }
    } catch {
      // A share whose note body cannot be read grants nothing here.
    }
  }
  return false;
}

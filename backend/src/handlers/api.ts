import {
  type BacklinksRes,
  type FileMeta,
  type HistoryRes,
  type Member,
  type MembersRes,
  type Note,
  type NoteMeta,
  type NoteSharesRes,
  type NotesBatchRes,
  type PinsRes,
  type PublishRes,
  roleAtLeast,
  type SharedNotesRes,
  type ShareTeamRes,
  type TagsRes,
  type TasksRes,
  type TeamMemberEntry,
  type TeamRes,
  type TrashRes,
  type Tree,
  type VaultSummary,
} from '@notes/core';
import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyResultV2 } from 'aws-lambda';
import { noteShareRoles, requireNoteAccess, requireRole, vaultRole } from '../auth';
import { isDeleted } from '../db/guards';
import {
  claims,
  empty,
  HttpError,
  ifMatch,
  json,
  jsonWithEtag,
  optionalIfMatch,
  readJson,
} from '../http';
import { createFolder, deleteFolder, getTree } from '../repo/folders';
import { changeRole, inviteMember, listMembers, removeMember } from '../repo/members';
import {
  backlinks,
  createNote,
  getNoteItem,
  getVersion,
  listHistory,
  notesBatch,
  parseBatchIds,
  parseVersion,
  readNote,
  restoreNote,
  saveNote,
  tagCounts,
} from '../repo/notes';
import { publishNote, unpublishNote } from '../repo/publish';
import {
  listNoteShares,
  listSharedNotes,
  revokeNoteTeamShare,
  revokeVaultTeamShare,
  shareNoteWithTeam,
  shareVaultWithTeam,
} from '../repo/shares';
import {
  getOwnTeam,
  getTeam,
  inviteToTeam,
  leaveTeam,
  removeOwnTeamMember,
  renameTeam,
} from '../repo/teams';
import {
  emptyTrash,
  listTrash,
  purgeTrashed,
  restoreTrashedFile,
  restoreTrashedNote,
  trashNote,
} from '../repo/trash';
import { createVault, setPins, updateVault } from '../repo/vaults';
import { parseSearchParams, searchVault } from '../search/query';
import { listTasks, parseTaskStatus } from '../search/tasks';
import { fileRoutes } from './files';
import { jobRoutes } from './jobs';
import { mcpConnectionRoutes } from './mcpConnections';

type Event = APIGatewayProxyEventV2WithJWTAuthorizer;
type Ctx = { event: Event; sub: string; params: Record<string, string> };
type Route = (c: Ctx) => Promise<APIGatewayProxyResultV2>;

const vault = (c: Ctx) => c.params.vaultId ?? '';
const note = (c: Ctx) => c.params.noteId ?? '';

/**
 * Access for whole-vault collections (tree, batch, tags, tasks, search): a vault member
 * at viewer+ sees everything; otherwise the caller's per-note shares in this vault are
 * the allowed set (undefined = unrestricted). Neither throws 403.
 */
/** 401 'account_deleted' for the team routes, which have no vault role check of their own. */
async function alive(c: Ctx): Promise<void> {
  if (await isDeleted(c.sub)) throw new HttpError(401, 'account_deleted');
}

async function vaultAccess(c: Ctx): Promise<{ allowed?: Set<string> }> {
  const role = await vaultRole(vault(c), c.sub);
  if (role && roleAtLeast(role, 'viewer')) return {};
  const shares = await noteShareRoles(vault(c), c.sub);
  if (shares.size) return { allowed: new Set(shares.keys()) };
  throw new HttpError(403, 'forbidden');
}

/** Every contract route (packages/core/src/api.ts) except GET /api/me, which has its own Lambda. */
export const routes: Record<string, Route> = {
  'POST /api/vaults': async (c) => {
    const res: VaultSummary = await createVault(c.sub, readJson(c.event).name);
    return json(201, res);
  },

  'PATCH /api/vaults/{vaultId}': async (c) => {
    const role = await requireRole(vault(c), c.sub, 'owner');
    const res: VaultSummary = await updateVault(vault(c), c.sub, role, readJson(c.event));
    return json(200, res);
  },

  'PUT /api/vaults/{vaultId}/pins': async (c) => {
    await requireRole(vault(c), c.sub, 'viewer');
    const res: PinsRes = await setPins(vault(c), c.sub, readJson(c.event));
    return json(200, res);
  },

  'GET /api/vaults/{vaultId}/tree': async (c) => {
    const { allowed } = await vaultAccess(c);
    const res: Tree = await getTree(vault(c), allowed);
    // M10: clients poll this; a matching If-None-Match gets 304.
    return jsonWithEtag(c.event, res);
  },

  'POST /api/vaults/{vaultId}/folders': async (c) => {
    await requireRole(vault(c), c.sub, 'editor');
    const path = await createFolder(vault(c), readJson(c.event).path);
    return json(201, { path });
  },

  'DELETE /api/vaults/{vaultId}/folders': async (c) => {
    await requireRole(vault(c), c.sub, 'editor');
    await deleteFolder(vault(c), c.event.queryStringParameters?.path);
    return empty(204);
  },

  'POST /api/vaults/{vaultId}/notes': async (c) => {
    await requireRole(vault(c), c.sub, 'editor');
    const req = readJson(c.event);
    const res: Note = await createNote(vault(c), c.sub, { path: req.path, body: req.body });
    return json(201, res);
  },

  // M10: bulk download for offline sync (repo/notes.ts notesBatch).
  'POST /api/vaults/{vaultId}/notes-batch': async (c) => {
    const { allowed } = await vaultAccess(c);
    const ids = parseBatchIds(readJson(c.event).ids);
    const res: NotesBatchRes = await notesBatch(vault(c), ids, allowed);
    return json(200, res);
  },

  'GET /api/vaults/{vaultId}/notes/{noteId}': async (c) => {
    await requireNoteAccess(vault(c), note(c), c.sub, 'viewer');
    const res: Note = await readNote(vault(c), await getNoteItem(vault(c), note(c)));
    return json(200, res, { etag: `"${res.version}"` });
  },

  'PUT /api/vaults/{vaultId}/notes/{noteId}': async (c) => {
    await requireNoteAccess(vault(c), note(c), c.sub, 'editor');
    const expected = ifMatch(c.event);
    const req = readJson(c.event);
    const res: NoteMeta = await saveNote(vault(c), c.sub, note(c), expected, {
      body: req.body,
      path: req.path,
    });
    return json(200, res, { etag: `"${res.version}"` });
  },

  'DELETE /api/vaults/{vaultId}/notes/{noteId}': async (c) => {
    await requireRole(vault(c), c.sub, 'editor');
    await trashNote(vault(c), c.sub, note(c), optionalIfMatch(c.event));
    return empty(204);
  },

  'GET /api/vaults/{vaultId}/notes/{noteId}/history': async (c) => {
    await requireNoteAccess(vault(c), note(c), c.sub, 'viewer');
    const res: HistoryRes = { versions: await listHistory(vault(c), note(c)) };
    return json(200, res);
  },

  'GET /api/vaults/{vaultId}/notes/{noteId}/history/{version}': async (c) => {
    await requireNoteAccess(vault(c), note(c), c.sub, 'viewer');
    const res: Note = await getVersion(vault(c), note(c), parseVersion(c.params.version));
    return json(200, res);
  },

  'POST /api/vaults/{vaultId}/notes/{noteId}/restore': async (c) => {
    await requireRole(vault(c), c.sub, 'editor');
    const expected = ifMatch(c.event);
    const version = parseVersion(readJson(c.event).version);
    const res: NoteMeta = await restoreNote(vault(c), c.sub, note(c), expected, version);
    return json(200, res, { etag: `"${res.version}"` });
  },

  'GET /api/vaults/{vaultId}/notes/{noteId}/backlinks': async (c) => {
    await requireNoteAccess(vault(c), note(c), c.sub, 'viewer');
    const all = await backlinks(vault(c), note(c));
    // A share-only caller sees backlinks only among notes they can themselves access.
    const member = await vaultRole(vault(c), c.sub);
    const shares = member ? null : await noteShareRoles(vault(c), c.sub);
    const notes = shares ? all.filter((m) => shares.has(m.id)) : all;
    const res: BacklinksRes = { notes };
    return json(200, res);
  },

  'GET /api/vaults/{vaultId}/tags': async (c) => {
    const { allowed } = await vaultAccess(c);
    const res: TagsRes = { tags: await tagCounts(vault(c), allowed) };
    return json(200, res);
  },

  // M7: sharing (repo/members.ts).
  'GET /api/vaults/{vaultId}/members': async (c) => {
    await requireRole(vault(c), c.sub, 'viewer');
    const res: MembersRes = { members: await listMembers(vault(c)) };
    return json(200, res);
  },

  'POST /api/vaults/{vaultId}/members': async (c) => {
    await requireRole(vault(c), c.sub, 'owner');
    const res: Member = await inviteMember(vault(c), c.sub, readJson(c.event));
    return json(201, res);
  },

  'PATCH /api/vaults/{vaultId}/members/{memberKey}': async (c) => {
    await requireRole(vault(c), c.sub, 'owner');
    const res: Member = await changeRole(vault(c), c.params.memberKey ?? '', readJson(c.event));
    return json(200, res);
  },

  'DELETE /api/vaults/{vaultId}/members/{memberKey}': async (c) => {
    const role = await requireRole(vault(c), c.sub, 'viewer');
    await removeMember(vault(c), c.sub, role, c.params.memberKey ?? '');
    return empty(204);
  },
  // M9: tasks view (search/tasks.ts; built by the indexer).
  'GET /api/vaults/{vaultId}/tasks': async (c) => {
    const { allowed } = await vaultAccess(c);
    const status = parseTaskStatus(c.event.queryStringParameters);
    const res: TasksRes = { tasks: await listTasks(vault(c), status, allowed) };
    return json(200, res);
  },

  // M9: public links (repo/publish.ts; the public routes are handlers/public.ts).
  'POST /api/vaults/{vaultId}/notes/{noteId}/publish': async (c) => {
    await requireRole(vault(c), c.sub, 'editor');
    const res: PublishRes = await publishNote(vault(c), note(c));
    return json(200, res);
  },

  'DELETE /api/vaults/{vaultId}/notes/{noteId}/publish': async (c) => {
    await requireRole(vault(c), c.sub, 'editor');
    await unpublishNote(vault(c), note(c));
    return empty(204);
  },

  // M9: trash (repo/trash.ts).
  'GET /api/vaults/{vaultId}/trash': async (c) => {
    await requireRole(vault(c), c.sub, 'viewer');
    const res: TrashRes = await listTrash(vault(c));
    return json(200, res);
  },

  'POST /api/vaults/{vaultId}/trash/notes/{noteId}/restore': async (c) => {
    await requireRole(vault(c), c.sub, 'editor');
    const res: NoteMeta = await restoreTrashedNote(vault(c), note(c));
    return json(200, res, { etag: `"${res.version}"` });
  },

  'POST /api/vaults/{vaultId}/trash/files/{fileId}/restore': async (c) => {
    await requireRole(vault(c), c.sub, 'editor');
    const res: FileMeta = await restoreTrashedFile(vault(c), c.params.fileId ?? '');
    return json(200, res);
  },

  'DELETE /api/vaults/{vaultId}/trash/notes/{noteId}': async (c) => {
    await requireRole(vault(c), c.sub, 'editor');
    await purgeTrashed(vault(c), 'NOTE', note(c));
    return empty(204);
  },

  'DELETE /api/vaults/{vaultId}/trash/files/{fileId}': async (c) => {
    await requireRole(vault(c), c.sub, 'editor');
    await purgeTrashed(vault(c), 'FILE', c.params.fileId ?? '');
    return empty(204);
  },

  'DELETE /api/vaults/{vaultId}/trash': async (c) => {
    await requireRole(vault(c), c.sub, 'editor');
    await emptyTrash(vault(c));
    return empty(204);
  },

  // M5 attachments (handlers/files.ts).
  ...fileRoutes,
  ...jobRoutes,
  // Claude (MCP) connection approval (handlers/mcpConnections.ts).
  ...mcpConnectionRoutes,
  // Teams (repo/teams.ts + repo/shares.ts). Membership alone grants nothing; only the
  // explicit team shares below (snapshots) create Member/NoteShare grants.
  'GET /api/team': async (c) => {
    await alive(c);
    const res: TeamRes = { team: await getOwnTeam(c.sub) };
    return json(200, res);
  },

  'PATCH /api/team': async (c) => {
    await alive(c);
    const res: TeamRes = { team: await renameTeam(c.sub, readJson(c.event).name) };
    return json(200, res);
  },

  'POST /api/team/invites': async (c) => {
    await alive(c);
    const res: TeamMemberEntry = await inviteToTeam(c.sub, readJson(c.event).email);
    return json(201, res);
  },

  'DELETE /api/team/members/{memberKey}': async (c) => {
    await alive(c);
    await removeOwnTeamMember(c.sub, c.params.memberKey ?? '');
    return empty(204);
  },

  'GET /api/teams/{teamId}': async (c) => {
    await alive(c);
    const res: TeamRes = { team: await getTeam(c.params.teamId ?? '', c.sub) };
    return json(200, res);
  },

  'DELETE /api/teams/{teamId}/membership': async (c) => {
    await alive(c);
    await leaveTeam(c.params.teamId ?? '', c.sub);
    return empty(204);
  },

  'GET /api/shared-notes': async (c) => {
    await alive(c);
    const res: SharedNotesRes = { notes: await listSharedNotes(c.sub) };
    return json(200, res);
  },

  'POST /api/vaults/{vaultId}/shares/team': async (c) => {
    await requireRole(vault(c), c.sub, 'owner');
    const res: ShareTeamRes = await shareVaultWithTeam(vault(c), c.sub, readJson(c.event).role);
    return json(200, res);
  },

  'DELETE /api/vaults/{vaultId}/shares/team': async (c) => {
    await requireRole(vault(c), c.sub, 'owner');
    await revokeVaultTeamShare(vault(c), c.sub);
    return empty(204);
  },

  'POST /api/vaults/{vaultId}/notes/{noteId}/shares/team': async (c) => {
    await requireRole(vault(c), c.sub, 'owner');
    const res: ShareTeamRes = await shareNoteWithTeam(
      vault(c),
      note(c),
      c.sub,
      readJson(c.event).role,
    );
    return json(200, res);
  },

  'DELETE /api/vaults/{vaultId}/notes/{noteId}/shares/team': async (c) => {
    await requireRole(vault(c), c.sub, 'owner');
    await revokeNoteTeamShare(vault(c), note(c), c.sub);
    return empty(204);
  },

  'GET /api/vaults/{vaultId}/notes/{noteId}/shares': async (c) => {
    await requireRole(vault(c), c.sub, 'editor');
    const res: NoteSharesRes = { shares: await listNoteShares(vault(c), note(c)) };
    return json(200, res);
  },

  // M6: full-text search (search/query.ts).
  'GET /api/vaults/{vaultId}/search': async (c) => {
    const { allowed } = await vaultAccess(c);
    const { q, limit } = parseSearchParams(c.event.queryStringParameters);
    return json(200, await searchVault(vault(c), q, limit, allowed));
  },
};

/**
 * A deleted account (tombstone USER#sub / DELETED) gets 401 'account_deleted' everywhere. It
 * is only looked up when a route has already refused the request: such an account has no
 * memberships left (so every vault route fails its role check) and cannot create a vault
 * (createVault's transaction checks for the tombstone), so successful requests never pay the
 * extra read.
 */
async function refusal(sub: string, err: HttpError): Promise<APIGatewayProxyResultV2> {
  if (err.status !== 401 && err.status < 500) {
    try {
      if (await isDeleted(sub)) return json(401, { error: 'account_deleted' });
    } catch (e) {
      console.warn('tombstone lookup failed', e);
    }
  }
  return json(err.status, { error: err.error, ...err.extra });
}

export async function handler(event: Event): Promise<APIGatewayProxyResultV2> {
  const route = routes[event.routeKey];
  if (!route) return json(404, { error: 'not_found' });
  const { sub } = claims(event);
  try {
    // Path parameters are ids and version numbers only (never note paths), so no decoding.
    const params = (event.pathParameters ?? {}) as Record<string, string>;
    return await route({ event, sub, params });
  } catch (err) {
    if (err instanceof HttpError) return refusal(sub, err);
    console.error(err);
    return json(500, { error: 'internal' });
  }
}

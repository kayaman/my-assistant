/**
 * Single-table key schema (table: TABLE_NAME, index GSI1 on GSI1PK/GSI1SK).
 *
 *   Item     PK                 SK                          GSI1PK / GSI1SK
 *   -------  -----------------  --------------------------  ---------------------------------
 *   User     USER#sub           PROFILE                     EMAIL#email / USER (verified only)
 *   Tomb     USER#sub           DELETED                     -
 *            { id, email, username, status: pending|done, requestedAt, cognitoDeletedAt?,
 *              doneAt?, expiresAt? (epoch s, the table's TTL attribute; set only with 'done') }.
 *            Replaces PROFILE in one transaction when the account is deleted; the two never
 *            coexist. While it exists every route answers 401 'account_deleted'. A pending
 *            tombstone never expires: the async worker (repo/account.ts) sets 'done' and the
 *            TTL only once the Cognito user is gone.
 *   McpConn  USER#sub           MCPCONN#<origin_jti>        -
 *            { id (= origin_jti), userId, status: pending|approved|revoked, createdAt,
 *              approvedAt?, revokedAt?, lastUsedAt?, expiresAt (TTL) }. One per Claude
 *              connection (Cognito sign-in of the MCP client; origin_jti survives refreshes).
 *              Tools answer only for approved ones (mcp/connections.ts, repo/mcpConnections.ts).
 *              TTL: pending createdAt + 24 h, approved createdAt + 31 d, revoked revokedAt + 31 d.
 *   Vault    VAULT#v            META                        -
 *            { id, name, ownerId, createdAt, deleting?, deletingAt? }. `deleting` (ISO time) and
 *            `deletingAt` (epoch ms) are set when the owner deletes their account; the vault's
 *            partition and S3 prefix are then purged asynchronously (handlers/purge.ts), META
 *            last and no sooner than UPLOAD_TTL + 5 min after deletingAt.
 *   Member   VAULT#v            MEMBER#sub                  USER#sub / VAULT#v
 *            { vaultId, vaultName (denormalized), role, userId }
 *   Invite   INVITE#email       VAULT#v                     -
 *            { vaultId, vaultName, email, role, invitedBy, createdAt }
 *   InviteMx VAULT#v            INVITE#email                -
 *            { vaultId, email, role, invitedBy, createdAt }. Mirror of the Invite so a vault
 *            can list its pending invites; always written/deleted in the Invite's transaction.
 *   Team     TEAM#ownerSub      META                        -
 *            { id (= ownerSub; one personal team per user), name, ownerId, createdAt }.
 *            Team membership alone grants nothing: libraries/notes are shared explicitly.
 *   TeamMbr  TEAM#ownerSub      MEMBER#sub                  USER#sub / TEAM#ownerSub
 *            { teamId, userId }. The team name is read from META (a user is in few teams).
 *   TeamInv  TINVITE#email      TEAM#ownerSub               -
 *            { teamId, email, invitedBy, createdAt }. Accepted on sign-in when the
 *            verified login email matches (see repo/teams.ts).
 *   TeamInvMx TEAM#ownerSub     INVITE#email                -
 *            Mirror of the TeamInvite so a team can list pending invites.
 *   NoteShare VAULT#v           SHARE#noteId#sub            USER#sub / NOTE-SHARE#v#noteId
 *            { vaultId, vaultName (snapshot), noteId, userId, role (viewer|editor),
 *              sharedViaTeamId?, sharedBy, createdAt }. A per-note grant for a user who
 *              may not be a vault member at all (explicitly shared resources only).
 *   Note     VAULT#v            NOTE#id                     -
 *            { id, path, pathKey, title, tags[], linkTargets[], version, updatedAt,
 *              updatedBy, s3VersionId }. The body lives in DATA_BUCKET at
 *              vaults/{v}/notes/{id}.md; s3VersionId pins the S3 object version that
 *              holds the body of `version` (reads never use "latest").
 *   NoteVer  VAULT#v            NOTEVER#id#<version %08d>   -
 *            { noteId, version, s3VersionId, updatedAt, updatedBy }  (one per saved version)
 *   PathLock VAULT#v            PATH#<pathKey>              -
 *            { noteId }. Unique-path guard (Put with attribute_not_exists(PK)).
 *            pathKey = lowercased path, so paths are unique case-insensitively.
 *   Folder   VAULT#v            FOLDER#<lowercased path>    -
 *            { path } (display case). Ancestors are upserted with if_not_exists on every
 *            note create/rename and folder create.
 *   Tag      VAULT#v            TAG#<tag>#<noteId>          -
 *            { noteId, tag }   (tag lowercase, no '#')
 *   Link     VAULT#v            LINK#<srcId>#<target>       VAULT#v#LINK#<target> / NOTE#<srcId>
 *            { noteId, target }. target = lowercased wikilink target without '.md' and
 *            without heading/alias; it is either a title ('foo') or a path ('a/foo').
 *            Backlinks of a note query GSI1 for its title key and its path key (sans .md).
 *   File     VAULT#v            FILE#id                     -
 *            { id, name, folder, nameKey, size, contentType, status: pending|ready,
 *              createdAt, createdBy }. The bytes live in DATA_BUCKET at vaults/{v}/files/{id};
 *              the browser uploads them with a presigned POST, /complete flips status to ready.
 *              M11b: `folder` ('' = root) is missing on items written before M11b (= root).
 *   FileName VAULT#v            FILENAME#<nameKey>          -
 *            { fileId }. Unique-name guard (Put with attribute_not_exists(PK)), written in
 *            the same transaction as the File item. nameKey = lowercased '<folder>/<name>',
 *            or just the lowercased name at the root (the pre-M11b key, so nothing migrates).
 *            Names never contain '/', so root and folder keys cannot collide.
 *
 *   Trashed  VAULT#v            TRASH#NOTE#id | TRASH#FILE#id  -
 *            (M9) The Note / File item moved aside by DELETE, plus { deletedAt (ISO),
 *            deletedBy, expiresAt (epoch s, the TTL attribute: deletedAt + 30 d) }. Its
 *            NoteVer items and S3 object versions stay until restore or purge; the PathLock /
 *            FileName, Tag and Link items and any public link (GSI1) are gone. When TTL
 *            removes it, handlers/trashExpiry.ts purges the history and S3 versions.
 *   Note.publicToken (M9): while published, the Note item also carries
 *            GSI1PK = PUBLIC#<token>, GSI1SK = NOTE (looked up by handlers/public.ts).
 *
 * Note.tags / Note.linkTargets mirror exactly the Tag / Link items that exist, so a save can
 * diff old vs new and only write the changes (capped so a transaction stays <= 100 items).
 */
export type Key = { PK: string; SK: string };

const pad = (n: number) => String(n).padStart(8, '0');

export const keys = {
  user: (sub: string): Key => ({ PK: `USER#${sub}`, SK: 'PROFILE' }),
  tombstone: (sub: string): Key => ({ PK: `USER#${sub}`, SK: 'DELETED' }),
  mcpConn: (sub: string, id: string): Key => ({ PK: `USER#${sub}`, SK: `MCPCONN#${id}` }),
  mcpConnPrefix: 'MCPCONN#',
  vault: (id: string): Key => ({ PK: `VAULT#${id}`, SK: 'META' }),
  member: (vaultId: string, sub: string) => ({
    PK: `VAULT#${vaultId}`,
    SK: `MEMBER#${sub}`,
    GSI1PK: `USER#${sub}`,
    GSI1SK: `VAULT#${vaultId}`,
  }),
  invite: (email: string, vaultId: string): Key => ({
    PK: `INVITE#${email}`,
    SK: `VAULT#${vaultId}`,
  }),
  inviteMirror: (vaultId: string, email: string): Key => ({
    PK: `VAULT#${vaultId}`,
    SK: `INVITE#${email}`,
  }),
  team: (ownerSub: string): Key => ({ PK: `TEAM#${ownerSub}`, SK: 'META' }),
  teamMember: (teamId: string, sub: string) => ({
    PK: `TEAM#${teamId}`,
    SK: `MEMBER#${sub}`,
    GSI1PK: `USER#${sub}`,
    GSI1SK: `TEAM#${teamId}`,
  }),
  teamInvite: (email: string, teamId: string): Key => ({
    PK: `TINVITE#${email}`,
    SK: `TEAM#${teamId}`,
  }),
  teamInviteMirror: (teamId: string, email: string): Key => ({
    PK: `TEAM#${teamId}`,
    SK: `INVITE#${email}`,
  }),
  noteShare: (vaultId: string, noteId: string, sub: string) => ({
    PK: `VAULT#${vaultId}`,
    SK: `SHARE#${noteId}#${sub}`,
    GSI1PK: `USER#${sub}`,
    GSI1SK: `NOTE-SHARE#${vaultId}#${noteId}`,
  }),
  noteSharePrefix: (noteId: string) => `SHARE#${noteId}#`,
  note: (v: string, id: string): Key => ({ PK: `VAULT#${v}`, SK: `NOTE#${id}` }),
  noteVer: (v: string, id: string, version: number): Key => ({
    PK: `VAULT#${v}`,
    SK: `NOTEVER#${id}#${pad(version)}`,
  }),
  noteVerPrefix: (id: string) => `NOTEVER#${id}#`,
  pathLock: (v: string, pathKey: string): Key => ({ PK: `VAULT#${v}`, SK: `PATH#${pathKey}` }),
  folder: (v: string, path: string): Key => ({
    PK: `VAULT#${v}`,
    SK: `FOLDER#${path.toLowerCase()}`,
  }),
  tag: (v: string, tag: string, noteId: string): Key => ({
    PK: `VAULT#${v}`,
    SK: `TAG#${tag}#${noteId}`,
  }),
  link: (v: string, srcId: string, target: string) => ({
    PK: `VAULT#${v}`,
    SK: `LINK#${srcId}#${target}`,
    GSI1PK: `VAULT#${v}#LINK#${target}`,
    GSI1SK: `NOTE#${srcId}`,
  }),
  backlinkPK: (v: string, target: string) => `VAULT#${v}#LINK#${target}`,
  file: (v: string, id: string): Key => ({ PK: `VAULT#${v}`, SK: `FILE#${id}` }),
  fileName: (v: string, nameKey: string): Key => ({
    PK: `VAULT#${v}`,
    SK: `FILENAME#${nameKey}`,
  }),
  trashNote: (v: string, id: string): Key => ({ PK: `VAULT#${v}`, SK: `TRASH#NOTE#${id}` }),
  trashFile: (v: string, id: string): Key => ({ PK: `VAULT#${v}`, SK: `TRASH#FILE#${id}` }),
};

/** DynamoDB TTL attribute of the table (epoch seconds); Tombstone, trash and McpConn items use it. */
export const TTL_ATTR = 'expiresAt';

export const noteObjectKey = (v: string, id: string) => `vaults/${v}/notes/${id}.md`;
export const fileObjectKey = (v: string, id: string) => `vaults/${v}/files/${id}`;
/** Every S3 object of a vault (note bodies, files, search index) lives under this prefix. */
export const vaultPrefix = (v: string) => `vaults/${v}/`;

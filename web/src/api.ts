/**
 * Typed client for the HTTP contract in packages/core/src/api.ts. Every call goes through a
 * `Fetcher` so the same code runs against the real API (`apiFetch`, which adds the Bearer
 * token) and against the dev-only in-memory mock.
 */
import type {
  BacklinksRes,
  ChangeRoleReq,
  ConflictRes,
  CreateFileReq,
  CreateFileRes,
  CreateFolderReq,
  CreateNoteReq,
  CreateVaultReq,
  DeleteAccountReq,
  DeleteAccountRes,
  ExportReq,
  FileMeta,
  FilesRes,
  FileUrlRes,
  HistoryRes,
  ImportReq,
  ImportStartRes,
  InviteReq,
  JobRes,
  McpConnectionRes,
  McpConnectionsRes,
  Me,
  Member,
  MembersRes,
  MoveFileReq,
  MoveFolderReq,
  Note,
  NoteMeta,
  NotesBatchReq,
  NotesBatchRes,
  PinsReq,
  PinsRes,
  PublicNote,
  PublishRes,
  RenameVaultReq,
  RestoreReq,
  SaveNoteReq,
  SearchRes,
  TagsRes,
  TasksRes,
  TrashRes,
  Tree,
  VaultSummary,
} from '@notes/core';
import { notifyAccountDeleted } from './accountEvents';
import { apiFetch } from './auth';
import { getLocale } from './i18n';

export type Fetcher = (path: string, init?: RequestInit) => Promise<Response>;

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(`${status} ${code}`);
    this.name = 'ApiError';
  }
}
/** 400 { error: 'confirm_mismatch' }: DELETE /api/me with a confirm that isn't the account email. */
export class ConfirmMismatchError extends ApiError {}
/** 401 { error: 'account_deleted' }: the account was deleted (here or on another device). */
export class AccountDeletedError extends ApiError {}
/** 403: role too low or not a member of the vault. */
export class ForbiddenError extends ApiError {}
export class NotFoundError extends ApiError {}
/** 409 { error: 'path_taken' } on create, rename or move. */
export class PathTakenError extends ApiError {}
/** 428: the write was sent without If-Match. A client bug, never a user error. */
export class PreconditionRequiredError extends ApiError {}

/** Outcome of a versioned write: the new metadata, or the server's copy on a stale version. */
export type WriteResult =
  | { kind: 'saved'; meta: NoteMeta }
  | { kind: 'conflict'; conflict: ConflictRes };

/** M10: GET tree with If-None-Match. */
export type TreeResult = { kind: 'notModified' } | { kind: 'tree'; tree: Tree; etag?: string };

export type DeleteResult = { kind: 'deleted' } | { kind: 'conflict'; conflict: ConflictRes };

async function errorFor(res: Response): Promise<ApiError> {
  let code = res.statusText || 'error';
  try {
    const body = (await res.json()) as { error?: unknown };
    if (typeof body.error === 'string') code = body.error;
  } catch {
    // non-JSON error body: keep the status text
  }
  switch (res.status) {
    case 400:
      return code === 'confirm_mismatch'
        ? new ConfirmMismatchError(res.status, code)
        : new ApiError(res.status, code);
    case 401:
      if (code !== 'account_deleted') return new ApiError(res.status, code);
      // Any route can say this; the app ends the session locally instead of re-signing in.
      notifyAccountDeleted();
      return new AccountDeletedError(res.status, code);
    case 403:
      return new ForbiddenError(res.status, code);
    case 404:
      return new NotFoundError(res.status, code);
    case 409:
      return code === 'path_taken' ? new PathTakenError(res.status, code) : new ApiError(409, code);
    case 428:
      return new PreconditionRequiredError(res.status, code);
    default:
      return new ApiError(res.status, code);
  }
}

const enc = encodeURIComponent;
const ifMatch = (version: number) => `"${version}"`;

/** Unauthenticated requests (public note pages): plain fetch, never the Bearer token. */
const anonymousFetch: Fetcher = (path, init) => fetch(path, init);

export type TaskFilter = 'open' | 'done' | 'all';

export function createApi(fetcher: Fetcher, publicFetcher: Fetcher = anonymousFetch) {
  async function send(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    if (init.body !== undefined) headers.set('Content-Type', 'application/json');
    const res = await fetcher(path, { ...init, headers });
    if (!res.ok) throw await errorFor(res);
    return res;
  }
  const get = async <T>(path: string): Promise<T> => (await send(path)).json() as Promise<T>;
  const post = async <T>(path: string): Promise<T> =>
    (await send(path, { method: 'POST' })).json() as Promise<T>;
  const del = async (path: string): Promise<void> => {
    await send(path, { method: 'DELETE' });
  };
  const write = async <T>(method: string, path: string, body: unknown): Promise<T> =>
    (await send(path, { method, body: JSON.stringify(body) })).json() as Promise<T>;

  /** The ConflictRes of a stale-version 409, or undefined for any other response. */
  async function versionConflict(res: Response): Promise<ConflictRes | undefined> {
    if (res.status !== 409) return undefined;
    const parsed = (await res
      .clone()
      .json()
      .catch(() => null)) as Partial<ConflictRes> | null;
    return parsed?.error === 'version_conflict' && parsed.current
      ? (parsed as ConflictRes)
      : undefined;
  }

  /** PUT/POST with If-Match; a version_conflict 409 is a result, not an exception. */
  async function versioned(
    method: string,
    path: string,
    version: number,
    body: unknown,
  ): Promise<WriteResult> {
    const res = await fetcher(path, {
      method,
      headers: { 'Content-Type': 'application/json', 'If-Match': ifMatch(version) },
      body: JSON.stringify(body),
    });
    if (res.ok) return { kind: 'saved', meta: (await res.json()) as NoteMeta };
    const conflict = await versionConflict(res);
    if (conflict) return { kind: 'conflict', conflict };
    throw await errorFor(res);
  }

  const vault = (vaultId: string) => `/api/vaults/${enc(vaultId)}`;
  const noteUrl = (vaultId: string, noteId: string) => `${vault(vaultId)}/notes/${enc(noteId)}`;

  return {
    /** `?locale=` only matters on the first sign-in: the starter prompt is written in it. */
    me: () => get<Me>(`/api/me?locale=${enc(getLocale())}`),
    /**
     * Deletes the signed-in account: owned vaults go for everyone, shared ones are left.
     * `confirm` must be the account email (case-insensitive), else ConfirmMismatchError.
     */
    deleteAccount: (confirm: string) =>
      write<DeleteAccountRes>('DELETE', '/api/me', { confirm } satisfies DeleteAccountReq),
    createVault: (req: CreateVaultReq) => write<VaultSummary>('POST', '/api/vaults', req),
    renameVault: (vaultId: string, req: RenameVaultReq) =>
      write<VaultSummary>('PATCH', vault(vaultId), req),
    tree: (vaultId: string) => get<Tree>(`${vault(vaultId)}/tree`),
    /** M10: the tree unless it still matches `etag` (304). */
    treeIfChanged: async (vaultId: string, etag?: string): Promise<TreeResult> => {
      const res = await fetcher(`${vault(vaultId)}/tree`, {
        headers: etag ? { 'If-None-Match': etag } : {},
      });
      if (res.status === 304) return { kind: 'notModified' };
      if (!res.ok) throw await errorFor(res);
      const tree = (await res.json()) as Tree;
      const tag = res.headers.get('ETag');
      return tag ? { kind: 'tree', tree, etag: tag } : { kind: 'tree', tree };
    },
    /** M10: current notes by id; see NotesBatchRes for `missing` and `deferred`. */
    notesBatch: (vaultId: string, ids: string[]) =>
      write<NotesBatchRes>('POST', `${vault(vaultId)}/notes-batch`, {
        ids,
      } satisfies NotesBatchReq),
    createFolder: (vaultId: string, req: CreateFolderReq) =>
      write<{ path: string }>('POST', `${vault(vaultId)}/folders`, req),
    /**
     * M12: move or rename a folder with everything in it (a job). 400 invalid_path, 404
     * folder_not_found, 409 path_taken (PathTakenError) or job_running.
     */
    moveFolder: (vaultId: string, from: string, to: string) =>
      write<JobRes>('POST', `${vault(vaultId)}/folders/move`, {
        from,
        to,
      } satisfies MoveFolderReq),
    deleteFolder: async (vaultId: string, path: string) => {
      await send(`${vault(vaultId)}/folders?path=${enc(path)}`, { method: 'DELETE' });
    },
    createNote: (vaultId: string, req: CreateNoteReq) =>
      write<Note>('POST', `${vault(vaultId)}/notes`, req),
    getNote: async (vaultId: string, noteId: string): Promise<Note> => {
      const res = await send(noteUrl(vaultId, noteId));
      const note = (await res.json()) as Note;
      // The ETag is authoritative for If-Match; the body's version should agree.
      const etag = res.headers.get('ETag')?.match(/^(?:W\/)?"(\d+)"$/);
      return etag?.[1] ? { ...note, version: Number(etag[1]) } : note;
    },
    saveNote: (vaultId: string, noteId: string, version: number, req: SaveNoteReq) =>
      versioned('PUT', noteUrl(vaultId, noteId), version, req),
    /**
     * With `version`, If-Match guards the delete and a stale version comes back as a
     * conflict (the note changed since it was opened). Without it, the delete is unconditional.
     */
    deleteNote: async (
      vaultId: string,
      noteId: string,
      version?: number,
    ): Promise<DeleteResult> => {
      const res = await fetcher(noteUrl(vaultId, noteId), {
        method: 'DELETE',
        headers: version === undefined ? {} : { 'If-Match': ifMatch(version) },
      });
      if (res.ok) return { kind: 'deleted' };
      const conflict = await versionConflict(res);
      if (conflict) return { kind: 'conflict', conflict };
      throw await errorFor(res);
    },
    history: (vaultId: string, noteId: string) =>
      get<HistoryRes>(`${noteUrl(vaultId, noteId)}/history`),
    historyVersion: (vaultId: string, noteId: string, version: number) =>
      get<Note>(`${noteUrl(vaultId, noteId)}/history/${version}`),
    restore: (vaultId: string, noteId: string, currentVersion: number, req: RestoreReq) =>
      versioned('POST', `${noteUrl(vaultId, noteId)}/restore`, currentVersion, req),
    backlinks: (vaultId: string, noteId: string) =>
      get<BacklinksRes>(`${noteUrl(vaultId, noteId)}/backlinks`),
    tags: (vaultId: string) => get<TagsRes>(`${vault(vaultId)}/tags`),
    // M7: sharing. memberKey is a userId or 'invite:<email>'.
    members: (vaultId: string) => get<MembersRes>(`${vault(vaultId)}/members`),
    invite: (vaultId: string, req: InviteReq) =>
      write<Member>('POST', `${vault(vaultId)}/members`, req),
    changeRole: (vaultId: string, memberKey: string, req: ChangeRoleReq) =>
      write<Member>('PATCH', `${vault(vaultId)}/members/${enc(memberKey)}`, req),
    removeMember: async (vaultId: string, memberKey: string) => {
      await send(`${vault(vaultId)}/members/${enc(memberKey)}`, { method: 'DELETE' });
    },

    // M5 attachments
    listFiles: (vaultId: string) => get<FilesRes>(`${vault(vaultId)}/files`),
    /** 409 path_taken (PathTakenError) when the folder has that name (case-insensitive). */
    createFile: (vaultId: string, req: CreateFileReq) =>
      write<CreateFileRes>('POST', `${vault(vaultId)}/files`, req),
    completeFile: async (vaultId: string, fileId: string) =>
      (
        await send(`${vault(vaultId)}/files/${enc(fileId)}/complete`, { method: 'POST' })
      ).json() as Promise<FileMeta>,
    fileUrl: (vaultId: string, fileId: string, opts: { download?: boolean } = {}) =>
      get<FileUrlRes>(
        `${vault(vaultId)}/files/${enc(fileId)}/url${opts.download ? '?download=1' : ''}`,
      ),
    /** M11b: move to another folder ('' = root). 409 path_taken, 404 folder_not_found. */
    moveFile: (vaultId: string, fileId: string, folder: string) =>
      write<FileMeta>('PATCH', `${vault(vaultId)}/files/${enc(fileId)}`, {
        folder,
      } satisfies MoveFileReq),
    deleteFile: async (vaultId: string, fileId: string) => {
      await send(`${vault(vaultId)}/files/${enc(fileId)}`, { method: 'DELETE' });
    },

    /** M6 full-text search. Eventually consistent: hits can lag recent saves by a few seconds. */
    search: async (
      vaultId: string,
      q: string,
      opts: { limit?: number; signal?: AbortSignal } = {},
    ): Promise<SearchRes> => {
      // encodeURIComponent, not URLSearchParams: a '+' for space is not decoded upstream.
      const limit = opts.limit === undefined ? '' : `&limit=${opts.limit}`;
      const res = await send(`${vault(vaultId)}/search?q=${enc(q)}${limit}`, {
        signal: opts.signal,
      });
      return (await res.json()) as SearchRes;
    },

    // M9 trash. DELETE note/file moves to trash; these list, restore and purge.
    trash: (vaultId: string) => get<TrashRes>(`${vault(vaultId)}/trash`),
    /** Restores at the old path, or as '<name> (restored).md' when that is taken. */
    restoreTrashedNote: (vaultId: string, noteId: string) =>
      post<NoteMeta>(`${vault(vaultId)}/trash/notes/${enc(noteId)}/restore`),
    restoreTrashedFile: (vaultId: string, fileId: string) =>
      post<FileMeta>(`${vault(vaultId)}/trash/files/${enc(fileId)}/restore`),
    purgeTrashedNote: (vaultId: string, noteId: string) =>
      del(`${vault(vaultId)}/trash/notes/${enc(noteId)}`),
    purgeTrashedFile: (vaultId: string, fileId: string) =>
      del(`${vault(vaultId)}/trash/files/${enc(fileId)}`),
    emptyTrash: (vaultId: string) => del(`${vault(vaultId)}/trash`),

    /** M9 tasks across the vault; eventually consistent like search. */
    tasks: (vaultId: string, status: TaskFilter = 'open') =>
      get<TasksRes>(`${vault(vaultId)}/tasks?status=${status}`),

    /** M9 pins: replaces the caller's pin list for the vault (max MAX_PINS). */
    setPins: (vaultId: string, noteIds: string[]) =>
      write<PinsRes>('PUT', `${vault(vaultId)}/pins`, { noteIds } satisfies PinsReq),

    // M9 public links.
    publish: (vaultId: string, noteId: string) =>
      post<PublishRes>(`${noteUrl(vaultId, noteId)}/publish`),
    unpublish: (vaultId: string, noteId: string) => del(`${noteUrl(vaultId, noteId)}/publish`),
    /** No sign-in: goes through the public fetcher, which never adds a token. */
    publicNote: async (token: string): Promise<PublicNote> => {
      const res = await publicFetcher(`/api/public/${enc(token)}`);
      if (!res.ok) throw await errorFor(res);
      return (await res.json()) as PublicNote;
    },
    /** Image src for an attachment embedded in a public note (302 to a presigned GET). */
    publicFileUrl: (token: string, name: string) => `/api/public/${enc(token)}/files/${enc(name)}`,

    // M9 export / import jobs.
    /** The vault, or with `folder` only that folder (ExportReq). */
    startExport: (vaultId: string, folder?: string) =>
      folder === undefined
        ? post<JobRes>(`${vault(vaultId)}/export`)
        : write<JobRes>('POST', `${vault(vaultId)}/export`, { folder } satisfies ExportReq),
    /** A presigned POST for the zip; then startImport. */
    createImport: (vaultId: string, size: number) =>
      write<ImportStartRes>('POST', `${vault(vaultId)}/import`, { size } satisfies ImportReq),
    startImport: (vaultId: string, jobId: string) =>
      post<JobRes>(`${vault(vaultId)}/import/${enc(jobId)}/start`),
    job: (vaultId: string, jobId: string) => get<JobRes>(`${vault(vaultId)}/jobs/${enc(jobId)}`),

    // Claude (MCP) connection approval.
    mcpConnections: () => get<McpConnectionsRes>('/api/mcp/connections'),
    approveMcpConnection: (id: string) =>
      post<McpConnectionRes>(`/api/mcp/connections/${enc(id)}/approve`),
    revokeMcpConnection: (id: string) =>
      post<McpConnectionRes>(`/api/mcp/connections/${enc(id)}/revoke`),
  };
}

export type Api = ReturnType<typeof createApi>;

/** The app-wide client. The dev mock swaps the fetcher before the app renders. */
export let api: Api = createApi(apiFetch);
/** Used for signed-in and public requests alike (the mock has no tokens). */
export function setApiFetcher(fetcher: Fetcher): void {
  api = createApi(fetcher, fetcher);
}

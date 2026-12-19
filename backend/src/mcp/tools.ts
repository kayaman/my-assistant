/**
 * The notes tools. Each one calls the same repo functions as the HTTP API (handlers/api.ts) in
 * process, as the token's `sub`, so writes get the same version guard, history, indexing and
 * relink paths. Refusals come back as `isError` results with plain, actionable text;
 * unexpected errors are logged and reported generically.
 */
import type { McpServer } from '@modelcontextprotocol/server';
import {
  applyTemplate,
  BOARD_PATH,
  type BoardCard,
  type BoardColumn,
  boardId,
  DEFAULT_VAULT_SETTINGS,
  dailyNotePath,
  type Job,
  linkedTask,
  moveColumn,
  type Note,
  type NoteMeta,
  PROMPTS_FOLDER,
  parentFolder,
  pathKey,
  promptFileNames,
  promptWithDescription,
  roleAtLeast,
  SKILLS_FOLDER,
  skillName,
  skillNote,
  skillProblems,
  toggleTaskLine,
  visibleColumn,
} from '@notes/core';
import { z } from 'zod';
import { isDeleted } from '../db/guards';
import { HttpError } from '../http';
import { jobStatus, startMove } from '../jobs/api';
import { getJob } from '../jobs/store';
import { titleFromPath } from '../lib/parse';
import { fileFolder } from '../repo/files';
import { getTree } from '../repo/folders';
import {
  backlinks,
  createNote,
  getNoteItem,
  moveNote,
  readNote,
  saveNote,
  tagCounts,
} from '../repo/notes';
import { listSharedNotes } from '../repo/shares';
import { listVaults } from '../repo/users';
import { settingsOf } from '../repo/vaults';
import { MAX_LIMIT, searchVault } from '../search/query';
import { listTasks } from '../search/tasks';
import { readAttachment } from './attachments';
import {
  applyChecklistPatch,
  createBoardNote,
  linkBoardTaskOp,
  listLibraryBoards,
  loadSourceNotes,
  moveBoardCardOp,
  mutateBoard,
  renderBoardState,
  resolveBoard,
  resolveCard,
  resolveColumn,
  resolveLabelIds,
} from './board';
import type { PromptBlock } from './promptFiles';
import { collectPrompts, pickPrompt, promptContent } from './prompts';
import {
  ACCOUNT_DELETED,
  noteIdAtPath,
  pickLibrary,
  resolveNote,
  resolveVault,
  ToolError,
  type VaultRef,
} from './resolve';
import { collectSkills, pickSkill, readSkillFile, renderSkill } from './skills';

/** Test seams: a hook between read and write of the read-modify-write tools, the clock, sleep. */
export const mcpHooks = {
  beforeWrite: async (): Promise<void> => {},
  now: (): Date => new Date(),
  sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
};

/** move_folder polls its job `movePolls` times, `pollMs` apart (~20 s; McpFn has 29 s). */
export const mcpLimits = { movePolls: 20, pollMs: 1000 };

/** read_note returns at most this many characters of the body. */
export const MAX_BODY_CHARS = 100_000;
/** list_notes returns at most this many notes. */
export const MAX_LIST_NOTES = 2_000;
/** Attempts of append_to_note / set_task when the note keeps changing underneath. */
export const WRITE_ATTEMPTS = 3;

type Result = { content: ({ type: 'text'; text: string } | PromptBlock)[]; isError?: boolean };

const ok = (data: unknown): Result => ({ content: [{ type: 'text', text: JSON.stringify(data) }] });
const fail = (text: string): Result => ({ content: [{ type: 'text', text }], isError: true });
const quoted = (s: string) => JSON.stringify(s);

const HTTP_MESSAGES: Record<string, string> = {
  account_deleted: ACCOUNT_DELETED,
  forbidden: 'You do not have access to this library (any more).',
  note_not_found:
    'The note no longer exists (it may have been moved to the trash). Use list_notes or search_notes to find it.',
  path_taken:
    'A note already exists at that path. Choose another path, or change the existing note with update_note or append_to_note.',
  invalid_path:
    "Invalid note path. Use a library-relative path like 'Folder/Note.md'; no segment may start with '.' or contain : * ? \" < > |.",
  too_large: 'The note would exceed the 1 MB size limit; nothing was saved.',
  busy: 'The library is busy; nothing was saved. Try again in a moment.',
  invalid_body: 'Invalid note body.',
};

/** Runs a tool body, turning refusals into isError results. */
async function run(tool: string, fn: () => Promise<Result>): Promise<Result> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ToolError) return fail(err.message);
    if (err instanceof HttpError) {
      return fail(HTTP_MESSAGES[err.error] ?? `The request was refused (${err.error}).`);
    }
    console.error(`mcp tool ${tool} failed`, err);
    return fail('Unexpected server error. Try again later.');
  }
}

/**
 * Creates the note at `path` (create_note, save_prompt). A taken path is the error `taken`;
 * an invalid one is `invalid` when given (else the generic invalid-path message).
 */
async function createAt(
  vaultId: string,
  sub: string,
  path: string,
  body: string,
  errors: { taken: string; invalid?: string },
): Promise<Note> {
  try {
    return await createNote(vaultId, sub, { path, body });
  } catch (err) {
    if (err instanceof HttpError && err.error === 'path_taken') throw new ToolError(errors.taken);
    if (err instanceof HttpError && err.error === 'invalid_path' && errors.invalid) {
      throw new ToolError(errors.invalid);
    }
    throw err;
  }
}

const meta = (n: NoteMeta) => ({
  id: n.id,
  path: n.path,
  title: n.title,
  version: n.version,
  tags: n.tags,
  updatedAt: n.updatedAt,
});

function noteOut(n: Note) {
  const truncated = n.body.length > MAX_BODY_CHARS;
  return {
    ...meta(n),
    updatedBy: n.updatedBy,
    body: truncated ? n.body.slice(0, MAX_BODY_CHARS) : n.body,
    ...(truncated
      ? {
          truncated: true,
          totalChars: n.body.length,
          note: `Only the first ${MAX_BODY_CHARS} characters are shown. Do not pass this body to update_note (the rest would be lost); use append_to_note or set_task instead.`,
        }
      : {}),
  };
}

const isConflict = (err: unknown) => err instanceof HttpError && err.error === 'version_conflict';

/** `body` + `sep` + `text`, keeping one trailing newline if the body had one. */
export function appendText(body: string, text: string, sep: string): string {
  if (!body.trim()) return text;
  const trailing = /\n*$/.exec(body)?.[0] ?? '';
  return `${body.slice(0, body.length - trailing.length)}${sep}${text}${trailing ? '\n' : ''}`;
}

/** `now` as a local Date whose fields are its UTC fields (Lambda runs in UTC anyway). */
export function utcFields(now: Date): Date {
  return new Date(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
    now.getUTCHours(),
    now.getUTCMinutes(),
    now.getUTCSeconds(),
  );
}

function parseDay(s: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  // Years 0-99 would be read as 19xx by the Date constructor; no daily note is that old.
  const year = m ? Number(m[1]) : 0;
  const d = m && year >= 1000 ? new Date(year, Number(m[2]) - 1, Number(m[3]), 12) : undefined;
  if (!m || !d || d.getMonth() !== Number(m[2]) - 1 || d.getDate() !== Number(m[3])) {
    throw new ToolError(
      `Invalid date ${quoted(s)}: use YYYY-MM-DD (year 1000-9999), e.g. 2026-12-31.`,
    );
  }
  return d;
}

const libraryArg = z
  .string()
  .min(1)
  .describe('Library id or name (case-insensitive), as returned by list_libraries.');
/** `vault`, the old name of `library`, still accepted for one release (pickLibrary). */
const vaultAlias = z
  .string()
  .min(1)
  .optional()
  .describe('Old name of "library", still accepted. Pass "library" instead.');
/** A tool's library: `library` is required (pickLibrary), unless the old `vault` is given. */
const libraryArgs = {
  library: libraryArg
    .optional()
    .describe('Library id or name (case-insensitive), as returned by list_libraries. Required.'),
  vault: vaultAlias,
};
const optionalLibraryArgs = {
  library: libraryArg.optional().describe('Only look in this library (id or name).'),
  vault: vaultAlias,
};
const noteArg = z
  .string()
  .min(1)
  .describe(
    'Note id, path inside the library ("Folder/Note.md", ".md" optional) or title ("Note").',
  );
const boardArg = z
  .string()
  .min(1)
  .optional()
  .describe(
    `Board id, path ("${BOARD_PATH}" or "Boards/Name.md") or title. Defaults to "${BOARD_PATH}" (or the sole board).`,
  );

const READ = { readOnlyHint: true, openWorldHint: false } as const;
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false } as const;
/** update_note replaces the whole body, and a repeat with the same version is a conflict. */
const REPLACE = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: false,
} as const;

/** A folder argument: '' (or only slashes) is the root; else an existing folder, stored casing. */
async function existingFolder(vr: VaultRef, input: string): Promise<string> {
  const trimmed = input.trim().replace(/^\/+|\/+$/g, '');
  try {
    return (await fileFolder(vr.id, trimmed)).folder;
  } catch (err) {
    if (err instanceof HttpError && err.error === 'folder_not_found') {
      throw new ToolError(
        `There is no folder ${quoted(trimmed)} in ${quoted(vr.name)}. list_notes shows the folders; creating a note in a new folder (create_note) creates it.`,
      );
    }
    if (err instanceof HttpError && err.error === 'invalid_path') {
      throw new ToolError(
        `Invalid folder path ${quoted(input)}. Use a library-relative path like 'Projects/Archive' ('' for the library root); no segment may start with '.' or contain : * ? " < > |.`,
      );
    }
    throw err;
  }
}

/** Polls a job until it is done or failed, or the wait (mcpLimits) is over. */
async function waitForJob(v: string, id: string): Promise<Job> {
  let job = (await jobStatus(v, id)).job;
  for (
    let i = 1;
    i < mcpLimits.movePolls && (job.status === 'queued' || job.status === 'running');
    i++
  ) {
    await mcpHooks.sleep(mcpLimits.pollMs);
    job = (await jobStatus(v, id)).job;
  }
  return job;
}

/** The move job to wait on: a new one, or the running one when it moves the same folders. */
async function moveJob(vr: VaultRef, sub: string, from: string, to: string): Promise<Job> {
  try {
    return (await startMove(vr.id, sub, { from, to })).job;
  } catch (err) {
    if (!(err instanceof HttpError)) throw err;
    switch (err.error) {
      case 'job_running': {
        const running = await getJob(vr.id, String(err.extra.jobId ?? ''));
        const same = (a: string | undefined, b: string) =>
          a !== undefined && pathKey(a) === pathKey(b.trim().replace(/^\/+|\/+$/g, ''));
        if (running && same(running.from, from) && same(running.to, to)) return running;
        throw new ToolError(
          'Another folder move is still running in this library. Try again in a minute; nothing was changed.',
        );
      }
      case 'folder_not_found':
        throw new ToolError(
          `There is no folder ${quoted(from)} in ${quoted(vr.name)}. list_notes shows the folders.`,
        );
      case 'path_taken':
        throw new ToolError(
          `A folder or note already exists at ${quoted(to)}; folders are never merged. Choose another name, or move the folder inside it (e.g. ${quoted(`${to}/${from.split('/').pop()}`)}). Nothing was changed.`,
        );
      case 'invalid_path':
        throw new ToolError(
          `Invalid move: "from" and "to" must be library-relative folder paths (like 'Projects/Archive'), "to" must differ from "from", and a folder cannot be moved into itself or one of its subfolders. Nothing was changed.`,
        );
      default:
        throw err;
    }
  }
}

export function registerTools(server: McpServer, sub: string): void {
  // ───────────────────────────── reads ─────────────────────────────

  server.registerTool(
    'list_prompts',
    {
      title: 'List saved prompts',
      description:
        'The prompts saved as notes in the "Prompts" folder of your libraries: name, library (as "vault"), path, description and argument names. Run one with run_prompt. Use it when the user asks what prompts they have ("my prompts", "assistant, what can you do?", "meus prompts") or names a prompt you have not seen yet.',
      inputSchema: z.object({ ...optionalLibraryArgs }),
      annotations: READ,
    },
    ({ library, vault }) =>
      run('list_prompts', async () => {
        const ref = library ?? vault;
        const vr = ref ? await resolveVault(sub, ref, 'viewer') : undefined;
        const prompts = await collectPrompts(sub, vr?.id);
        return ok({
          prompts: prompts.map((p) => ({
            name: p.name,
            vault: p.vaultName,
            path: p.path,
            description: p.description,
            arguments: p.args,
            files: promptFileNames(p.text),
          })),
        });
      }),
  );

  server.registerTool(
    'run_prompt',
    {
      title: 'Run a saved prompt',
      description:
        'Runs one of the user\'s saved prompts: returns its instructions with the arguments filled in. Follow the returned text as if the user had typed it. Use it when the user names a saved prompt with "prompt" or "assistant": "prompt apply", "run the apply prompt", "assistant apply", "roda o prompt apply", "assistente apply".',
      inputSchema: z.object({
        name: z
          .string()
          .min(1)
          .describe("The prompt name from list_prompts, or the note's title or path."),
        ...optionalLibraryArgs,
        arguments: z
          .record(z.string(), z.string())
          .optional()
          .describe("Values for the prompt's {{placeholders}}, by name."),
      }),
      annotations: READ,
    },
    ({ name, library, vault, arguments: values }) =>
      run('run_prompt', async () => {
        const ref = library ?? vault;
        const vr = ref ? await resolveVault(sub, ref, 'viewer') : undefined;
        const p = pickPrompt(await collectPrompts(sub, vr?.id), name);
        return { content: await promptContent(p, values ?? {}) };
      }),
  );

  server.registerTool(
    'read_attachment',
    {
      title: 'Read an attachment',
      description:
        'Returns a file attached in a library (uploaded next to the notes and embedded as ![[name]]): images as images, text files as text, other files (PDF, Word, …) as their bytes (base64, with their MIME type). Use it for the files a saved prompt or note embeds. "file" is the file id, its path in the library ("Prompts/cv.pdf") or its name as written in the embed; pass "note" to resolve a bare name the way that note\'s embed does (its folder first).',
      inputSchema: z.object({
        ...libraryArgs,
        file: z.string().min(1).describe('File id, path in the library, or name as in ![[name]].'),
        note: noteArg
          .optional()
          .describe('The note or prompt that embeds the file, to resolve a bare name.'),
      }),
      annotations: READ,
    },
    ({ library, vault, file, note }) =>
      run('read_attachment', async () => {
        const vr = await resolveVault(sub, pickLibrary(library, vault), 'viewer');
        const folder = note ? parentFolder((await resolveNote(vr, note)).path) : '';
        return { content: await readAttachment(vr, file, folder) };
      }),
  );

  /** The caller's libraries under `key`: `libraries` for list_libraries, `vaults` for the old name. */
  const listLibraries = (tool: string, key: 'libraries' | 'vaults') => () =>
    run(tool, async () => {
      if (await isDeleted(sub)) throw new ToolError(ACCOUNT_DELETED);
      const vaults = await listVaults(sub);
      // Libraries reached only through per-note shares: listed with the best share
      // role, marked sharedOnly (only the shared notes are visible there).
      const shared = await listSharedNotes(sub).catch(() => []);
      const mine = new Set(vaults.map((v) => v.id));
      const extra = new Map<string, { id: string; name: string; role: 'viewer' | 'editor' }>();
      for (const s of shared) {
        if (mine.has(s.vaultId)) continue;
        const cur = extra.get(s.vaultId);
        extra.set(s.vaultId, {
          id: s.vaultId,
          name: s.vaultName,
          role: cur?.role === 'editor' || s.role === 'editor' ? 'editor' : 'viewer',
        });
      }
      const all = [
        ...vaults,
        ...[...extra.values()].map((v) => ({ ...v, sharedOnly: true as const })),
      ];
      const settings = await settingsOf(all.map((v) => v.id));
      return ok({
        [key]: all.map((v) => ({
          id: v.id,
          name: v.name,
          role: v.role,
          settings: settings.get(v.id) ?? { ...DEFAULT_VAULT_SETTINGS },
          ...('sharedOnly' in v ? { sharedOnly: true } : {}),
        })),
      });
    });

  server.registerTool(
    'list_libraries',
    {
      title: 'List libraries',
      description:
        'The libraries (note collections) you can access, with your role (viewer: read only; editor/owner: can write) and their daily-note settings.',
      annotations: READ,
    },
    listLibraries('list_libraries', 'libraries'),
  );

  server.registerTool(
    'list_skills',
    {
      title: 'List skills',
      description: `The skills saved in the "${SKILLS_FOLDER}" folder of your libraries (Claude's skill format: a folder with a SKILL.md): name, description, library, path, number of files, and any problems in its frontmatter. Use one with use_skill.`,
      inputSchema: z.object({ ...optionalLibraryArgs }),
      annotations: READ,
    },
    ({ library, vault }) =>
      run('list_skills', async () => {
        const ref = library ?? vault;
        const vr = ref ? await resolveVault(sub, ref, 'viewer') : undefined;
        const skills = await collectSkills(sub, vr?.id);
        return ok({
          skills: skills.map((s) => ({
            name: s.name,
            description: s.description,
            library: s.vaultName,
            path: s.path,
            files: s.files.length,
            problems: s.problems,
          })),
        });
      }),
  );

  server.registerTool(
    'use_skill',
    {
      title: 'Use a skill',
      description:
        "Returns a skill's instructions (its SKILL.md) and the list of its files. Follow the instructions; read a file with read_skill_file only when they need it. Use it when a request matches a skill's description, or when the user asks for a skill by name.",
      inputSchema: z.object({
        skill: z.string().min(1).describe('The skill name from list_skills, or its folder name.'),
        ...optionalLibraryArgs,
      }),
      annotations: READ,
    },
    ({ skill, library, vault }) =>
      run('use_skill', async () => {
        const ref = library ?? vault;
        const vr = ref ? await resolveVault(sub, ref, 'viewer') : undefined;
        const s = pickSkill(await collectSkills(sub, vr?.id), skill);
        return { content: [{ type: 'text', text: renderSkill(s) }] };
      }),
  );

  server.registerTool(
    'read_skill_file',
    {
      title: 'Read a skill file',
      description:
        'Returns one file of a skill, by its path in the skill folder as use_skill lists it ("forms/fields.md"): a note as its text, an attachment the way read_attachment sends it (images as images, text files as text, other files as their bytes; a file too big to include as a link).',
      inputSchema: z.object({
        skill: z.string().min(1).describe('The skill name from list_skills, or its folder name.'),
        path: z.string().min(1).describe('The path of the file in the skill folder.'),
        ...optionalLibraryArgs,
      }),
      annotations: READ,
    },
    ({ skill, path, library, vault }) =>
      run('read_skill_file', async () => {
        const ref = library ?? vault;
        const vr = ref ? await resolveVault(sub, ref, 'viewer') : undefined;
        const s = pickSkill(await collectSkills(sub, vr?.id), skill);
        return { content: await readSkillFile(s, path) };
      }),
  );

  // The old name, kept for one release so a Claude session that read the old tool list still works.
  server.registerTool(
    'list_vaults',
    {
      title: 'List libraries (old name)',
      description:
        'The old name of list_libraries, kept for now: the same list, under "vaults". Use list_libraries.',
      annotations: READ,
    },
    listLibraries('list_vaults', 'vaults'),
  );

  server.registerTool(
    'list_notes',
    {
      title: 'List notes',
      description:
        'Notes of a library (id, path, title, version, tags, updatedAt), sorted by path. Optionally only those inside a folder (any depth) or with a tag.',
      inputSchema: z.object({
        ...libraryArgs,
        folder: z.string().optional().describe('Only notes inside this folder, e.g. "Projects".'),
        tag: z.string().optional().describe('Only notes with this tag, e.g. "work" or "#work".'),
      }),
      annotations: READ,
    },
    ({ library, vault, folder, tag }) =>
      run('list_notes', async () => {
        const vr = await resolveVault(sub, pickLibrary(library, vault), 'viewer');
        const tree = await getTree(vr.id, vr.accessibleIds);
        const f =
          folder
            ?.trim()
            .replace(/^\/+|\/+$/g, '')
            .toLowerCase() ?? '';
        const t = tag?.trim().replace(/^#/, '').toLowerCase() ?? '';
        const inFolder = (p: string) => !f || p.toLowerCase().startsWith(`${f}/`);
        const notes = tree.notes
          .filter((n) => inFolder(n.path))
          .filter((n) => !t || n.tags.some((x) => x.toLowerCase() === t));
        return ok({
          vault: { id: vr.id, name: vr.name },
          folders: tree.folders.filter((p) => inFolder(p)),
          notes: notes.slice(0, MAX_LIST_NOTES).map(meta),
          ...(notes.length > MAX_LIST_NOTES
            ? { truncated: true, total: notes.length, hint: 'Narrow it with folder or tag.' }
            : {}),
        });
      }),
  );

  server.registerTool(
    'read_note',
    {
      title: 'Read a note',
      description: `A note's Markdown body with its id, path, version, tags and updatedAt. Bodies longer than ${MAX_BODY_CHARS} characters are cut (marked truncated).`,
      inputSchema: z.object({ ...libraryArgs, note: noteArg }),
      annotations: READ,
    },
    ({ library, vault, note }) =>
      run('read_note', async () => {
        const vr = await resolveVault(sub, pickLibrary(library, vault), 'viewer');
        const item = await resolveNote(vr, note);
        return ok(noteOut(await readNote(vr.id, item)));
      }),
  );

  server.registerTool(
    'search_notes',
    {
      title: 'Search notes',
      description:
        'Full-text search over titles, tags and bodies (prefix and fuzzy matching). Returns the best hits with a snippet. The index lags changes by a few seconds.',
      inputSchema: z.object({
        ...libraryArgs,
        query: z.string().min(1).max(500).describe('Words to look for.'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_LIMIT)
          .optional()
          .describe(`Maximum hits (default 20, at most ${MAX_LIMIT}).`),
      }),
      annotations: READ,
    },
    ({ library, vault, query, limit }) =>
      run('search_notes', async () => {
        const q = query.trim();
        if (!q) throw new ToolError('The query is empty.');
        const vr = await resolveVault(sub, pickLibrary(library, vault), 'viewer');
        const res = await searchVault(vr.id, q, limit ?? 20, vr.accessibleIds);
        return ok({
          hits: res.hits.map((h) => ({
            id: h.note.id,
            path: h.note.path,
            title: h.note.title,
            version: h.note.version,
            snippet: h.snippet,
            score: Math.round(h.score * 100) / 100,
          })),
        });
      }),
  );

  server.registerTool(
    'get_backlinks',
    {
      title: 'Get backlinks',
      description: 'Notes that link to this note with a [[wikilink]].',
      inputSchema: z.object({ ...libraryArgs, note: noteArg }),
      annotations: READ,
    },
    ({ library, vault, note }) =>
      run('get_backlinks', async () => {
        const vr = await resolveVault(sub, pickLibrary(library, vault), 'viewer');
        const item = await resolveNote(vr, note);
        return ok({ notes: (await backlinks(vr.id, item.id)).map(meta) });
      }),
  );

  server.registerTool(
    'list_tags',
    {
      title: 'List tags',
      description: 'Every tag used in the library with the number of notes carrying it.',
      inputSchema: z.object({ ...libraryArgs }),
      annotations: READ,
    },
    ({ library, vault }) =>
      run('list_tags', async () => {
        const vr = await resolveVault(sub, pickLibrary(library, vault), 'viewer');
        return ok({ tags: await tagCounts(vr.id) });
      }),
  );

  server.registerTool(
    'list_tasks',
    {
      title: 'List tasks',
      description:
        'Markdown tasks ("- [ ] ...") across the library with their note, line and text (use these with set_task). Lags changes by a few seconds.',
      inputSchema: z.object({
        ...libraryArgs,
        status: z.enum(['open', 'done', 'all']).optional().describe('open (default), done or all.'),
      }),
      annotations: READ,
    },
    ({ library, vault, status }) =>
      run('list_tasks', async () => {
        const vr = await resolveVault(sub, pickLibrary(library, vault), 'viewer');
        return ok({ tasks: await listTasks(vr.id, status ?? 'open') });
      }),
  );

  // ───────────────────────────── writes ─────────────────────────────

  server.registerTool(
    'save_prompt',
    {
      title: 'Save a prompt',
      description: `Saves a new reusable prompt as ${PROMPTS_FOLDER}/<name>.md. Write {{name}} placeholders for what changes each time; they are filled in when the prompt is run (run_prompt). Fails if a prompt with that name exists: change it with read_note and update_note instead. Use it when the user asks to keep something as a prompt ("save this as a prompt", "salva isso como prompt").`,
      inputSchema: z.object({
        ...libraryArgs,
        name: z
          .string()
          .min(1)
          .describe(
            'The prompt\'s name, e.g. "Cover letter"; "Jobs/Cover letter" puts it in a sub-folder.',
          ),
        text: z
          .string()
          .min(1)
          .describe(
            'The prompt itself, in Markdown, with {{placeholders}} for what changes each run.',
          ),
        description: z
          .string()
          .optional()
          .describe('One line on what it is for, shown in the prompt library and by list_prompts.'),
      }),
      annotations: WRITE,
    },
    ({ library, vault, name, text, description }) =>
      run('save_prompt', async () => {
        const vr = await resolveVault(sub, pickLibrary(library, vault), 'editor');
        const rel = name
          .trim()
          .replace(/\.md$/i, '')
          .replace(new RegExp(`^${PROMPTS_FOLDER}/`, 'i'), '')
          .trim();
        if (!rel) throw new ToolError('Give the prompt a name, e.g. "Cover letter".');
        const path = `${PROMPTS_FOLDER}/${rel}.md`;
        return ok(
          meta(
            await createAt(vr.id, sub, path, promptWithDescription(text, description), {
              taken: `There is already a prompt at ${quoted(path)}. Choose another name, or change that one with read_note and update_note.`,
              invalid: `${quoted(name)} isn't a valid prompt name: use letters, digits and spaces, with "/" only between sub-folders.`,
            }),
          ),
        );
      }),
  );

  server.registerTool(
    'save_skill',
    {
      title: 'Save a skill',
      description: `Saves a new skill as ${SKILLS_FOLDER}/<name>/SKILL.md (Claude's skill format), so it can be used later with use_skill or downloaded to upload to Claude. Fails if that skill exists: change it with read_note and update_note instead. To give it files, create notes in its folder with create_note.`,
      inputSchema: z.object({
        ...libraryArgs,
        name: z
          .string()
          .min(1)
          .describe(
            'The skill name: lowercase letters, digits and hyphens, at most 64 characters, e.g. "cover-letters". Also its folder name.',
          ),
        description: z
          .string()
          .min(1)
          .describe(
            'What the skill does and when to use it, at most 1024 characters. Claude reads it to decide when the skill applies.',
          ),
        instructions: z
          .string()
          .min(1)
          .describe('The instructions to follow when the skill is used, in Markdown.'),
      }),
      annotations: WRITE,
    },
    ({ library, vault, name, description, instructions }) =>
      run('save_skill', async () => {
        const vr = await resolveVault(sub, pickLibrary(library, vault), 'editor');
        const n = name.trim();
        const d = description.replace(/\s+/g, ' ').trim();
        const problems = skillProblems(n, d);
        if (problems.length) {
          const better = skillName(n);
          const hint =
            better && better !== n && problems.some((p) => p.startsWith('The name'))
              ? ` Try the name ${quoted(better)}.`
              : '';
          throw new ToolError(`Nothing was saved. ${problems.join(' ')}${hint}`);
        }
        const path = `${SKILLS_FOLDER}/${n}/SKILL.md`;
        return ok(
          meta(
            await createAt(vr.id, sub, path, skillNote(n, d, instructions), {
              taken: `There is already a skill at ${quoted(path)}. Choose another name, or change that one with read_note and update_note.`,
            }),
          ),
        );
      }),
  );

  server.registerTool(
    'create_note',
    {
      title: 'Create a note',
      description:
        'Creates a new note at a path ("Folder/Name"; ".md" is added if missing; folders are created as needed). Fails if a note already exists there.',
      inputSchema: z.object({
        ...libraryArgs,
        path: z.string().min(1).describe('Path inside the library, e.g. "Inbox/Idea.md".'),
        body: z.string().optional().describe('Markdown content (default empty).'),
      }),
      annotations: WRITE,
    },
    ({ library, vault, path, body }) =>
      run('create_note', async () => {
        const vr = await resolveVault(sub, pickLibrary(library, vault), 'editor');
        const p = /\.md$/i.test(path.trim()) ? path.trim() : `${path.trim()}.md`;
        return ok(
          meta(
            await createAt(vr.id, sub, p, body ?? '', {
              taken: `A note already exists at ${quoted(p)}. Choose another path, or change that note with update_note or append_to_note.`,
            }),
          ),
        );
      }),
  );

  server.registerTool(
    'update_note',
    {
      title: 'Replace a note',
      description: `Replaces a note's whole body. expected_version must be the version you last read; if the note changed since, nothing is saved and you get the current version to re-read and merge. Pass expected_id = the note id you read (read_note and list_notes return it) so that a different note now at the same path or title is refused instead of overwritten. Notes longer than ${MAX_BODY_CHARS} characters (truncated by read_note) cannot be replaced: use append_to_note or set_task.`,
      inputSchema: z.object({
        ...libraryArgs,
        note: noteArg,
        body: z.string().describe('The complete new Markdown body.'),
        expected_version: z
          .number()
          .int()
          .min(1)
          .describe('The version from your last read_note of this note.'),
        expected_id: z
          .string()
          .min(1)
          .optional()
          .describe(
            'The note id from your last read_note (recommended): if the path or title now names another note, nothing is saved.',
          ),
      }),
      annotations: REPLACE,
    },
    ({ library, vault, note, body, expected_version, expected_id }) =>
      run('update_note', async () => {
        const vr = await resolveVault(sub, pickLibrary(library, vault), 'editor');
        const item = await resolveNote(vr, note);
        if (expected_id !== undefined && item.id !== expected_id) {
          throw new ToolError(
            `This note was replaced since you read it; re-read it. ${quoted(note)} is now the note ${item.id} (${quoted(item.path)}), not ${expected_id}; nothing was saved.`,
          );
        }
        // read_note cut this body, so a replacement built from it would drop the rest.
        const cur = await readNote(vr.id, item);
        if (cur.body.length > MAX_BODY_CHARS) {
          throw new ToolError(
            `${quoted(item.path)} is longer than read_note shows (${cur.body.length} characters, only the first ${MAX_BODY_CHARS} are returned), so it cannot be replaced with update_note: the rest would be lost. Nothing was saved. Use append_to_note to add text or set_task to tick a task.`,
          );
        }
        try {
          return ok(meta(await saveNote(vr.id, sub, item.id, expected_version, { body })));
        } catch (err) {
          if (!isConflict(err)) throw err;
          const cur = (err as HttpError).extra.current as Note | undefined;
          const v = cur?.version ?? item.version;
          throw new ToolError(
            `Version conflict: ${quoted(item.path)} is now at version ${v} (you sent expected_version ${expected_version}), so nothing was saved. Read it again with read_note, apply your change to the current text, and retry with expected_version ${v}.`,
          );
        }
      }),
  );

  server.registerTool(
    'append_to_note',
    {
      title: 'Append to a note',
      description:
        'Adds text at the end of a note (after a separator, default a blank line). Safe with concurrent edits: no version needed.',
      inputSchema: z.object({
        ...libraryArgs,
        note: noteArg,
        text: z.string().min(1).describe('Markdown to append.'),
        separator: z
          .string()
          .optional()
          .describe('Inserted between the existing body and the text (default "\\n\\n").'),
      }),
      annotations: WRITE,
    },
    ({ library, vault, note, text, separator }) =>
      run('append_to_note', async () => {
        const vr = await resolveVault(sub, pickLibrary(library, vault), 'editor');
        const first = await resolveNote(vr, note);
        for (let attempt = 1; attempt <= WRITE_ATTEMPTS; attempt++) {
          const cur = await readNote(vr.id, attempt === 1 ? first : await refetch(vr, first.id));
          const next = appendText(cur.body, text, separator ?? '\n\n');
          await mcpHooks.beforeWrite();
          try {
            return ok(meta(await saveNote(vr.id, sub, cur.id, cur.version, { body: next })));
          } catch (err) {
            if (!isConflict(err)) throw err;
          }
        }
        throw new ToolError(
          `${quoted(first.path)} kept changing while appending (${WRITE_ATTEMPTS} attempts); nothing was appended. Try again.`,
        );
      }),
  );

  server.registerTool(
    'set_task',
    {
      title: 'Check or uncheck a task',
      description:
        'Sets a Markdown task ("- [ ] text") done or not done. Give the line number and text from list_tasks or read_note; if that line no longer holds that task, nothing is changed.',
      inputSchema: z.object({
        ...libraryArgs,
        note: noteArg,
        line: z.number().int().min(1).describe('1-based line number of the task in the note.'),
        text: z.string().describe('The task text after the checkbox, as listed.'),
        done: z.boolean().describe('true = checked, false = unchecked.'),
      }),
      annotations: WRITE,
    },
    ({ library, vault, note, line, text, done }) =>
      run('set_task', async () => {
        const vr = await resolveVault(sub, pickLibrary(library, vault), 'editor');
        const first = await resolveNote(vr, note);
        for (let attempt = 1; attempt <= WRITE_ATTEMPTS; attempt++) {
          const cur = await readNote(vr.id, attempt === 1 ? first : await refetch(vr, first.id));
          const out = { noteId: cur.id, path: cur.path, line, text, done };
          const flipped = toggleTaskLine(cur.body, line, text);
          if (!flipped) {
            throw new ToolError(
              `Line ${line} of ${quoted(cur.path)} is not the task ${quoted(text)} (the note changed, or that line is not a task); nothing was changed. Call list_tasks or read_note again for the current line and text.`,
            );
          }
          // toggleTaskLine reports the state after flipping: the other one is the current state.
          if (flipped.done !== done) return ok({ ...out, version: cur.version, changed: false });
          await mcpHooks.beforeWrite();
          try {
            const saved = await saveNote(vr.id, sub, cur.id, cur.version, { body: flipped.body });
            return ok({ ...out, version: saved.version, changed: true });
          } catch (err) {
            if (!isConflict(err)) throw err;
          }
        }
        throw new ToolError(
          `${quoted(first.path)} kept changing (${WRITE_ATTEMPTS} attempts); the task was not changed. Try again.`,
        );
      }),
  );

  server.registerTool(
    'move_note',
    {
      title: 'Move a note to a folder',
      description:
        'Moves a note into another existing folder, keeping its file name ("" = the library root). [[Path/links]] to it in other notes are rewritten a few seconds later; [[Title]] links keep working. To move or rename a whole folder use move_folder.',
      inputSchema: z.object({
        ...libraryArgs,
        note: noteArg,
        folder: z
          .string()
          .describe('The target folder, e.g. "Projects/Archive"; "" for the library root.'),
      }),
      annotations: WRITE,
    },
    ({ library, vault, note, folder }) =>
      run('move_note', async () => {
        const vr = await resolveVault(sub, pickLibrary(library, vault), 'editor');
        const item = await resolveNote(vr, note);
        const target = await existingFolder(vr, folder);
        const name = item.path.slice(item.path.lastIndexOf('/') + 1);
        const path = target ? `${target}/${name}` : name;
        if (path === item.path) return ok({ ...meta(item), moved: false });
        try {
          const saved = await moveNote(vr.id, sub, item.id, path);
          return ok({ ...meta(saved), from: item.path, moved: true });
        } catch (err) {
          if (err instanceof HttpError && err.error === 'path_taken') {
            throw new ToolError(
              `There is already a note at ${quoted(path)}; nothing was moved. Rename one of them first (or move this note elsewhere).`,
            );
          }
          throw err;
        }
      }),
  );

  server.registerTool(
    'move_folder',
    {
      title: 'Move or rename a folder',
      description:
        'Moves a folder with everything in it (notes, subfolders, attachments) to a new path; a rename is a move to the same parent with a new name. The target must not exist yet (folders are never merged). Waits up to about 20 seconds: a large folder may still be moving then (call again with the same arguments to keep waiting). [[Path/links]] in other notes are rewritten shortly after.',
      inputSchema: z.object({
        ...libraryArgs,
        from: z.string().min(1).describe('The folder to move, e.g. "Projects/Old".'),
        to: z.string().min(1).describe('Its new path, e.g. "Archive/Old" or "Projects/Renamed".'),
      }),
      annotations: WRITE,
    },
    ({ library, vault, from, to }) =>
      run('move_folder', async () => {
        const vr = await resolveVault(sub, pickLibrary(library, vault), 'editor');
        const started = await moveJob(vr, sub, from, to);
        const job = await waitForJob(vr.id, started.id);
        const out = { jobId: job.id, from: started.from ?? from, to: started.to ?? to };
        if (job.status === 'done') {
          return ok({
            status: 'done',
            ...out,
            moved: { notes: job.stats?.notes ?? 0, files: job.stats?.files ?? 0 },
            ...(job.stats?.skipped
              ? {
                  skipped: job.stats.skipped,
                  note: `${job.stats.skipped} item(s) could not move (a note or file with the same name already existed at the target) and stayed in ${quoted(out.from)}.`,
                }
              : {}),
          });
        }
        if (job.status === 'failed') {
          throw new ToolError(
            `The folder move failed (${job.error ?? 'internal'}); part of it may be done. Call move_folder again with the same arguments to finish it.`,
          );
        }
        return ok({
          status: job.status,
          ...out,
          message:
            'Still moving: this folder is large. Check back in a minute: call move_folder again with the same arguments to keep waiting, or use list_notes to see the progress.',
        });
      }),
  );

  server.registerTool(
    'open_daily_note',
    {
      title: 'Open the daily note',
      description:
        "Returns the daily note for a day (default today, UTC), creating it from the library's daily-note folder, file-name format and template if it does not exist yet. Pass the user's local date when you know it.",
      inputSchema: z.object({
        ...libraryArgs,
        date: z
          .string()
          .optional()
          .describe("The day as YYYY-MM-DD (the user's local date); default today in UTC."),
      }),
      annotations: WRITE,
    },
    ({ library, vault, date }) =>
      run('open_daily_note', async () => {
        const now = date ? parseDay(date) : utcFields(mcpHooks.now());
        const vr = await resolveVault(sub, pickLibrary(library, vault), 'viewer');
        const settings = (await settingsOf([vr.id])).get(vr.id) ?? DEFAULT_VAULT_SETTINGS;
        const path = dailyNotePath(settings, now);
        const existing = await noteAt(vr, path);
        if (existing) return ok({ created: false, ...noteOut(existing) });
        if (!roleAtLeast(vr.role, 'editor')) {
          throw new ToolError(
            `The daily note ${quoted(path)} does not exist yet, and creating it needs the editor or owner role (you are a ${vr.role} of ${quoted(vr.name)}).`,
          );
        }
        const tpl = settings.dailyTemplate ? await noteAt(vr, settings.dailyTemplate) : undefined;
        const body = applyTemplate(tpl?.body ?? '', { now, title: titleFromPath(path) });
        try {
          return ok({ created: true, ...noteOut(await createNote(vr.id, sub, { path, body })) });
        } catch (err) {
          // Created concurrently (e.g. by the app): return that one.
          const raced =
            err instanceof HttpError && err.error === 'path_taken' && (await noteAt(vr, path));
          if (raced) return ok({ created: false, ...noteOut(raced) });
          throw err;
        }
      }),
  );

  // ───────────────────────────── kanban boards ─────────────────────────────

  const boardHooks = () => ({ beforeWrite: mcpHooks.beforeWrite, attempts: WRITE_ATTEMPTS });

  server.registerTool(
    'list_boards',
    {
      title: 'List Kanban boards',
      description:
        'Lists the Kanban boards in a library ("Kanban Board.md" and "Boards/*.md") with their columns and card counts.',
      inputSchema: z.object({ ...libraryArgs }),
      annotations: READ,
    },
    ({ library, vault }) =>
      run('list_boards', async () => {
        const vr = await resolveVault(sub, pickLibrary(library, vault), 'viewer');
        return ok({ boards: await listLibraryBoards(vr) });
      }),
  );

  server.registerTool(
    'read_board',
    {
      title: 'Read a Kanban board',
      description:
        'Returns a Kanban board with its labels, columns and cards (including live checkbox states and note links for linked task cards).',
      inputSchema: z.object({
        ...libraryArgs,
        board: boardArg,
      }),
      annotations: READ,
    },
    ({ library, vault, board: boardRef }) =>
      run('read_board', async () => {
        const vr = await resolveVault(sub, pickLibrary(library, vault), 'viewer');
        const loaded = await resolveBoard(vr, boardRef);
        return ok(await renderBoardState(vr, loaded.note, loaded.board));
      }),
  );

  server.registerTool(
    'create_board',
    {
      title: 'Create a Kanban board',
      description: `Creates a Kanban board stored as a Markdown note ("${BOARD_PATH}" by default, or "Boards/<name>.md" when "name" is given).`,
      inputSchema: z.object({
        ...libraryArgs,
        name: z
          .string()
          .min(1)
          .optional()
          .describe(
            `Board name (saved under "Boards/<name>.md"). Omit to create the main "${BOARD_PATH}".`,
          ),
        columns: z
          .array(z.string().min(1))
          .min(2)
          .optional()
          .describe(
            'Initial column titles (the last column is the complete/done column). Defaults to ["To do", "In progress", "Done"].',
          ),
      }),
      annotations: WRITE,
    },
    ({ library, vault, name, columns }) =>
      run('create_board', async () => {
        const vr = await resolveVault(sub, pickLibrary(library, vault), 'editor');
        const created = await createBoardNote(vr, sub, name, columns);
        return ok(await renderBoardState(vr, created.note, created.board));
      }),
  );

  server.registerTool(
    'add_board_card',
    {
      title: 'Add a Kanban card',
      description:
        'Adds a standalone card to a Kanban board column (defaults to the first open column). Supports description, labels, dueDate (YYYY-MM-DD) and checklist items.',
      inputSchema: z.object({
        ...libraryArgs,
        board: boardArg,
        title: z.string().min(1).describe('Card title.'),
        column: z
          .string()
          .min(1)
          .optional()
          .describe('Target column id or title (default: first open column).'),
        description: z.string().optional().describe('Optional card description.'),
        labels: z
          .array(z.string().min(1))
          .optional()
          .describe('Label ids or names (e.g. ["Priority", "Feature"]).'),
        dueDate: z.string().optional().describe('Optional due date as YYYY-MM-DD.'),
        checklist: z.array(z.string().min(1)).optional().describe('Optional checklist item texts.'),
      }),
      annotations: WRITE,
    },
    ({ library, vault, board: boardRef, title, column, description, labels, dueDate, checklist }) =>
      run('add_board_card', async () => {
        const vr = await resolveVault(sub, pickLibrary(library, vault), 'editor');
        const trimmedTitle = title.trim();
        if (!trimmedTitle) throw new ToolError('Card title cannot be empty.');
        if (dueDate !== undefined) parseDay(dueDate);
        const initial = await resolveBoard(vr, boardRef);
        const { note, result } = await mutateBoard(vr, sub, initial.note.id, boardHooks(), (b) => {
          const dest = column ? resolveColumn(b, column) : b.columns.find((c) => !c.done);
          if (!dest) throw new ToolError('No matching column on this board.');
          const labelIds = labels?.length ? resolveLabelIds(b, labels) : [];
          const card: BoardCard = {
            id: boardId(),
            kind: 'card',
            columnId: dest.id,
            title: trimmedTitle,
            description: description ?? '',
            ...(labelIds.length ? { labels: labelIds } : {}),
            ...(dueDate ? { dueDate } : {}),
            ...(checklist?.length
              ? {
                  checklist: applyChecklistPatch(checklist.map((text) => ({ text, done: false }))),
                }
              : {}),
          };
          return {
            next: { ...b, cards: [...b.cards, card] },
            result: { card, column: dest },
          };
        });
        return ok({
          board: { id: note.id, path: note.path, version: note.version },
          column: { id: result.column.id, title: result.column.title },
          card: result.card,
        });
      }),
  );

  server.registerTool(
    'update_board_card',
    {
      title: 'Update a Kanban card',
      description:
        'Edits a card on a Kanban board (title for standalone cards, description, labels, dueDate, or checklist).',
      inputSchema: z.object({
        ...libraryArgs,
        board: boardArg,
        card: z.string().min(1).describe('Card id or exact title.'),
        title: z
          .string()
          .min(1)
          .optional()
          .describe('New title (standalone cards only; linked task titles come from their note).'),
        description: z.string().optional().describe('New description.'),
        labels: z
          .array(z.string().min(1))
          .optional()
          .describe('Replacement list of label ids or names (pass [] to clear).'),
        dueDate: z
          .string()
          .nullable()
          .optional()
          .describe('Due date as YYYY-MM-DD, or null to clear.'),
        checklist: z
          .array(z.object({ text: z.string().min(1), done: z.boolean().optional() }))
          .optional()
          .describe('Replacement checklist items (pass [] to clear).'),
      }),
      annotations: WRITE,
    },
    ({
      library,
      vault,
      board: boardRef,
      card: cardRef,
      title,
      description,
      labels,
      dueDate,
      checklist,
    }) =>
      run('update_board_card', async () => {
        const vr = await resolveVault(sub, pickLibrary(library, vault), 'editor');
        if (dueDate !== undefined && dueDate !== null) parseDay(dueDate);
        if (title !== undefined && !title.trim())
          throw new ToolError('Card title cannot be empty.');
        const initial = await resolveBoard(vr, boardRef);
        const resolved = await resolveCard(vr, initial.board, cardRef);
        const { note, result } = await mutateBoard(
          vr,
          sub,
          initial.note.id,
          boardHooks(),
          async (b) => {
            const cur = await resolveCard(vr, b, resolved.id);
            if (cur.kind === 'task' && title !== undefined) {
              throw new ToolError(
                'Cannot change the title of a linked note task card directly; edit the task in its source note instead.',
              );
            }
            const nextLabels = labels !== undefined ? resolveLabelIds(b, labels) : cur.labels;
            const nextDue =
              dueDate === null ? undefined : dueDate !== undefined ? dueDate : cur.dueDate;
            const nextChecklist =
              checklist !== undefined ? applyChecklistPatch(checklist) : cur.checklist;
            const base = {
              id: cur.id,
              columnId: cur.columnId,
              title: cur.kind === 'card' && title !== undefined ? title.trim() : cur.title,
              description: description !== undefined ? description : cur.description,
              ...(nextLabels?.length ? { labels: nextLabels } : {}),
              ...(nextDue ? { dueDate: nextDue } : {}),
              ...(nextChecklist?.length ? { checklist: nextChecklist } : {}),
            };
            const updated: BoardCard =
              cur.kind === 'task'
                ? {
                    ...base,
                    kind: 'task',
                    noteId: cur.noteId,
                    taskId: cur.taskId,
                    ...(cur.previousColumnId ? { previousColumnId: cur.previousColumnId } : {}),
                  }
                : { ...base, kind: 'card' };
            return {
              next: { ...b, cards: b.cards.map((c) => (c.id === cur.id ? updated : c)) },
              result: updated,
            };
          },
        );
        return ok({
          board: { id: note.id, path: note.path, version: note.version },
          card: result,
        });
      }),
  );

  server.registerTool(
    'move_board_card',
    {
      title: 'Move a Kanban card',
      description:
        'Moves a card to another column and/or reorders it before another card. For linked note tasks, moving to or from the complete column also updates the source Markdown checkbox.',
      inputSchema: z.object({
        ...libraryArgs,
        board: boardArg,
        card: z.string().min(1).describe('Card id or exact title.'),
        column: z.string().min(1).optional().describe('Destination column id or title.'),
        before_card: z
          .string()
          .min(1)
          .optional()
          .describe('Insert before this card id or exact title (omit to place at the end).'),
      }),
      annotations: WRITE,
    },
    ({ library, vault, board: boardRef, card, column, before_card }) =>
      run('move_board_card', async () => {
        const vr = await resolveVault(sub, pickLibrary(library, vault), 'editor');
        return ok(
          await moveBoardCardOp(vr, sub, boardRef, card, column, before_card, boardHooks()),
        );
      }),
  );

  server.registerTool(
    'link_board_task',
    {
      title: 'Link a note task to a board',
      description:
        'Adds an existing Markdown "- [ ]" task from a note onto a Kanban board. Gives the task line an HTML identifier comment so moving the card to/from Done stays synced with the checkbox.',
      inputSchema: z.object({
        ...libraryArgs,
        board: boardArg,
        note: noteArg,
        line: z.number().int().min(1).describe('1-based line number of the task in the note.'),
        text: z
          .string()
          .describe('The task text after the checkbox, as listed by list_tasks or read_note.'),
        column: z
          .string()
          .min(1)
          .optional()
          .describe(
            'Target column id or title (default: Done if checked, else first open column).',
          ),
      }),
      annotations: WRITE,
    },
    ({ library, vault, board: boardRef, note, line, text, column }) =>
      run('link_board_task', async () => {
        const vr = await resolveVault(sub, pickLibrary(library, vault), 'editor');
        return ok(await linkBoardTaskOp(vr, sub, boardRef, note, line, text, column, boardHooks()));
      }),
  );

  server.registerTool(
    'remove_board_card',
    {
      title: 'Remove a card from a Kanban board',
      description:
        'Removes a card from a Kanban board. For linked note tasks, the original task in the note is left untouched.',
      inputSchema: z.object({
        ...libraryArgs,
        board: boardArg,
        card: z.string().min(1).describe('Card id or exact title.'),
      }),
      annotations: WRITE,
    },
    ({ library, vault, board: boardRef, card: cardRef }) =>
      run('remove_board_card', async () => {
        const vr = await resolveVault(sub, pickLibrary(library, vault), 'editor');
        const initial = await resolveBoard(vr, boardRef);
        const resolved = await resolveCard(vr, initial.board, cardRef);
        const { note, result } = await mutateBoard(
          vr,
          sub,
          initial.note.id,
          boardHooks(),
          async (b) => {
            const cur = await resolveCard(vr, b, resolved.id);
            return {
              next: { ...b, cards: b.cards.filter((c) => c.id !== cur.id) },
              result: cur,
            };
          },
        );
        return ok({
          board: { id: note.id, path: note.path, version: note.version },
          removed: { id: result.id, kind: result.kind, title: result.title },
        });
      }),
  );

  server.registerTool(
    'manage_board_column',
    {
      title: 'Manage a Kanban column',
      description:
        'Adds, renames, reorders, sets a card limit on, or deletes an empty open column on a Kanban board.',
      inputSchema: z.object({
        ...libraryArgs,
        board: boardArg,
        action: z.enum(['add', 'rename', 'move', 'set_limit', 'delete']),
        column: z
          .string()
          .min(1)
          .optional()
          .describe('Target column id or title (required for rename, move, set_limit, delete).'),
        title: z.string().min(1).optional().describe('Column title (required for add and rename).'),
        before_column: z
          .string()
          .min(1)
          .optional()
          .describe(
            'For add/move: insert before this column id or title (default: before Done for add, end for move).',
          ),
        limit: z
          .number()
          .int()
          .min(1)
          .nullable()
          .optional()
          .describe('For set_limit: max cards (integer >= 1), or null to clear.'),
      }),
      annotations: WRITE,
    },
    ({ library, vault, board: boardRef, action, column, title, before_column, limit }) =>
      run('manage_board_column', async () => {
        const vr = await resolveVault(sub, pickLibrary(library, vault), 'editor');
        const initial = await resolveBoard(vr, boardRef);
        const { note, board: savedBoard } = await mutateBoard<BoardColumn>(
          vr,
          sub,
          initial.note.id,
          boardHooks(),
          async (b) => {
            if (action === 'add') {
              const name = title?.trim();
              if (!name) throw new ToolError('"title" is required to add a column.');
              const columns = [...b.columns];
              const insertAt = before_column
                ? columns.findIndex((c) => c.id === resolveColumn(b, before_column).id)
                : columns.findIndex((c) => c.done);
              const newCol = { id: boardId(), title: name, done: false };
              columns.splice(insertAt < 0 ? columns.length : insertAt, 0, newCol);
              return { next: { ...b, columns }, result: newCol };
            }
            if (!column) throw new ToolError(`"column" is required for action "${action}".`);
            const target = resolveColumn(b, column);
            if (action === 'rename') {
              const name = title?.trim();
              if (!name) throw new ToolError('"title" is required to rename a column.');
              return {
                next: {
                  ...b,
                  columns: b.columns.map((c) => (c.id === target.id ? { ...c, title: name } : c)),
                },
                result: target,
              };
            }
            if (action === 'move') {
              const before = before_column ? resolveColumn(b, before_column).id : undefined;
              if (before === target.id) {
                throw new ToolError('"before_column" cannot be the same column being moved.');
              }
              return { next: moveColumn(b, target.id, before), result: target };
            }
            if (action === 'set_limit') {
              if (limit === undefined) {
                throw new ToolError(
                  '"limit" is required for set_limit (positive integer or null).',
                );
              }
              return {
                next: {
                  ...b,
                  columns: b.columns.map((c) => {
                    if (c.id !== target.id) return c;
                    const base = { id: c.id, title: c.title, done: c.done };
                    return limit === null ? base : { ...base, limit };
                  }),
                },
                result: target,
              };
            }
            // delete
            if (target.done) throw new ToolError('The complete/done column cannot be deleted.');
            if (b.columns.filter((c) => !c.done).length < 2) {
              throw new ToolError('Keep at least one active column on the board.');
            }
            const sources = await loadSourceNotes(vr, b);
            const remappedCards = b.cards.map((c) => {
              const source = c.kind === 'task' ? sources.get(c.noteId) : undefined;
              const task =
                c.kind === 'task' && source ? linkedTask(source.body, c.taskId) : undefined;
              const vis = visibleColumn(b, c, task);
              if (vis === target.id) {
                throw new ToolError(
                  `Column ${quoted(target.title)} still has cards; move or remove them before deleting it.`,
                );
              }
              if (
                c.kind === 'task' &&
                (c.columnId === target.id || c.previousColumnId === target.id)
              ) {
                const { previousColumnId, ...rest } = c;
                return {
                  ...rest,
                  columnId: c.columnId === target.id ? vis : c.columnId,
                  ...(previousColumnId && previousColumnId !== target.id
                    ? { previousColumnId }
                    : {}),
                };
              }
              return c;
            });
            return {
              next: {
                ...b,
                cards: remappedCards,
                columns: b.columns.filter((c) => c.id !== target.id),
              },
              result: target,
            };
          },
        );
        return ok({
          board: { id: note.id, path: note.path, version: note.version },
          columns: savedBoard.columns,
        });
      }),
  );
}

const refetch = (vr: VaultRef, id: string) => getNoteItem(vr.id, id);

/** The note at `path` (any case), or undefined. */
async function noteAt(vr: VaultRef, path: string): Promise<Note | undefined> {
  const id = await noteIdAtPath(vr.id, path);
  if (!id) return undefined;
  try {
    return await readNote(vr.id, await getNoteItem(vr.id, id));
  } catch (err) {
    if (err instanceof HttpError && err.status === 404) return undefined;
    throw err;
  }
}

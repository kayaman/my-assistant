/**
 * The notes tools. Each one calls the same repo functions as the HTTP API (handlers/api.ts) in
 * process, as the token's `sub`, so writes get the same version guard, history, indexing and
 * relink paths. Refusals come back as `isError` results with plain, actionable text;
 * unexpected errors are logged and reported generically.
 */
import type { McpServer } from '@modelcontextprotocol/server';
import {
  applyTemplate,
  DEFAULT_VAULT_SETTINGS,
  dailyNotePath,
  type Job,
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
import { listVaults } from '../repo/users';
import { settingsOf } from '../repo/vaults';
import { MAX_LIMIT, searchVault } from '../search/query';
import { listTasks } from '../search/tasks';
import { readAttachment } from './attachments';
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
      const settings = await settingsOf(vaults.map((v) => v.id));
      return ok({
        [key]: vaults.map((v) => ({
          id: v.id,
          name: v.name,
          role: v.role,
          settings: settings.get(v.id) ?? { ...DEFAULT_VAULT_SETTINGS },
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
        const tree = await getTree(vr.id);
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
        const res = await searchVault(vr.id, q, limit ?? 20);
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

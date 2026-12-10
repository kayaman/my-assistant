/**
 * Saved prompts: every note under `Prompts/` in a vault the caller can read is a prompt that
 * Claude can run, as an MCP prompt (prompts/list, prompts/get: slash commands in Claude Code)
 * and through the list_prompts / run_prompt tools (registered in tools.ts). The prompt text is
 * the note body without frontmatter; `{{word}}` placeholders are its arguments, and the
 * built-in `{{date}}`, `{{date:FORMAT}}`, `{{time}}` are filled in. Nothing runs here: the text
 * goes back to the caller's Claude, which follows it.
 */
import { INVALID_PARAMS, type McpServer, ProtocolError } from '@modelcontextprotocol/server';
import { applyTemplate, frontmatterField, splitNoteFrontmatter } from '@notes/core';
import { titleFromPath } from '../lib/parse';
import { getTree } from '../repo/folders';
import { getNoteItem, readNote } from '../repo/notes';
import { listVaults } from '../repo/users';
import { gateConnection } from './connections';
import { pickPromptFiles, promptFileBlocks, readyFiles } from './promptFiles';
import { ToolError } from './resolve';
import { mcpHooks, utcFields } from './tools';

/** The folder whose notes are prompts (any case). */
export const PROMPTS_FOLDER = 'Prompts';
/** At most this many prompts are listed. */
export const MAX_PROMPTS = 100;
/** Prompt bodies are cut at this many characters. */
export const MAX_PROMPT_CHARS = 100_000;

const BUILT_INS = new Set(['date', 'time', 'title']);
const PLACEHOLDER = /\{\{\s*([A-Za-z_][\w-]*)\s*\}\}/g;
const quoted = (s: string) => JSON.stringify(s);

export type PromptEntry = {
  /** Unique across the caller's vaults; the MCP prompt name. */
  name: string;
  /** `name` before a vault prefix was added for a clash. */
  base: string;
  vaultId: string;
  vaultName: string;
  noteId: string;
  path: string;
  title: string;
  description: string;
  args: string[];
  /** Body without frontmatter, at most MAX_PROMPT_CHARS. */
  text: string;
};

/** Lowercase, anything outside [a-z0-9_-] → '-', no leading/trailing/double dashes. */
export function slug(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** `Prompts/Jobs/Apply Now.md` → `jobs-apply-now`; undefined outside the prompts folder. */
function baseName(path: string): string | undefined {
  const prefix = `${PROMPTS_FOLDER.toLowerCase()}/`;
  if (!path.toLowerCase().startsWith(prefix)) return undefined;
  const rest = path.slice(prefix.length).replace(/\.md$/i, '');
  return slug(rest.split('/').join('-')) || undefined;
}

/** Argument names in order of first use, built-ins left out. */
export function promptArgs(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(PLACEHOLDER)) {
    const name = m[1] ?? '';
    if (!BUILT_INS.has(name.toLowerCase()) && !out.includes(name)) out.push(name);
  }
  return out;
}

function describe(front: string[], text: string): string {
  const given = frontmatterField(front, 'description');
  const first =
    text
      .split('\n')
      .find((l) => l.trim())
      ?.trim() ?? '';
  const d = given ?? first.replace(/^#+\s*/, '');
  return d.length > 100 ? `${d.slice(0, 99)}…` : d;
}

/** The caller's prompts in all their vaults, or in `vaultId` only. Sorted by name. */
export async function collectPrompts(sub: string, vaultId?: string): Promise<PromptEntry[]> {
  const vaults = (await listVaults(sub)).filter((v) => !vaultId || v.id === vaultId);
  const found: { vault: { id: string; name: string }; id: string; path: string; base: string }[] =
    [];
  for (const v of vaults) {
    const tree = await getTree(v.id);
    for (const n of tree.notes) {
      const base = baseName(n.path);
      if (base) found.push({ vault: v, id: n.id, path: n.path, base });
    }
  }
  found.sort((a, b) => a.path.localeCompare(b.path) || a.vault.name.localeCompare(b.vault.name));
  const picked = found.slice(0, MAX_PROMPTS);

  // A base used in more than one vault gets the vault name in front, in every vault.
  const vaultsOf = new Map<string, Set<string>>();
  for (const f of picked) {
    const s = vaultsOf.get(f.base) ?? new Set<string>();
    s.add(f.vault.id);
    vaultsOf.set(f.base, s);
  }
  const taken = new Set<string>();
  const entries = await Promise.all(
    picked.map(async (f) => {
      const note = await readNote(f.vault.id, await getNoteItem(f.vault.id, f.id));
      const { front, body } = splitNoteFrontmatter(note.body);
      const text = body.slice(0, MAX_PROMPT_CHARS);
      return { f, front, text };
    }),
  );
  const out: PromptEntry[] = [];
  for (const { f, front, text } of entries) {
    let name =
      (vaultsOf.get(f.base)?.size ?? 0) > 1 ? `${slug(f.vault.name) || 'vault'}-${f.base}` : f.base;
    // Two paths in one vault with the same slug: number the later ones.
    for (let i = 2; taken.has(name); i++) name = `${name.replace(/-\d+$/, '')}-${i}`;
    taken.add(name);
    out.push({
      name,
      base: f.base,
      vaultId: f.vault.id,
      vaultName: f.vault.name,
      noteId: f.id,
      path: f.path,
      title: titleFromPath(f.path),
      description: describe(front, text),
      args: promptArgs(text),
      text,
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** The text handed to Claude: a header saying what to do, then the filled-in prompt. */
export function renderPrompt(p: PromptEntry, values: Record<string, string>, now: Date): string {
  const filled = p.text.replace(PLACEHOLDER, (m, name: string) => {
    if (BUILT_INS.has(name.toLowerCase())) return m;
    const v = values[name];
    return v?.trim() ? v : `[${name}: not given, ask the user]`;
  });
  const text = applyTemplate(filled, { now: utcFields(now), title: p.title });
  return `Saved prompt ${quoted(p.name)} from vault ${quoted(p.vaultName)} (${p.path}). Follow it now. [[links]] in it are notes in that vault; read them with read_note when needed.\n\n${text}`;
}

/** The filled-in prompt text, then the files it embeds (promptFiles.ts). */
export async function promptContent(p: PromptEntry, values: Record<string, string>) {
  const text = { type: 'text' as const, text: renderPrompt(p, values, mcpHooks.now()) };
  const picked = pickPromptFiles(p.text, p.path, await readyFiles(p.vaultId));
  return [text, ...(await promptFileBlocks(p.vaultId, picked))];
}

/**
 * The prompt `ref` names: its name, its name before a vault prefix, its path or its title
 * (any case). Several matches: a ToolError listing them.
 */
export function pickPrompt(prompts: PromptEntry[], ref: string): PromptEntry {
  const r = ref.trim().toLowerCase();
  const byName = prompts.filter((p) => p.name === r);
  if (byName.length === 1 && byName[0]) return byName[0];
  const rPath = r.replace(/\.md$/, '');
  const hits = prompts.filter(
    (p) =>
      p.base === slug(r) ||
      p.path.toLowerCase().replace(/\.md$/, '') === rPath ||
      p.title.toLowerCase() === r,
  );
  if (hits.length === 1 && hits[0]) return hits[0];
  const list = (ps: PromptEntry[]) =>
    ps.map((p) => `${quoted(p.name)} (${p.vaultName}: ${p.path})`).join(', ');
  if (hits.length > 1) {
    throw new ToolError(
      `Several prompts match ${quoted(ref)}: ${list(hits)}. Pass the exact name, or the vault.`,
    );
  }
  throw new ToolError(
    prompts.length
      ? `No prompt ${quoted(ref)}. Saved prompts: ${list(prompts)}.`
      : `No saved prompts yet. A prompt is a note in the ${quoted(PROMPTS_FOLDER)} folder of a vault.`,
  );
}

/**
 * prompts/list and prompts/get for `sub`, gated on the connection's approval like the tools:
 * an unapproved connection lists no prompts (so the client still connects) and gets the
 * approval message from prompts/get.
 */
export function registerPromptHandlers(
  server: McpServer,
  sub: string,
  originJti: string | undefined,
): void {
  server.server.setRequestHandler('prompts/list', async () => {
    if (await gateConnection(sub, originJti)) return { prompts: [] };
    const prompts = await collectPrompts(sub);
    return {
      prompts: prompts.map((p) => ({
        name: p.name,
        title: p.title,
        description: p.description,
        arguments: p.args.map((name) => ({ name, required: false })),
      })),
    };
  });
  server.server.setRequestHandler('prompts/get', async (req) => {
    const refusal = await gateConnection(sub, originJti);
    if (refusal) throw new ProtocolError(INVALID_PARAMS, refusal.content[0]?.text ?? 'Refused.');
    const prompts = await collectPrompts(sub);
    let p: PromptEntry;
    try {
      p = pickPrompt(prompts, req.params.name);
    } catch (err) {
      if (err instanceof ToolError) throw new ProtocolError(INVALID_PARAMS, err.message);
      throw err;
    }
    const blocks = await promptContent(p, req.params.arguments ?? {});
    return {
      description: p.description,
      messages: blocks.map((content) => ({ role: 'user' as const, content })),
    };
  });
}

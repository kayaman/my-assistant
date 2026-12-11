/**
 * Saved prompts: a note in a vault's `Prompts/` folder (any case, any depth) is a reusable
 * prompt. `{{word}}` placeholders are its arguments; `{{date}}`, `{{date:FORMAT}}`, `{{time}}`
 * and `{{title}}` are built in (applyTemplate). Files it embeds (`![[name]]`) are attached to
 * it. Shared by the apps (Use prompt) and the MCP server (run_prompt, prompt slash commands).
 */
import type { NoteMeta } from './api';
import { embedNames, frontmatterField, splitNoteFrontmatter } from './markdown';
import { applyTemplate } from './notetext';
import { titleFromPath } from './paths';

/** The folder whose notes are prompts (any case). */
export const PROMPTS_FOLDER = 'Prompts';

const BUILT_INS = new Set(['date', 'time', 'title']);
const PLACEHOLDER = /\{\{\s*([A-Za-z_][\w-]*)\s*\}\}/g;
const EMBED = /!\[\[([^\][\n]*)\]\]/g;

/** At most this many prompts are listed to Claude (the apps list them all). */
export const MAX_PROMPTS = 100;
/** A prompt's description is cut to this many characters. */
const MAX_DESCRIPTION = 100;

/** True for a note path inside the prompts folder. */
export function isPromptPath(path: string): boolean {
  return path.toLowerCase().startsWith(`${PROMPTS_FOLDER.toLowerCase()}/`);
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

/** The prompt text of a note: its body without frontmatter, trimmed. */
export function promptText(noteBody: string): string {
  return splitNoteFrontmatter(noteBody).body.trim();
}

/** Attachment names the prompt embeds, each once, in order. */
export function promptFileNames(text: string): string[] {
  return [...new Set(embedNames(text))];
}

export type FillOptions = {
  now: Date;
  title: string;
  /** What an argument with no value becomes; default: the `{{name}}` placeholder stays. */
  missing?: (name: string) => string;
  /** What `![[name]]` becomes; default: kept. */
  embed?: (name: string) => string;
};

/** Fill in the arguments, then the built-ins. */
export function fillPrompt(text: string, values: Record<string, string>, o: FillOptions): string {
  const filled = text.replace(PLACEHOLDER, (m, name: string) => {
    if (BUILT_INS.has(name.toLowerCase())) return m;
    const v = values[name];
    if (v?.trim()) return v;
    return o.missing ? o.missing(name) : m;
  });
  const embedded = o.embed
    ? filled.replace(EMBED, (_m, t: string) => o.embed?.((t.split('|')[0] ?? '').trim()) ?? '')
    : filled;
  return applyTemplate(embedded, { now: o.now, title: o.title });
}

/** The text of a new prompt: one argument, and how to attach files. Its first line is its description. */
export const NEW_PROMPT_BODY = `Summarise {{topic}} in five bullet points for a busy reader.

Drop a file here to attach it: it travels with the prompt.
`;

/** `{{date}}`, `{{date:FMT}}`, `{{time}}`, `{{title}}` are built in; any other name is an argument. */
export function placeholderKind(name: string): 'builtin' | 'arg' {
  const head = (name.split(':')[0] ?? '').trim().toLowerCase();
  return BUILT_INS.has(head) ? 'builtin' : 'arg';
}

/** Frontmatter `description:`, else the first non-blank line without `#`, cut to 100 characters. */
export function promptDescription(noteBody: string): string {
  const { front, body } = splitNoteFrontmatter(noteBody);
  const given = frontmatterField(front, 'description');
  const first =
    body
      .split('\n')
      .find((l) => l.trim())
      ?.trim() ?? '';
  const d = (given ?? first.replace(/^#+\s*/, '')).trim();
  return d.length > MAX_DESCRIPTION ? `${d.slice(0, MAX_DESCRIPTION - 1)}…` : d;
}

/**
 * A prompt's note text: [text] with [description] (made one line) as its frontmatter
 * `description:`, in YAML single quotes so any text stays valid YAML. No description: the
 * text as given (the library then shows its first line).
 */
export function promptWithDescription(text: string, description?: string): string {
  const d = (description ?? '').replace(/\s+/g, ' ').trim();
  return d ? `---\ndescription: '${d.replace(/'/g, "''")}'\n---\n${text}` : text;
}

/** One line of the prompt library. */
export type PromptRow = {
  id: string;
  path: string;
  title: string;
  /** Sub-folder inside Prompts/ ('' at its top), e.g. `Jobs`. */
  folder: string;
  description: string;
  args: string[];
  files: string[];
  updatedAt: string;
  /** False when the body is not available (offline, not yet downloaded): title only. */
  loaded: boolean;
};

/** The library row of a prompt note; without its body, a title-only row. */
export function promptRow(meta: NoteMeta, body?: string): PromptRow {
  const rest = meta.path.slice(PROMPTS_FOLDER.length + 1).split('/');
  const folder = rest.slice(0, -1).join('/');
  const base = {
    id: meta.id,
    path: meta.path,
    title: titleFromPath(meta.path),
    folder,
    updatedAt: meta.updatedAt,
  };
  if (body === undefined) return { ...base, description: '', args: [], files: [], loaded: false };
  const text = promptText(body);
  return {
    ...base,
    description: promptDescription(body),
    args: promptArgs(text),
    files: promptFileNames(text),
    loaded: true,
  };
}

/** Rows whose title, folder, description or argument names contain every word of `query`. */
export function filterPrompts<T extends PromptRow>(rows: readonly T[], query: string): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...rows];
  return rows.filter((r) => {
    const hay = [r.title, r.folder, r.description, ...r.args].join('\n').toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/**
 * The library's order: what the user sees first every time they open the app.
 * `pinned` is the vault's pinned note ids in pin order; `recent` the note ids this device
 * opened, most recent first. Both may name notes that are not prompts.
 */
export function sortPrompts<T extends { id: string; title: string }>(
  rows: readonly T[],
  o: { pinned: readonly string[]; recent: readonly string[] },
): T[] {
  void o;
  // TODO(owner): the ordering rule. Until then: the order given (path order).
  return [...rows];
}

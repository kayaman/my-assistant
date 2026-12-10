/**
 * Saved prompts: a note in a vault's `Prompts/` folder (any case, any depth) is a reusable
 * prompt. `{{word}}` placeholders are its arguments; `{{date}}`, `{{date:FORMAT}}`, `{{time}}`
 * and `{{title}}` are built in (applyTemplate). Files it embeds (`![[name]]`) are attached to
 * it. Shared by the apps (Use prompt) and the MCP server (run_prompt, prompt slash commands).
 */
import { embedNames, splitNoteFrontmatter } from './markdown';
import { applyTemplate } from './notetext';

/** The folder whose notes are prompts (any case). */
export const PROMPTS_FOLDER = 'Prompts';

const BUILT_INS = new Set(['date', 'time', 'title']);
const PLACEHOLDER = /\{\{\s*([A-Za-z_][\w-]*)\s*\}\}/g;
const EMBED = /!\[\[([^\][\n]*)\]\]/g;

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

/** The text of a new prompt: a description to fill in, one argument and how to attach files. */
export const NEW_PROMPT_BODY = `---
description: What this prompt is for, in one line
---
Summarise {{topic}} in five bullet points for a busy reader.

Attach a file with ![[its name]]; it travels with the prompt.
`;

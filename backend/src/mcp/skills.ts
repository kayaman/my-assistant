/**
 * Skills over MCP: every folder directly under `Skills/` holding a note `SKILL.md`, in a vault
 * the caller can read, is a skill Claude can use (Claude's Agent Skills format: frontmatter
 * `name` and `description`, then the instructions; the rules live in @notes/core skills.ts).
 * Its other notes and attachments are its files, read one at a time by path in the skill
 * folder. The tools (list_skills, use_skill, read_skill_file, save_skill) are registered in
 * tools.ts. Collection mirrors collectPrompts (prompts.ts): the same per-vault tree walk and
 * the same name-clash rule with a vault prefix. Nothing runs here: the instructions go back to
 * the caller's Claude, which follows them.
 */
import {
  MAX_SKILLS,
  parseSkill,
  pathKey,
  SKILL_FILE,
  SKILLS_FOLDER,
  type SkillFile,
  skillDirOf,
  skillFiles,
  skillName,
} from '@notes/core';
import { getTree } from '../repo/folders';
import { getNoteItem, readNote } from '../repo/notes';
import { listVaults } from '../repo/users';
import { type FileBlock, fileBlock, human, MAX_READ_BYTES } from './promptFiles';
import { slug } from './prompts';
import { ToolError } from './resolve';

/** Instructions are cut at this many characters, as prompts are. */
export const MAX_SKILL_CHARS = 100_000;
/** A note read with read_skill_file is cut at this many characters, as read_note does. */
export const MAX_SKILL_NOTE_CHARS = 100_000;

const quoted = (s: string) => JSON.stringify(s);

export type SkillEntry = {
  /** Unique across the caller's vaults. */
  name: string;
  /** `name` before a vault prefix was added for a clash. */
  base: string;
  vaultId: string;
  vaultName: string;
  /** The SKILL.md note. */
  noteId: string;
  path: string;
  dir: string;
  description: string;
  /** At most MAX_SKILL_CHARS. */
  instructions: string;
  problems: string[];
  files: SkillFile[];
};

/** The caller's skills in all their vaults, or in `vaultId` only. Sorted by name. */
export async function collectSkills(sub: string, vaultId?: string): Promise<SkillEntry[]> {
  const vaults = (await listVaults(sub)).filter((v) => !vaultId || v.id === vaultId);
  const found: {
    vault: { id: string; name: string };
    id: string;
    path: string;
    dir: string;
    files: SkillFile[];
  }[] = [];
  for (const v of vaults) {
    const tree = await getTree(v.id);
    for (const n of tree.notes) {
      const dir = skillDirOf(n.path);
      if (dir) found.push({ vault: v, id: n.id, path: n.path, dir, files: skillFiles(dir, tree) });
    }
  }
  found.sort((a, b) => a.path.localeCompare(b.path) || a.vault.name.localeCompare(b.vault.name));
  const read = await Promise.all(
    found.slice(0, MAX_SKILLS).map(async (f) => {
      const note = await readNote(f.vault.id, await getNoteItem(f.vault.id, f.id));
      const s = parseSkill(f.path, note.body);
      // The frontmatter name when Claude would take it, else one made from the folder.
      const good = s.name && !s.problems.some((p) => p.startsWith('The name'));
      return { f, s, base: (good ? s.name : skillName(f.dir)) || 'skill' };
    }),
  );

  // A base used in more than one vault gets the vault name in front, in every vault.
  const vaultsOf = new Map<string, Set<string>>();
  for (const { f, base } of read) {
    const set = vaultsOf.get(base) ?? new Set<string>();
    set.add(f.vault.id);
    vaultsOf.set(base, set);
  }
  const taken = new Set<string>();
  const out: SkillEntry[] = [];
  for (const { f, s, base } of read) {
    let name =
      (vaultsOf.get(base)?.size ?? 0) > 1 ? `${slug(f.vault.name) || 'vault'}-${base}` : base;
    // Two folders in one vault with the same name: number the later ones.
    for (let i = 2; taken.has(name); i++) name = `${name.replace(/-\d+$/, '')}-${i}`;
    taken.add(name);
    out.push({
      name,
      base,
      vaultId: f.vault.id,
      vaultName: f.vault.name,
      noteId: f.id,
      path: f.path,
      dir: f.dir,
      description: s.description,
      instructions: s.instructions.slice(0, MAX_SKILL_CHARS),
      problems: s.problems,
      files: f.files,
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The skill `ref` names: its name, its name before a vault prefix, or its folder (any case).
 * Several matches: a ToolError listing them.
 */
export function pickSkill(skills: SkillEntry[], ref: string): SkillEntry {
  const r = ref.trim().toLowerCase();
  const byName = skills.filter((s) => s.name === r);
  if (byName.length === 1 && byName[0]) return byName[0];
  const hits = skills.filter(
    (s) => s.base === r || s.base === skillName(r) || pathKey(s.dir) === r,
  );
  if (hits.length === 1 && hits[0]) return hits[0];
  const list = (ss: SkillEntry[]) =>
    ss.map((s) => `${quoted(s.name)} (${s.vaultName}: ${s.path})`).join(', ');
  if (hits.length > 1) {
    throw new ToolError(
      `Several skills match ${quoted(ref)}: ${list(hits)}. Pass the exact name, or the library.`,
    );
  }
  throw new ToolError(
    skills.length
      ? `No skill ${quoted(ref)}. Skills: ${list(skills)}.`
      : `No skills yet. A skill is a folder in the ${quoted(SKILLS_FOLDER)} folder of a library holding a note ${SKILL_FILE}; save_skill creates one.`,
  );
}

const fileLine = (f: SkillFile) =>
  f.kind === 'note'
    ? `- ${f.path} (note)`
    : `- ${f.path} (${f.contentType || 'application/octet-stream'}, ${human(f.size)})`;

/** use_skill's text: what to do, the instructions, then the skill's files. */
export function renderSkill(s: SkillEntry): string {
  const head = `Skill ${quoted(s.name)} from library ${quoted(s.vaultName)} (${s.path}). Follow its instructions now.`;
  const problems = s.problems.length
    ? `\n\nIts frontmatter has problems (Claude's skill format would refuse it): ${s.problems.join(' ')} Follow it anyway; the user can fix it in the app.`
    : '';
  const files = s.files.length
    ? `\n\nFiles of this skill, by path in the skill folder. Read one with read_skill_file (skill ${quoted(s.name)}) only when the instructions need it:\n${s.files.map(fileLine).join('\n')}`
    : '\n\nThis skill has no other files.';
  return `${head}${problems}\n\n${s.instructions}${files}`;
}

/** `ref` as a path in the skill folder: no leading './' or '/', no `Skills/<dir>/` in front. */
function relPath(s: SkillEntry, ref: string): string {
  const r = ref.trim().replace(/^(\.?\/)+/, '');
  const folder = `${pathKey(SKILLS_FOLDER)}/${pathKey(s.dir)}/`;
  return pathKey(r).startsWith(folder) ? r.slice(folder.length) : r;
}

/** read_skill_file: a note's text, or an attachment the way read_attachment sends it. */
export async function readSkillFile(s: SkillEntry, ref: string): Promise<FileBlock[]> {
  const rel = relPath(s, ref);
  const key = pathKey(rel);
  if (key === pathKey(SKILL_FILE)) return [await noteBlock(s, s.noteId, SKILL_FILE)];
  const f =
    s.files.find((x) => pathKey(x.path) === key) ??
    s.files.find((x) => x.kind === 'note' && pathKey(x.path) === `${key}.md`);
  if (!f) {
    const names = s.files.map((x) => quoted(x.path));
    throw new ToolError(
      `No file ${quoted(ref)} in the skill ${quoted(s.name)}. ${names.length ? `Its files: ${names.join(', ')}.` : 'It has no files besides SKILL.md.'}`,
    );
  }
  if (f.kind === 'note') return [await noteBlock(s, f.id, f.path)];
  const name = f.path.slice(f.path.lastIndexOf('/') + 1);
  const attached = { id: f.id, name, folder: '', size: f.size, contentType: f.contentType };
  const { block, line } = await fileBlock(s.vaultId, attached, MAX_READ_BYTES);
  return [{ type: 'text', text: `${f.path} of the skill ${quoted(s.name)}:\n${line}` }, block];
}

async function noteBlock(s: SkillEntry, noteId: string, path: string): Promise<FileBlock> {
  const note = await readNote(s.vaultId, await getNoteItem(s.vaultId, noteId));
  const cut = note.body.length > MAX_SKILL_NOTE_CHARS;
  const body = cut ? note.body.slice(0, MAX_SKILL_NOTE_CHARS) : note.body;
  const more = cut ? `\n\n[Only the first ${MAX_SKILL_NOTE_CHARS} characters are shown.]` : '';
  return { type: 'text', text: `${path} of the skill ${quoted(s.name)}:\n\n${body}${more}` };
}

/**
 * Skills: Claude's Agent Skills kept in a library. A folder directly under `Skills/` (any
 * case) that holds a note `SKILL.md` is a skill; `Skills/<dir>/SKILL.md` starts with
 * frontmatter `name` and `description`, then the instructions. Every other note and attachment
 * under `Skills/<dir>/` (any depth) is one of the skill's files, addressed by its path in the
 * skill folder. Shared by the apps (the Skills view, "Download for Claude") and the MCP server
 * (list_skills, use_skill, read_skill_file, save_skill).
 */
import type { NoteMeta, TreeFile } from './api';
import { frontmatterField, splitNoteFrontmatter } from './markdown';
import { pathKey } from './paths';

/** The folder whose sub-folders are skills (any case). */
export const SKILLS_FOLDER = 'Skills';
/** The note that makes a folder a skill (any case). */
export const SKILL_FILE = 'SKILL.md';
/** At most this many skills are listed to Claude (the apps list them all). */
export const MAX_SKILLS = 100;
/** Claude's limits on a skill's frontmatter. */
export const MAX_SKILL_NAME = 64;
export const MAX_SKILL_DESCRIPTION = 1024;

const NAME_RULE = /^[a-z0-9-]+$/;
const prefix = `${pathKey(SKILLS_FOLDER)}/`;

/** True for a path inside the skills folder (any depth). */
export function isSkillPath(path: string): boolean {
  return pathKey(path).startsWith(prefix);
}

/** `Skills/<dir>/SKILL.md` → `<dir>`; undefined for any other path (deeper ones included). */
export function skillDirOf(path: string): string | undefined {
  if (!isSkillPath(path)) return undefined;
  const rest = path.slice(prefix.length).split('/');
  if (rest.length !== 2 || pathKey(rest[1] ?? '') !== pathKey(SKILL_FILE)) return undefined;
  return rest[0] || undefined;
}

/** A folder path `Skills/<dir>` → `<dir>`; undefined for any other folder. */
export function skillFolderDir(folder: string): string | undefined {
  if (!isSkillPath(folder)) return undefined;
  const rest = folder.slice(prefix.length);
  return rest && !rest.includes('/') ? rest : undefined;
}

export type Skill = {
  /** The folder under Skills/, as stored. */
  dir: string;
  /** Frontmatter `name` ('' when missing). */
  name: string;
  /** Frontmatter `description` ('' when missing). */
  description: string;
  /** The body after the frontmatter, trimmed. */
  instructions: string;
  /** What Claude would refuse in the frontmatter, in words; empty for a good skill. */
  problems: string[];
};

/** What is wrong with a skill's name and description (Claude's rules). */
export function skillProblems(name: string, description: string): string[] {
  const out: string[] = [];
  if (!name) out.push('No name in the frontmatter.');
  else if (!NAME_RULE.test(name)) {
    out.push('The name may only use lowercase letters, digits and hyphens.');
  } else if (name.length > MAX_SKILL_NAME) {
    out.push(`The name is over ${MAX_SKILL_NAME} characters.`);
  }
  if (!description) out.push('No description in the frontmatter.');
  else if (description.length > MAX_SKILL_DESCRIPTION) {
    out.push(`The description is over ${MAX_SKILL_DESCRIPTION} characters.`);
  }
  return out;
}

/** The skill whose `SKILL.md` is at `path` (`Skills/<dir>/SKILL.md`) with this body. */
export function parseSkill(path: string, body: string): Skill {
  const { front, body: rest } = splitNoteFrontmatter(body);
  const name = (frontmatterField(front, 'name') ?? '').trim();
  const description = (frontmatterField(front, 'description') ?? '').trim();
  return {
    dir: skillDirOf(path) ?? '',
    name,
    description,
    instructions: rest.trim(),
    problems: skillProblems(name, description),
  };
}

/** One of a skill's files: a note or an attachment, by its path inside the skill folder. */
export type SkillFile =
  | { path: string; kind: 'note'; id: string }
  | { path: string; kind: 'file'; id: string; size: number; contentType: string };

/**
 * The files of skill `dir`: every note and attachment under `Skills/<dir>/` (any depth, any
 * case) except its SKILL.md, sorted by path.
 */
export function skillFiles(
  dir: string,
  tree: { notes: readonly NoteMeta[]; files?: readonly TreeFile[] },
): SkillFile[] {
  const base = `${prefix}${pathKey(dir)}/`;
  const out: SkillFile[] = [];
  for (const n of tree.notes) {
    if (!pathKey(n.path).startsWith(base)) continue;
    const path = n.path.slice(base.length);
    if (pathKey(path) !== pathKey(SKILL_FILE)) out.push({ path, kind: 'note', id: n.id });
  }
  for (const f of tree.files ?? []) {
    const full = `${f.folder}/${f.name}`;
    if (!pathKey(full).startsWith(base)) continue;
    out.push({
      path: full.slice(base.length),
      kind: 'file',
      id: f.id,
      size: f.size,
      contentType: f.contentType,
    });
  }
  return out.sort((a, b) => (pathKey(a.path) < pathKey(b.path) ? -1 : 1));
}

/** A valid skill name from what the user typed: lowercase, hyphens, at most 64 characters. */
export function skillName(input: string): string {
  return input
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_SKILL_NAME)
    .replace(/-+$/, '');
}

/**
 * A SKILL.md: frontmatter `name` and `description` (made one line, in YAML single quotes so
 * any text stays valid YAML), then the instructions.
 */
export function skillNote(name: string, description: string, instructions: string): string {
  const d = description.replace(/\s+/g, ' ').trim().replace(/'/g, "''");
  return `---\nname: ${name}\ndescription: '${d}'\n---\n\n${instructions.trim()}\n`;
}

/** The instructions of a new skill ("New skill" in the apps). */
export const NEW_SKILL_BODY = `# What to do

Write the steps Claude should follow when this skill applies.

Put examples, templates or reference notes in this folder: they are the skill's files, and Claude reads them when these instructions point to them.
`;

/** The description of a new skill: Claude reads it to decide when the skill applies. */
export const NEW_SKILL_DESCRIPTION = 'What this skill does, and when Claude should use it.';

/** One line of the Skills view. */
export type SkillRow = {
  /** The SKILL.md note. */
  id: string;
  path: string;
  dir: string;
  /** The frontmatter name, else the folder name. */
  name: string;
  description: string;
  /** How many files the skill has besides SKILL.md. */
  files: number;
  problems: string[];
  updatedAt: string;
  /** False when the body is not available (offline, not yet downloaded): name only. */
  loaded: boolean;
};

/** The Skills view row of a SKILL.md note; without its body, a name-only row. */
export function skillRow(meta: NoteMeta, body: string | undefined, files: SkillFile[]): SkillRow {
  const dir = skillDirOf(meta.path) ?? '';
  const base = {
    id: meta.id,
    path: meta.path,
    dir,
    files: files.length,
    updatedAt: meta.updatedAt,
  };
  if (body === undefined) {
    return { ...base, name: dir, description: '', problems: [], loaded: false };
  }
  const s = parseSkill(meta.path, body);
  return {
    ...base,
    name: s.name || dir,
    description: s.description,
    problems: s.problems,
    loaded: true,
  };
}

/** Rows whose name, folder or description contain every word of `query`. */
export function filterSkills<T extends SkillRow>(rows: readonly T[], query: string): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...rows];
  return rows.filter((r) => {
    const hay = [r.name, r.dir, r.description].join('\n').toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

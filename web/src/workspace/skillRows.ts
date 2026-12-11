import {
  type NoteMeta,
  type SkillRow,
  skillDirOf,
  skillFiles,
  skillRow,
  type Tree,
} from '@notes/core';
import { loadBodies, type PromptBodies } from './promptRows';

/**
 * The Skills view rows of a vault: one per `Skills/<dir>/SKILL.md`, in path order, with its
 * file count from the tree. Bodies as for prompts (loadBodies); a skill whose SKILL.md can't
 * be had is a name-only row.
 */
export async function loadSkillRows(
  tree: Pick<Tree, 'notes' | 'files'>,
  src: PromptBodies,
): Promise<SkillRow[]> {
  const skills = skillNotes(tree.notes);
  const bodies = await loadBodies(skills, src);
  return skills.map((m) =>
    skillRow(m, bodies.get(m.id), skillFiles(skillDirOf(m.path) ?? '', tree)),
  );
}

/** The SKILL.md notes among `notes`, in path order. */
export function skillNotes(notes: readonly NoteMeta[]): NoteMeta[] {
  return notes.filter((m) => skillDirOf(m.path)).sort((a, b) => a.path.localeCompare(b.path));
}

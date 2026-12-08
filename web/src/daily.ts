/**
 * M9 daily notes and templates on top of the core helpers (formatDate, applyTemplate,
 * dailyNotePath): which notes are templates, and what to create for "today".
 */
import { applyTemplate, dailyNotePath, titleFromPath, type VaultSettings } from '@notes/core';

type PathItem = { id: string; path: string };

/** Notes inside the templates folder (any depth), sorted by path. '' = the vault root. */
export function templatesIn<T extends PathItem>(notes: readonly T[], folder: string): T[] {
  const f = folder.replace(/^\/+|\/+$/g, '').toLowerCase();
  return notes
    .filter((n) => (f ? n.path.toLowerCase().startsWith(`${f}/`) : !n.path.includes('/')))
    .sort((a, b) => a.path.localeCompare(b.path));
}

const sameKey = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export type DailyPlan =
  | { kind: 'open'; noteId: string }
  | { kind: 'create'; path: string; templatePath?: string };

/** Today's daily note: open it when it exists, else create it (from the template, if set). */
export function planDaily(
  settings: VaultSettings,
  notes: readonly PathItem[],
  now: Date,
): DailyPlan {
  const path = dailyNotePath(settings, now);
  const hit = notes.find((n) => sameKey(n.path, path));
  if (hit) return { kind: 'open', noteId: hit.id };
  const tpl = settings.dailyTemplate;
  return tpl && notes.some((n) => sameKey(n.path, tpl))
    ? { kind: 'create', path, templatePath: tpl }
    : { kind: 'create', path };
}

/** The body of a new note created from `template` (or empty) at `path`. */
export function bodyFromTemplate(template: string | undefined, path: string, now: Date): string {
  return applyTemplate(template ?? '', { now, title: titleFromPath(path) });
}

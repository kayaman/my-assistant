/**
 * The one-time move of top-level files into FILES_FOLDER (move-root-files.ts runs it per
 * vault). Since files must live in a folder (packages/core/src/api.ts, M11b), files uploaded
 * before that rule are the only ones left at the top level.
 *
 * Embeds keep their target: resolveEmbed() (packages/core/src/links.ts) finds a name that is
 * unique in the vault wherever it lives, and a top-level name is unique at the top level. Only
 * a name that also exists in another folder could resolve differently once its top-level file
 * is gone from the top level, so those files are listed for a person to check, not moved.
 *
 * Import this after TABLE_NAME is set: the repo modules read it at load time.
 */
import { FILES_FOLDER, type FileMeta } from '@notes/core';
import { HttpError } from '../src/http';
import { listFiles, moveFile } from '../src/repo/files';
import { createFolder } from '../src/repo/folders';

export type RootFile = Pick<FileMeta, 'id' | 'name' | 'folder'>;
/** `move`: safe to move; `check`: the same name (any case) also lives in `elsewhere`. */
export type RootPlan = {
  move: RootFile[];
  check: { file: RootFile; elsewhere: string[] }[];
};

/** Splits a vault's top-level files into those to move and those to check (input order). */
export function planRootMoves(files: RootFile[]): RootPlan {
  const foldersOf = new Map<string, string[]>();
  for (const f of files) {
    if (!f.folder) continue;
    const key = f.name.toLowerCase();
    foldersOf.set(key, [...(foldersOf.get(key) ?? []), f.folder]);
  }
  const plan: RootPlan = { move: [], check: [] };
  for (const f of files) {
    if (f.folder) continue;
    const elsewhere = foldersOf.get(f.name.toLowerCase());
    if (elsewhere) plan.check.push({ file: f, elsewhere: [...elsewhere].sort() });
    else plan.move.push(f);
  }
  return plan;
}

export type VaultResult = {
  plan: RootPlan;
  /** The folder the files went to (stored casing of an existing one), FILES_FOLDER before. */
  folder: string;
  moved: RootFile[];
  failed: { file: RootFile; error: string }[];
};

/**
 * Plans one vault and, with `apply`, creates FILES_FOLDER (adopting an existing folder's
 * casing) and moves the planned files into it. A file the repo refuses (taken meanwhile,
 * deleted) is reported in `failed`; running again picks up whatever is still at the top level.
 */
export async function moveRootFiles(v: string, opts: { apply: boolean }): Promise<VaultResult> {
  const plan = planRootMoves(await listFiles(v));
  const out: VaultResult = { plan, folder: FILES_FOLDER, moved: [], failed: [] };
  if (!opts.apply || !plan.move.length) return out;
  out.folder = await createFolder(v, FILES_FOLDER);
  for (const f of plan.move) {
    try {
      await moveFile(v, f.id, out.folder);
      out.moved.push(f);
    } catch (err) {
      if (!(err instanceof HttpError)) throw err;
      out.failed.push({ file: f, error: err.error });
    }
  }
  return out;
}

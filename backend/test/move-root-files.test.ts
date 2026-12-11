/** backend/scripts/move-root-files.ts: the one-time move of top-level files into Files/. */
import { beforeEach, describe, expect, it } from 'vitest';
import { call, mkFile, mkFileIn, type World, world } from './harness';

const { planRootMoves, moveRootFiles } = await import('../scripts/rootFiles');

const f = (id: string, folder: string, name: string) => ({ id, folder, name });

describe('planRootMoves', () => {
  it('moves top-level files whose name is nowhere else; leaves files in folders alone', () => {
    const plan = planRootMoves([f('1', '', 'a.png'), f('2', 'Trip', 'b.png'), f('3', '', 'c.pdf')]);
    expect(plan.move.map((x) => x.id)).toEqual(['1', '3']);
    expect(plan.check).toEqual([]);
  });

  it('lists a top-level file whose name also exists in a folder (any case), with those folders', () => {
    const plan = planRootMoves([
      f('1', '', 'Photo.jpg'),
      f('2', 'Work', 'photo.JPG'),
      f('3', 'Trip/Day 1', 'Photo.jpg'),
      f('4', '', 'x.png'),
      f('5', 'Files', 'logo.png'),
      f('6', '', 'Logo.png'),
    ]);
    expect(plan.move.map((x) => x.id)).toEqual(['4']);
    expect(plan.check).toEqual([
      { file: f('1', '', 'Photo.jpg'), elsewhere: ['Trip/Day 1', 'Work'] },
      { file: f('6', '', 'Logo.png'), elsewhere: ['Files'] },
    ]);
  });

  it('nothing at the top level: an empty plan', () => {
    expect(planRootMoves([f('1', 'a', 'x.png')])).toEqual({ move: [], check: [] });
    expect(planRootMoves([])).toEqual({ move: [], check: [] });
  });
});

describe('moveRootFiles', () => {
  let w: World;
  beforeEach(() => {
    w = world();
  });

  it('dry run: reports the plan and changes nothing', async () => {
    mkFile(w, 'f1', 'a.png');
    const before = w.table.all();
    const out = await moveRootFiles('v1', { apply: false });
    expect(out.plan.move.map((x) => x.id)).toEqual(['f1']);
    expect(out.moved).toEqual([]);
    expect(w.table.all()).toEqual(before);
  });

  it('apply: creates Files/ and moves the listed files there, the others stay', async () => {
    mkFile(w, 'f1', 'a.png');
    mkFile(w, 'f2', 'b.png');
    await call('POST /api/vaults/{vaultId}/folders', { body: { path: 'Trip' } });
    mkFileIn(w, 'f3', 'Trip', 'B.png');
    const out = await moveRootFiles('v1', { apply: true });
    expect(out.folder).toBe('Files');
    expect(out.moved.map((x) => x.id)).toEqual(['f1']);
    expect(out.failed).toEqual([]);
    expect(out.plan.check.map((c) => c.file.id)).toEqual(['f2']);
    expect(w.table.get('VAULT#v1', 'FOLDER#files')).toMatchObject({ path: 'Files' });
    expect(w.table.get('VAULT#v1', 'FILE#f1')).toMatchObject({ folder: 'Files' });
    expect(w.table.get('VAULT#v1', 'FILENAME#files/a.png')).toMatchObject({ fileId: 'f1' });
    expect(w.table.get('VAULT#v1', 'FILENAME#a.png')).toBeUndefined();
    expect(w.table.get('VAULT#v1', 'FILE#f2')).not.toHaveProperty('folder');
    // Run again: nothing left to move.
    const again = await moveRootFiles('v1', { apply: true });
    expect(again.plan.move).toEqual([]);
  });

  it('apply: an existing files folder keeps its casing', async () => {
    await call('POST /api/vaults/{vaultId}/folders', { body: { path: 'files' } });
    mkFile(w, 'f1', 'a.png');
    const out = await moveRootFiles('v1', { apply: true });
    expect(out.folder).toBe('files');
    expect(w.table.get('VAULT#v1', 'FILE#f1')).toMatchObject({ folder: 'files' });
  });

  it('apply with nothing to move creates no folder', async () => {
    const out = await moveRootFiles('v1', { apply: true });
    expect(out.moved).toEqual([]);
    expect(w.table.get('VAULT#v1', 'FOLDER#files')).toBeUndefined();
  });
});

import 'fake-indexeddb/auto';
import type { Me, Note, Tree } from '@notes/core';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it } from 'vitest';
import { loadCachedMe, openLocalStore, saveCachedMe, wipeLocalData } from '../src/offline/store';

const note = (id: string, version: number, body = `body of ${id}`, path = `${id}.md`): Note => ({
  id,
  path,
  title: id,
  tags: [],
  version,
  updatedAt: '2026-12-08T00:00:00.000Z',
  updatedBy: 'u1',
  body,
});
const tree: Tree = { folders: ['F'], notes: [] };

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
});

describe('offline store: trees and notes', () => {
  it('keeps a tree with its ETag per vault', async () => {
    const s = openLocalStore('u1');
    expect(await s.getTree('v')).toBeUndefined();
    await s.putTree('v', tree, '"e1"');
    expect(await s.getTree('v')).toEqual({ tree, etag: '"e1"' });
    s.close();
  });

  it('stores, lists versions of, and deletes notes per vault', async () => {
    const s = openLocalStore('u1');
    await s.putNotes('v', [note('a', 1), note('b', 3)]);
    await s.putNotes('w', [note('c', 2)]);
    expect(await s.getNote('v', 'a')).toEqual(note('a', 1));
    expect([...(await s.noteVersions('v'))]).toEqual([
      ['a', 1],
      ['b', 3],
    ]);
    await s.deleteNotes('v', ['a']);
    expect(await s.getNote('v', 'a')).toBeUndefined();
    expect([...(await s.noteVersions('w'))]).toEqual([['c', 2]]);
    s.close();
  });

  it('never replaces a note with an older version (checked in the transaction)', async () => {
    const s = openLocalStore('u1');
    await s.putNotes('v', [note('a', 3, 'three')]);
    const written = await s.putNotes('v', [note('a', 2, 'two'), note('b', 1)]);
    expect(written.map((n) => n.id)).toEqual(['b']);
    expect(await s.getNote('v', 'a')).toMatchObject({ version: 3, body: 'three' });
    await s.putNotes('v', [note('a', 4, 'four')]);
    expect(await s.getNote('v', 'a')).toMatchObject({ version: 4, body: 'four' });
    s.close();
  });

  it('remembers recent local writes per vault, forgetting old ones and deleted notes', async () => {
    const s = openLocalStore('u1');
    await s.markWritten('v', ['a', 'b'], 1000);
    await s.markWritten('w', ['c'], 1000);
    await s.markWritten('v', ['d'], 10);
    expect([...(await s.recentWrites('v', 500))].sort()).toEqual(['a', 'b']);
    await s.deleteNotes('v', ['a']);
    expect([...(await s.recentWrites('v', 0))]).toEqual(['b']); // 'd' was cleared above
    s.close();
  });

  it('never shows one user’s data to another', async () => {
    const a = openLocalStore('alice');
    await a.putTree('v', tree);
    await a.putNotes('v', [note('n', 1)]);
    await a.queueSave('v', 'n', 1, 'secret');
    const b = openLocalStore('bob');
    expect(await b.getTree('v')).toBeUndefined();
    expect(await b.getNote('v', 'n')).toBeUndefined();
    expect(await b.outbox()).toEqual([]);
    a.close();
    b.close();
  });
});

describe('offline store: outbox', () => {
  it('coalesces saves per note: the last body wins, the first baseVersion stays', async () => {
    const s = openLocalStore('u1');
    await s.queueSave('v', 'a', 4, 'one');
    await s.queueSave('v', 'b', 1, 'other');
    await s.queueSave('v', 'a', 5, 'two');
    const items = await s.outbox();
    expect(items.map((i) => i.entry)).toEqual([
      { kind: 'save', noteId: 'a', baseVersion: 4, body: 'two' },
      { kind: 'save', noteId: 'b', baseVersion: 1, body: 'other' },
    ]);
    expect(items.every((i) => i.vaultId === 'v')).toBe(true);
    s.close();
  });

  it('folds saves to a note created offline into its create entry', async () => {
    const s = openLocalStore('u1');
    await s.queueCreate('v', 'tmp-1', 'New.md', '');
    await s.queueSave('v', 'tmp-1', 0, 'typed offline');
    expect((await s.outbox()).map((i) => i.entry)).toEqual([
      { kind: 'create', tempId: 'tmp-1', path: 'New.md', body: 'typed offline' },
    ]);
    s.close();
  });

  it('lists the outbox in order, optionally for one vault', async () => {
    const s = openLocalStore('u1');
    await s.queueSave('v', 'a', 1, 'x');
    await s.queueCreate('w', 'tmp-2', 'B.md', 'y');
    await s.queueSave('v', 'c', 2, 'z');
    expect((await s.outbox()).map((i) => i.vaultId)).toEqual(['v', 'w', 'v']);
    expect((await s.outbox('w')).map((i) => i.entry.kind)).toEqual(['create']);
    s.close();
  });

  it('ackSave drops the entry when it still holds the sent body', async () => {
    const s = openLocalStore('u1');
    await s.queueSave('v', 'a', 1, 'x');
    const [item] = await s.outbox();
    await s.ackSave(item!.seq, 'x', 2);
    expect(await s.outbox()).toEqual([]);
    s.close();
  });

  it('ackSave keeps newer text queued on top of the new version', async () => {
    const s = openLocalStore('u1');
    await s.queueSave('v', 'a', 1, 'x');
    const [item] = await s.outbox();
    await s.queueSave('v', 'a', 1, 'x and more'); // typed while the PUT was in flight
    await s.ackSave(item!.seq, 'x', 2);
    expect((await s.outbox()).map((i) => i.entry)).toEqual([
      { kind: 'save', noteId: 'a', baseVersion: 2, body: 'x and more' },
    ]);
    s.close();
  });

  it('ackCreate swaps the temp note for the real one and keeps newer text as a save', async () => {
    const s = openLocalStore('u1');
    await s.queueCreate('v', 'tmp-1', 'New.md', 'a');
    await s.putNotes('v', [note('tmp-1', 0, 'a', 'New.md')]);
    const [item] = await s.outbox();
    await s.queueSave('v', 'tmp-1', 0, 'ab');
    const real = note('n9', 1, 'a', 'New.md');
    await s.ackCreate(item!.seq, 'a', real);
    expect(await s.getNote('v', 'tmp-1')).toBeUndefined();
    expect(await s.getNote('v', 'n9')).toEqual(real);
    expect((await s.outbox()).map((i) => i.entry)).toEqual([
      { kind: 'save', noteId: 'n9', baseVersion: 1, body: 'ab' },
    ]);
    s.close();
  });

  it('replaces and removes entries', async () => {
    const s = openLocalStore('u1');
    await s.queueCreate('v', 'tmp-1', 'New.md', 'a');
    const [item] = await s.outbox();
    await s.updateEntry(item!.seq, {
      kind: 'create',
      tempId: 'tmp-1',
      path: 'New 2.md',
      body: 'a',
    });
    expect((await s.outbox())[0]?.entry).toMatchObject({ path: 'New 2.md' });
    await s.removeEntry(item!.seq);
    expect(await s.outbox()).toEqual([]);
    s.close();
  });
});

describe('offline store: account cache and wipe', () => {
  const me: Me = { user: { id: 'u1', email: 'a@b.c', name: 'A' }, vaults: [] };

  it('caches /api/me per account for offline start', async () => {
    expect(await loadCachedMe('sub-1')).toBeUndefined();
    await saveCachedMe('sub-1', me);
    expect(await loadCachedMe('sub-1')).toEqual(me);
    expect(await loadCachedMe('sub-2')).toBeUndefined();
  });

  it('wipes everything, even with a store still open', async () => {
    const s = openLocalStore('u1');
    await s.putTree('v', tree);
    await s.queueSave('v', 'a', 1, 'x');
    await saveCachedMe('sub-1', me);
    await wipeLocalData();
    const again = openLocalStore('u1');
    expect(await again.getTree('v')).toBeUndefined();
    expect(await again.outbox()).toEqual([]);
    expect(await loadCachedMe('sub-1')).toBeUndefined();
    again.close();
  });
});

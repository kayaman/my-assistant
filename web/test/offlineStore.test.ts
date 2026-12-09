import 'fake-indexeddb/auto';
import type { Me, Note, Tree } from '@notes/core';
import { IDBFactory } from 'fake-indexeddb';
import { openDB } from 'idb';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  loadCachedMe,
  openLocalStore,
  saveCachedMe,
  wipeLocalData,
  wipeUser,
} from '../src/offline/store';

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
    await s.putNotes('v', [note('a', 4, 'x', 'A.md'), note('b', 1, 'x', 'B.md')]);
    await s.queueSave('v', 'a', 4, 'one');
    await s.queueSave('v', 'b', 1, 'other');
    await s.queueSave('v', 'a', 5, 'two');
    const items = await s.outbox();
    expect(items.map((i) => i.entry)).toEqual([
      { kind: 'save', noteId: 'a', baseVersion: 4, basePath: 'A.md', body: 'two' },
      { kind: 'save', noteId: 'b', baseVersion: 1, basePath: 'B.md', body: 'other' },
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
    await s.putNotes('v', [note('a', 1, 'x', 'A.md')]);
    await s.queueSave('v', 'a', 1, 'x');
    const [item] = await s.outbox();
    await s.queueSave('v', 'a', 1, 'x and more'); // typed while the PUT was in flight
    await s.ackSave(item!.seq, 'x', 2);
    expect((await s.outbox()).map((i) => i.entry)).toEqual([
      { kind: 'save', noteId: 'a', baseVersion: 2, basePath: 'A.md', body: 'x and more' },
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
      { kind: 'save', noteId: 'n9', baseVersion: 1, basePath: 'New.md', body: 'ab' },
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

describe('offline store: structure', () => {
  const base = { version: 3, path: 'A/x.md' };
  const entries = async (s: ReturnType<typeof openLocalStore>) =>
    (await s.outbox('v')).map((i) => i.entry);

  it('queueMove on an existing note creates a bare save with basePath', async () => {
    const s = openLocalStore('u1');
    await s.queueMove('v', 'n1', base, 'B/y.md');
    expect(await entries(s)).toEqual([
      { kind: 'save', noteId: 'n1', baseVersion: 3, basePath: 'A/x.md', path: 'B/y.md' },
    ]);
    s.close();
  });

  it('queueMove back to basePath clears path and drops an empty record', async () => {
    const s = openLocalStore('u1');
    await s.queueMove('v', 'n1', base, 'B/y.md');
    await s.queueMove('v', 'n1', base, 'A/x.md');
    expect(await entries(s)).toEqual([]);
    await s.putNotes('v', [note('n1', 3, 'b', 'A/x.md')]);
    await s.queueSave('v', 'n1', 3, 'text');
    await s.queueMove('v', 'n1', base, 'B/y.md');
    await s.queueMove('v', 'n1', base, 'A/x.md');
    const [e] = await entries(s);
    expect(e).toMatchObject({ kind: 'save', body: 'text' });
    expect(e).not.toHaveProperty('path');
    s.close();
  });

  it('queueMove on a create changes its path', async () => {
    const s = openLocalStore('u1');
    await s.queueCreate('v', 't1', 'a.md', 'hi');
    await s.queueMove('v', 't1', { version: 0, path: 'a.md' }, 'F/a.md');
    expect(await entries(s)).toEqual([
      { kind: 'create', tempId: 't1', path: 'F/a.md', body: 'hi' },
    ]);
    s.close();
  });

  it('queueDelete then cancelDelete restores body and path', async () => {
    const s = openLocalStore('u1');
    await s.queueSave('v', 'n1', 3, 'text');
    await s.queueMove('v', 'n1', base, 'B/y.md');
    const before = await entries(s);
    await s.queueDelete('v', 'n1', base);
    expect(await entries(s)).toEqual([{ ...before[0], deleted: true }]);
    expect(await s.cancelDelete('v', 'n1')).toBe(true);
    expect(await entries(s)).toEqual(before);
    expect(await s.cancelDelete('v', 'n1')).toBe(false);
    s.close();
  });

  it('queueDelete on a bare note adds a save that cancelDelete removes', async () => {
    const s = openLocalStore('u1');
    await s.queueDelete('v', 'n1', base);
    expect(await entries(s)).toEqual([
      { kind: 'save', noteId: 'n1', baseVersion: 3, basePath: 'A/x.md', deleted: true },
    ]);
    expect(await s.cancelDelete('v', 'n1')).toBe(true);
    expect(await entries(s)).toEqual([]);
    s.close();
  });

  it('queueDelete on a create marks it deleted; cancelDelete restores it', async () => {
    const s = openLocalStore('u1');
    await s.queueCreate('v', 't1', 'a.md', 'hi');
    await s.queueDelete('v', 't1', { version: 0, path: 'a.md' });
    expect(await entries(s)).toEqual([
      { kind: 'create', tempId: 't1', path: 'a.md', body: 'hi', deleted: true },
    ]);
    expect(await s.cancelDelete('v', 't1')).toBe(true);
    expect(await entries(s)).toEqual([{ kind: 'create', tempId: 't1', path: 'a.md', body: 'hi' }]);
    s.close();
  });

  it('queueSave after queueMove folds into the same record', async () => {
    const s = openLocalStore('u1');
    await s.queueMove('v', 'n1', base, 'B/y.md');
    await s.queueSave('v', 'n1', 3, 'text');
    const out = await entries(s);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ body: 'text', path: 'B/y.md' });
    s.close();
  });

  it('queueFolder mkdir then rmdir of the same path (any case) cancels both', async () => {
    const s = openLocalStore('u1');
    await s.queueFolder('v', 'mkdir', 'Projects/New');
    await s.queueFolder('v', 'mkdir', 'projects/new');
    expect(await entries(s)).toHaveLength(1);
    await s.queueFolder('v', 'rmdir', 'PROJECTS/NEW');
    expect(await entries(s)).toEqual([]);
    s.close();
  });

  it('ackSave with a pending path keeps the record without body, rebased', async () => {
    const s = openLocalStore('u1');
    await s.queueMove('v', 'n1', base, 'B/y.md');
    await s.queueSave('v', 'n1', 3, 'text');
    const [item] = await s.outbox('v');
    await s.ackSave(item?.seq ?? 0, 'text', 4);
    expect(await entries(s)).toEqual([
      { kind: 'save', noteId: 'n1', baseVersion: 4, basePath: 'A/x.md', path: 'B/y.md' },
    ]);
    s.close();
  });

  it('ackSave without a pending path or delete removes the record', async () => {
    const s = openLocalStore('u1');
    await s.queueSave('v', 'n1', 3, 'text');
    const [item] = await s.outbox('v');
    await s.ackSave(item?.seq ?? 0, 'text', 4);
    expect(await entries(s)).toEqual([]);
    s.close();
  });

  it('modifyEntry rewrites, removes or leaves a record in one transaction', async () => {
    const s = openLocalStore('u1');
    await s.queueMove('v', 'n1', base, 'B/y.md');
    const [a] = await s.outbox('v');
    const seq = a?.seq ?? 0;
    // Text queued at the same moment lands before or after, never in between.
    await Promise.all([
      s.modifyEntry(seq, (e) => (e.kind === 'save' ? { ...e, baseVersion: 4 } : undefined)),
      s.queueSave('v', 'n1', 3, 'text'),
    ]);
    expect(await entries(s)).toEqual([
      expect.objectContaining({ baseVersion: 4, path: 'B/y.md', body: 'text' }),
    ]);
    await s.modifyEntry(seq, () => undefined);
    expect(await entries(s)).toHaveLength(1);
    await s.modifyEntry(seq, () => null);
    expect(await entries(s)).toEqual([]);
    s.close();
  });

  it('upgrade from v2 fills basePath', async () => {
    const raw = await openDB('notes-offline', 2, {
      upgrade(d) {
        d.createObjectStore('me', { keyPath: 'account' });
        d.createObjectStore('trees', { keyPath: ['userId', 'vaultId'] });
        d.createObjectStore('notes', { keyPath: ['userId', 'vaultId', 'id'] }).createIndex(
          'byVault',
          ['userId', 'vaultId'],
        );
        d.createObjectStore('outbox', { keyPath: 'seq', autoIncrement: true }).createIndex(
          'byUser',
          'userId',
        );
        d.createObjectStore('writes', { keyPath: ['userId', 'vaultId', 'id'] });
      },
    });
    await raw.put('notes', {
      userId: 'u1',
      vaultId: 'v',
      id: 'n1',
      note: note('n1', 3, 'b', 'A/x.md'),
    });
    for (const noteId of ['n1', 'gone']) {
      await raw.add('outbox', {
        userId: 'u1',
        vaultId: 'v',
        entry: { kind: 'save', noteId, baseVersion: 3, body: 'text' },
      });
    }
    raw.close();
    const s = openLocalStore('u1');
    const out = await entries(s);
    expect(out[0]).toMatchObject({ noteId: 'n1', basePath: 'A/x.md' });
    expect(out[1]).toMatchObject({ noteId: 'gone', basePath: 'Recovered note.md' });
    s.close();
  });
});

describe('offline store: attachments kept offline (M11b)', () => {
  const blob = (text: string) => new Blob([text], { type: 'text/plain' });

  it('keeps pinned folders per user and vault', async () => {
    const s = openLocalStore('u1');
    expect(await s.getPinned('v')).toEqual([]);
    await s.setPinned('v', ['Trip', '']);
    expect(await s.getPinned('v')).toEqual(['Trip', '']);
    expect(await s.getPinned('w')).toEqual([]);
    const other = openLocalStore('u2');
    expect(await other.getPinned('v')).toEqual([]);
    other.close();
    s.close();
  });

  it('stores, lists and deletes file blobs per vault', async () => {
    const s = openLocalStore('u1');
    await s.putBlob('v', 'f1', blob('one'));
    await s.putBlob('v', 'f2', blob('two'));
    await s.putBlob('w', 'f3', blob('three'));
    expect(await (await s.getBlob('v', 'f1'))?.text()).toBe('one');
    expect([...(await s.blobIds('v'))].sort()).toEqual(['f1', 'f2']);
    await s.deleteBlobs('v', ['f1']);
    expect(await s.getBlob('v', 'f1')).toBeUndefined();
    expect([...(await s.blobIds('v'))]).toEqual(['f2']);
    const other = openLocalStore('u2');
    expect(await other.getBlob('w', 'f3')).toBeUndefined();
    other.close();
    s.close();
  });

  it('sign-out (wipeUser) removes the user’s blobs and pins, not another user’s', async () => {
    const a = openLocalStore('u1');
    const b = openLocalStore('u2');
    await a.putBlob('v', 'f1', blob('a'));
    await a.setPinned('v', ['']);
    await b.putBlob('v', 'f1', blob('b'));
    await b.setPinned('v', ['X']);
    a.close();
    b.close();
    await wipeUser('u1');
    const a2 = openLocalStore('u1');
    const b2 = openLocalStore('u2');
    expect(await a2.getBlob('v', 'f1')).toBeUndefined();
    expect(await a2.getPinned('v')).toEqual([]);
    expect(await (await b2.getBlob('v', 'f1'))?.text()).toBe('b');
    expect(await b2.getPinned('v')).toEqual(['X']);
    a2.close();
    b2.close();
  });

  it('account deletion (wipeLocalData) removes blobs and pins', async () => {
    const s = openLocalStore('u1');
    await s.putBlob('v', 'f1', blob('a'));
    await s.setPinned('v', ['']);
    await wipeLocalData();
    const again = openLocalStore('u1');
    expect(await again.getBlob('v', 'f1')).toBeUndefined();
    expect(await again.getPinned('v')).toEqual([]);
    again.close();
  });

  it('upgrade from v3 keeps every record and adds the new stores', async () => {
    const raw = await openDB('notes-offline', 3, {
      upgrade(d) {
        d.createObjectStore('me', { keyPath: 'account' });
        d.createObjectStore('trees', { keyPath: ['userId', 'vaultId'] });
        d.createObjectStore('notes', { keyPath: ['userId', 'vaultId', 'id'] }).createIndex(
          'byVault',
          ['userId', 'vaultId'],
        );
        d.createObjectStore('outbox', { keyPath: 'seq', autoIncrement: true }).createIndex(
          'byUser',
          'userId',
        );
        d.createObjectStore('writes', { keyPath: ['userId', 'vaultId', 'id'] });
      },
    });
    await raw.put('trees', { userId: 'u1', vaultId: 'v', tree, etag: '"e"' });
    await raw.put('notes', { userId: 'u1', vaultId: 'v', id: 'n1', note: note('n1', 2) });
    const entry = { kind: 'save', noteId: 'n1', baseVersion: 2, basePath: 'n1.md', body: 'x' };
    await raw.add('outbox', { userId: 'u1', vaultId: 'v', entry });
    await raw.put('writes', { userId: 'u1', vaultId: 'v', id: 'n1', at: 5 });
    raw.close();
    const s = openLocalStore('u1');
    expect(await s.getTree('v')).toEqual({ tree, etag: '"e"' });
    expect(await s.getNote('v', 'n1')).toEqual(note('n1', 2));
    expect((await s.outbox()).map((i) => i.entry)).toEqual([entry]);
    expect([...(await s.recentWrites('v', 0))]).toEqual(['n1']);
    await s.putBlob('v', 'f1', blob('new'));
    expect([...(await s.blobIds('v'))]).toEqual(['f1']);
    s.close();
  });
});

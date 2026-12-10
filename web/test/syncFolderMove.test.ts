/** M12: the sync engine around a folder move: flush first, pins follow, gone pins drop. */
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type LocalStore, openLocalStore } from '../src/offline/store';
import { SyncEngine } from '../src/offline/sync';
import { FakeServer } from './syncFake';

let stores: LocalStore[] = [];
beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  stores = [];
});
afterEach(() => {
  for (const s of stores) s.close();
});

function setup() {
  const server = new FakeServer('v');
  const store = openLocalStore('u1');
  stores.push(store);
  const net = { online: true };
  const engine = new SyncEngine({
    api: server,
    store,
    userId: 'u1',
    isOnline: () => net.online,
    timers: { set: () => 0, clear: () => {} },
    locks: null,
    channel: null,
    fetchBlob: async (url) => new Blob([`bytes of ${url}`]),
  });
  engine.setVaults(['v'], 'v');
  const synced = async () => {
    await engine.sync();
    await engine.filesIdle();
  };
  return { server, engine, net, synced };
}

/** The server moves folder `from` to `to` (as the move job does). */
function serverMove(server: FakeServer, from: string, to: string) {
  const re = (p: string) =>
    p === from || p.startsWith(`${from}/`) ? to + p.slice(from.length) : p;
  for (const n of [...server.notes.values()])
    if (re(n.path) !== n.path) server.rename(n.id, re(n.path));
  server.folders = new Set([...server.folders].map(re));
  server.files = server.files.map((f) => ({ ...f, folder: re(f.folder) }));
}

describe('sync engine: folder moves', () => {
  it('flush sends what waits and says whether the vault is clear', async () => {
    const { server, engine, net, synced } = setup();
    const n = server.add('Work/Plan.md', 'a');
    await synced();
    net.online = false;
    await engine.save('v', n.id, 1, 'b');
    net.online = true;
    expect(await engine.flush('v')).toBe(true);
    expect(server.notes.get(n.id)?.body).toBe('b');

    server.down = true;
    await engine.save('v', n.id, 2, 'c');
    expect(await engine.flush('v')).toBe(false);
  });

  it('on the moving device the pins follow the folder and its files stay held', async () => {
    const { server, engine, synced } = setup();
    server.add('Work/Plan.md', 'a');
    server.folders.add('Work');
    server.folders.add('Work/Q1');
    server.addFile('f1', 'Work/Q1');
    server.addFile('f2', 'Other');
    server.folders.add('Other');
    await synced();
    await engine.setPinned('v', ['Work/Q1', 'Other']);
    await engine.filesIdle();
    expect([...(await engine.heldFiles('v'))].sort()).toEqual(['f1', 'f2']);

    serverMove(server, 'Work', 'Archive/Work');
    server.folders.add('Archive');
    await engine.folderMoved('v', 'Work', 'Archive/Work');
    await engine.filesIdle();
    expect(await engine.pinnedFolders('v')).toEqual(['Archive/Work/Q1', 'Other']);
    expect([...(await engine.heldFiles('v'))].sort()).toEqual(['f1', 'f2']);
    expect((await engine.readTree('v'))?.notes[0]?.path).toBe('Archive/Work/Plan.md');
  });

  it('on another device a pinned folder that disappeared is dropped', async () => {
    const { server, engine, synced } = setup();
    server.folders.add('Work');
    server.folders.add('Keep');
    server.addFile('f1', 'Work');
    await synced();
    await engine.setPinned('v', ['', 'Work', 'Keep']);
    await engine.filesIdle();

    serverMove(server, 'Work', 'Elsewhere');
    await synced();
    expect(await engine.pinnedFolders('v')).toEqual(['', 'Keep']);
  });

  it('a folder only implied by a note keeps its pin', async () => {
    const { server, engine, synced } = setup();
    server.add('Implied/Note.md', 'x');
    await synced();
    await engine.setPinned('v', ['Implied']);
    server.edit([...server.notes.keys()][0] ?? '', 'y');
    await synced();
    expect(await engine.pinnedFolders('v')).toEqual(['Implied']);
  });
});

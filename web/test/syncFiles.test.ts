/** M11b: the sync engine keeps the attachments of pinned folders on the device. */
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type LocalStore, openLocalStore } from '../src/offline/store';
import { SyncEngine, type SyncStatus } from '../src/offline/sync';
import { FakeServer } from './syncFake';

let stores: LocalStore[] = [];
beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  stores = [];
});
afterEach(() => {
  for (const s of stores) s.close();
});

function setup(fetchBlob?: (url: string) => Promise<Blob>) {
  const server = new FakeServer('v');
  const store = openLocalStore('u1');
  stores.push(store);
  const fetched: string[] = [];
  const net = { online: true };
  const engine = new SyncEngine({
    api: server,
    store,
    userId: 'u1',
    isOnline: () => net.online,
    timers: { set: () => 0, clear: () => {} },
    locks: null,
    channel: null,
    fetchBlob:
      fetchBlob ??
      (async (url) => {
        fetched.push(url);
        if (server.down) throw new TypeError('Failed to fetch');
        return new Blob([`bytes of ${url}`]);
      }),
  });
  engine.setVaults(['v'], 'v');
  const statuses: SyncStatus[] = [];
  engine.subscribe((s) => statuses.push(s));
  const synced = async () => {
    await engine.sync();
    await engine.filesIdle();
  };
  return { server, store, engine, fetched, net, statuses, synced };
}

describe('sync engine: attachments kept offline', () => {
  it('the local tree carries the server’s files', async () => {
    const { server, engine, synced } = setup();
    server.addFile('f1', 'Trip');
    await synced();
    expect((await engine.readTree('v'))?.files).toEqual([
      { id: 'f1', name: 'f1.png', folder: 'Trip', size: 4, contentType: 'image/png' },
    ]);
  });

  it('downloads the files under a pinned folder (subfolders too), nothing else', async () => {
    const { server, engine, fetched, synced } = setup();
    server.addFile('a', 'Trip');
    server.addFile('b', 'Trip/Day 1');
    server.addFile('c', 'Work');
    await synced();
    expect(fetched).toEqual([]);
    await engine.setPinned('v', ['Trip']);
    await engine.filesIdle();
    expect([...(await engine.heldFiles('v'))].sort()).toEqual(['a', 'b']);
    expect(await (await engine.localFile('v', 'a'))?.text()).toBe('bytes of fake:a');
    expect(await engine.localFile('v', 'c')).toBeUndefined();
    expect(await engine.pinnedFolders('v')).toEqual(['Trip']);
    // Files are immutable: a later sync doesn't fetch them again.
    await synced();
    expect(fetched.sort()).toEqual(['fake:a', 'fake:b']);
  });

  it('the vault root keeps everything; unpinning deletes the local copies', async () => {
    const { server, engine, synced } = setup();
    server.addFile('a', '');
    server.addFile('b', 'Deep/er');
    await synced();
    await engine.setPinned('v', ['']);
    await engine.filesIdle();
    expect((await engine.heldFiles('v')).size).toBe(2);
    await engine.setPinned('v', []);
    await engine.filesIdle();
    expect((await engine.heldFiles('v')).size).toBe(0);
  });

  it('drops local copies of files moved out of the pinned folder or deleted', async () => {
    const { server, engine, synced } = setup();
    server.addFile('a', 'Trip');
    server.addFile('b', 'Trip');
    await engine.setPinned('v', ['Trip']);
    await synced();
    expect((await engine.heldFiles('v')).size).toBe(2);
    server.files = server.files.filter((f) => f.id !== 'a');
    const b = server.files.find((f) => f.id === 'b');
    if (b) b.folder = 'Work';
    await synced();
    expect((await engine.heldFiles('v')).size).toBe(0);
  });

  it('a failed download is retried on the next sync', async () => {
    const { server, engine, synced } = setup();
    server.addFile('a', 'Trip');
    server.addFile('b', 'Trip');
    server.failUrl.add('a');
    await engine.setPinned('v', ['Trip']);
    await synced();
    expect([...(await engine.heldFiles('v'))]).toEqual(['b']);
    server.failUrl.clear();
    await synced();
    expect([...(await engine.heldFiles('v'))].sort()).toEqual(['a', 'b']);
  });

  it('downloads two at a time and reports how many are left', async () => {
    let inFlight = 0;
    let most = 0;
    const gates: (() => void)[] = [];
    const { server, engine, statuses, synced } = setup(async (url) => {
      inFlight++;
      most = Math.max(most, inFlight);
      await new Promise<void>((r) => gates.push(r));
      inFlight--;
      return new Blob([url]);
    });
    for (const id of ['a', 'b', 'c', 'd', 'e']) server.addFile(id, 'Trip');
    await synced();
    await engine.setPinned('v', ['Trip']);
    const done = engine.filesIdle();
    while ((await engine.heldFiles('v')).size < 5) {
      await new Promise((r) => setTimeout(r, 5));
      gates.shift()?.();
    }
    await done;
    expect(most).toBe(2);
    const counts = statuses.map((s) => s.downloading ?? 0);
    expect(counts).toContain(5);
    expect(counts.at(-1)).toBe(0);
  });

  it('offline: nothing is fetched and nothing held is lost', async () => {
    const { server, engine, net, fetched, synced } = setup();
    server.addFile('a', 'Trip');
    await engine.setPinned('v', ['Trip']);
    await synced();
    server.addFile('b', 'Trip');
    net.online = false;
    server.down = true;
    await synced();
    await engine.setPinned('v', ['Trip', 'Work']);
    await engine.filesIdle();
    expect([...(await engine.heldFiles('v'))]).toEqual(['a']);
    expect(fetched).toEqual(['fake:a']);
  });

  it('a pre-M11b tree without files deletes nothing it never had', async () => {
    const { server, engine, synced } = setup();
    server.noFilesInTree = true;
    await engine.setPinned('v', ['']);
    await synced();
    expect((await engine.readTree('v'))?.files).toBeUndefined();
    expect((await engine.heldFiles('v')).size).toBe(0);
  });

  it('tells listeners when the local copies change', async () => {
    const { server, engine, synced } = setup();
    server.addFile('a', 'Trip');
    await synced();
    const seen: string[] = [];
    engine.onFiles((v) => seen.push(v));
    await engine.setPinned('v', ['Trip']);
    await engine.filesIdle();
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((v) => v === 'v')).toBe(true);
  });
});

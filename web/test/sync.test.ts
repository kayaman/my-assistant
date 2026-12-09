import 'fake-indexeddb/auto';
import type { Note } from '@notes/core';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ForbiddenError, PathTakenError } from '../src/api';
import type { Draft } from '../src/drafts';
import { UNDO_GRACE_MS } from '../src/offline/outbox';
import { type LocalStore, openLocalStore } from '../src/offline/store';
import {
  type ChannelLike,
  type LockManagerLike,
  type NoteEvent,
  SyncEngine,
  type SyncStatus,
} from '../src/offline/sync';
import { FakeServer } from './syncFake';

type Timer = { fn: () => void; ms: number };

/** In-memory Web Locks: exclusive, granted in request order. */
function fakeLocks(): LockManagerLike {
  const tails = new Map<string, Promise<unknown>>();
  return {
    request<T>(name: string, cb: () => Promise<T>): Promise<T> {
      const run = (tails.get(name) ?? Promise.resolve()).then(() => cb());
      tails.set(
        name,
        run.catch(() => {}),
      );
      return run;
    },
  };
}

/** In-memory BroadcastChannel: a message reaches every other member, never the sender. */
function channelHub() {
  const members = new Set<ChannelLike>();
  return (): ChannelLike => {
    const c: ChannelLike = {
      onmessage: null,
      postMessage(data) {
        for (const o of members) {
          if (o !== c) queueMicrotask(() => o.onmessage?.({ data: structuredClone(data) }));
        }
      },
      close() {
        members.delete(c);
      },
    };
    members.add(c);
    return c;
  };
}

/** Lets queued messages and the IndexedDB work they start finish. */
const settle = () => new Promise((r) => setTimeout(r, 20));

type Tabs = {
  server: FakeServer;
  drafts: Map<string, Draft>;
  locks: LockManagerLike;
  channel: () => ChannelLike;
};
function tabs(): Tabs {
  return {
    server: new FakeServer('v'),
    drafts: new Map(),
    locks: fakeLocks(),
    channel: channelHub(),
  };
}

function setup(opts: { online?: boolean; shared?: Tabs } = {}) {
  const server = opts.shared?.server ?? new FakeServer('v');
  const store = openLocalStore('u1');
  stores.push(store);
  const drafts = opts.shared?.drafts ?? new Map<string, Draft>();
  const timers: Timer[] = [];
  const net = { online: opts.online ?? true };
  const clock = { now: 1_000_000 };
  let temp = 0;
  const engine = new SyncEngine({
    api: server,
    store,
    isOnline: () => net.online,
    drafts: {
      stash: (v, id, d) => void drafts.set(`${v}/${id}`, d),
      take: (v, id) => drafts.get(`${v}/${id}`),
      clear: (v, id) => void drafts.delete(`${v}/${id}`),
    },
    timers: {
      set: (fn, ms) => {
        const t = { fn, ms };
        timers.push(t);
        return t;
      },
      clear: (h) => {
        const i = timers.indexOf(h as Timer);
        if (i >= 0) timers.splice(i, 1);
      },
    },
    newTempId: () => `tmp-${++temp}`,
    now: () => clock.now,
    userId: 'u1',
    locks: opts.shared?.locks ?? null,
    channel: opts.shared?.channel() ?? null,
  });
  engine.setVaults(['v'], 'v');
  const events: NoteEvent[] = [];
  engine.onNote((e) => events.push(e));
  const statuses: SyncStatus[] = [];
  engine.subscribe((s) => statuses.push(s));
  return { server, store, drafts, timers, net, clock, engine, events, statuses };
}

let stores: LocalStore[] = [];
beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  stores = [];
});
afterEach(() => {
  for (const s of stores) s.close();
});

describe('sync engine: pulling a vault', () => {
  it('downloads the tree and every body on first sync, then polls with If-None-Match', async () => {
    const t = setup();
    const a = t.server.add('A.md', 'alpha');
    t.server.add('B.md', 'beta');
    await t.engine.sync();
    expect(t.server.ops()).toEqual(['tree', 'batch']);
    expect((await t.store.getNote('v', a.id))?.body).toBe('alpha');
    expect((await t.engine.readTree('v'))?.notes.map((n) => n.path).sort()).toEqual([
      'A.md',
      'B.md',
    ]);
    t.server.calls = [];
    await t.engine.sync();
    expect(t.server.ops()).toEqual(['tree']);
    expect(t.server.calls[0]?.args[1]).toMatch(/^"/);
    expect(t.engine.status).toMatchObject({ online: true, syncing: false, pending: 0 });
    expect(t.engine.status.lastSyncedAt).toBeTypeOf('number');
  });

  it('fetches only notes whose version changed, and reports other devices’ edits', async () => {
    const t = setup();
    const a = t.server.add('A.md', 'alpha');
    const b = t.server.add('B.md', 'beta');
    await t.engine.sync();
    t.server.calls = [];
    t.server.edit(b.id, 'beta 2');
    await t.engine.sync();
    expect(t.server.calls.find((c) => c.op === 'batch')?.args[1]).toEqual([b.id]);
    expect((await t.store.getNote('v', b.id))?.body).toBe('beta 2');
    expect(t.events).toEqual([
      { kind: 'remote', vaultId: 'v', note: expect.objectContaining({ id: b.id, version: 2 }) },
    ]);
    expect((await t.store.getNote('v', a.id))?.version).toBe(1);
  });

  it('a pull never rolls back a newer version saved while the batch was in flight', async () => {
    const t = setup();
    const a = t.server.add('A.md', 'alpha');
    await t.engine.sync();
    t.server.edit(a.id, 'alpha 2'); // the pull will fetch v2
    const newer = { ...(await t.store.getNote('v', a.id))!, version: 3, body: 'alpha 3' };
    const versions = t.store.noteVersions.bind(t.store);
    let calls = 0;
    // Our own save of v3 lands between reading the versions and writing the batch.
    t.store.noteVersions = async (v) => {
      const m = await versions(v);
      if (++calls === 2) await t.store.putNotes('v', [newer]);
      return m;
    };
    await t.engine.pullVault('v');
    expect(await t.store.getNote('v', a.id)).toMatchObject({ version: 3, body: 'alpha 3' });
    expect(t.events.filter((e) => e.kind === 'remote')).toEqual([]);
  });

  it('refreshing a note never rolls back a newer local version', async () => {
    const t = setup();
    const a = t.server.add('A.md', 'alpha');
    await t.engine.sync();
    t.server.edit(a.id, 'alpha 2');
    const newer = { ...(await t.store.getNote('v', a.id))!, version: 3, body: 'alpha 3' };
    const get = t.store.getNote.bind(t.store);
    t.store.getNote = async (v, id) => {
      const n = await get(v, id);
      await t.store.putNotes('v', [newer]);
      return n;
    };
    await t.engine.refreshNote('v', a.id);
    t.store.getNote = get;
    expect(await t.store.getNote('v', a.id)).toMatchObject({ version: 3, body: 'alpha 3' });
    expect(t.events.filter((e) => e.kind === 'remote')).toEqual([]);
  });

  it('asks again for deferred ids', async () => {
    const t = setup();
    for (const p of ['A.md', 'B.md', 'C.md']) t.server.add(p, p);
    t.server.batchLimit = 1;
    await t.engine.sync();
    expect(t.server.ops()).toEqual(['tree', 'batch', 'batch', 'batch']);
    expect((await t.store.noteVersions('v')).size).toBe(3);
  });

  it('drops notes gone from the tree, but keeps those with pending changes', async () => {
    const t = setup();
    const a = t.server.add('A.md', 'alpha');
    const b = t.server.add('B.md', 'beta');
    await t.engine.sync();
    t.net.online = false;
    await t.engine.save('v', b.id, 1, 'beta offline');
    t.server.notes.delete(a.id);
    t.server.notes.delete(b.id);
    // Pull without replaying: b has an outbox entry and must survive.
    await t.engine.pullVault('v');
    expect(await t.store.getNote('v', a.id)).toBeUndefined();
    expect(await t.store.getNote('v', b.id)).toBeDefined();
    expect(t.events).toContainEqual({ kind: 'gone', vaultId: 'v', noteId: a.id });
  });

  it('keeps a note just created here although the (eventually consistent) tree lacks it', async () => {
    const t = setup();
    await t.engine.sync();
    const n = await t.engine.create('v', 'Fresh.md', 'new');
    t.server.treeLag.add(n.id);
    await t.engine.sync();
    expect(await t.store.getNote('v', n.id)).toMatchObject({ body: 'new' });
    expect(t.events.filter((e) => e.kind === 'gone')).toEqual([]);
    expect((await t.engine.readTree('v'))?.notes.map((x) => x.id)).toContain(n.id);
  });

  it('a tree requested before a create and answered after it doesn’t drop the note', async () => {
    const t = setup();
    await t.engine.sync();
    const real = t.server.treeIfChanged.bind(t.server);
    let created: string | undefined;
    t.server.treeIfChanged = async (v, etag) => {
      const res = await real(v, etag); // the server read the tree before the create
      created = (await t.engine.create('v', 'Raced.md', 'x')).id;
      return res;
    };
    await t.engine.sync();
    t.server.treeIfChanged = real;
    expect(created && (await t.store.getNote('v', created))).toMatchObject({ body: 'x' });
    expect(t.events.filter((e) => e.kind === 'gone')).toEqual([]);
  });

  it('keeps a note a replayed create just made while the tree lags', async () => {
    const t = setup();
    await t.engine.sync();
    t.net.online = false;
    await t.engine.create('v', 'Offline.md', 'o');
    t.net.online = true;
    const create = t.server.createNote.bind(t.server);
    t.server.createNote = async (v, req) => {
      const n = await create(v, req);
      t.server.treeLag.add(n.id);
      return n;
    };
    await t.engine.sync();
    const id = [...t.server.notes.keys()][0] as string;
    expect(await t.store.getNote('v', id)).toMatchObject({ body: 'o' });
    expect(t.events.filter((e) => e.kind === 'gone')).toEqual([]);
  });

  it('drops such a note once it has stayed out of the tree for a few minutes', async () => {
    const t = setup();
    await t.engine.sync();
    const n = await t.engine.create('v', 'Fresh.md', 'new');
    t.server.treeLag.add(n.id);
    t.server.notes.delete(n.id); // deleted elsewhere right away
    await t.engine.sync();
    expect(await t.store.getNote('v', n.id)).toBeDefined();
    t.clock.now += 5 * 60_000;
    await t.engine.sync();
    expect(await t.store.getNote('v', n.id)).toBeUndefined();
    expect(t.events).toContainEqual({ kind: 'gone', vaultId: 'v', noteId: n.id });
  });

  it('treats ids the batch reports missing as gone', async () => {
    const t = setup();
    const a = t.server.add('A.md', 'alpha');
    const real = t.server.notesBatch.bind(t.server);
    t.server.notesBatch = async (v, ids) => ({ ...(await real(v, ids)), notes: [], missing: ids });
    await t.engine.sync();
    expect(await t.store.getNote('v', a.id)).toBeUndefined();
  });
});

describe('sync engine: saving', () => {
  it('saves straight to the server when online and nothing is queued', async () => {
    const t = setup();
    const a = t.server.add('A.md', 'alpha');
    await t.engine.sync();
    const r = await t.engine.save('v', a.id, 1, 'alpha 2');
    expect(r).toMatchObject({ kind: 'saved', meta: { version: 2 } });
    expect(await t.store.getNote('v', a.id)).toMatchObject({ version: 2, body: 'alpha 2' });
    expect(await t.store.outbox()).toEqual([]);
  });

  it('queues while offline, without a request, and counts the pending changes', async () => {
    const t = setup();
    const a = t.server.add('A.md', 'alpha');
    await t.engine.sync();
    t.server.calls = [];
    t.net.online = false;
    expect(await t.engine.save('v', a.id, 1, 'offline')).toEqual({ kind: 'queued' });
    expect(t.server.calls).toEqual([]);
    expect(t.engine.status).toMatchObject({ online: false, pending: 1 });
    expect(await t.engine.readNote('v', a.id)).toMatchObject({
      pending: true,
      note: { body: 'offline', version: 1 },
    });
  });

  it('queues when the request fails like a dropped connection, and goes offline', async () => {
    const t = setup();
    const a = t.server.add('A.md', 'alpha');
    await t.engine.sync();
    t.server.down = true;
    expect(await t.engine.save('v', a.id, 1, 'x')).toEqual({ kind: 'queued' });
    expect(t.engine.status).toMatchObject({ online: false, pending: 1 });
  });

  it('replays coalesced saves with If-Match of the first base version', async () => {
    const t = setup();
    const a = t.server.add('A.md', 'alpha');
    await t.engine.sync();
    t.net.online = false;
    await t.engine.save('v', a.id, 1, 'one');
    await t.engine.save('v', a.id, 1, 'two');
    t.net.online = true;
    t.server.calls = [];
    await t.engine.sync();
    expect(t.server.calls.filter((c) => c.op === 'save').map((c) => c.args)).toEqual([
      ['v', a.id, 1, 'two'],
    ]);
    expect(t.server.notes.get(a.id)?.body).toBe('two');
    expect(t.events).toContainEqual({
      kind: 'saved',
      vaultId: 'v',
      noteId: a.id,
      version: 2,
      body: 'two',
    });
    expect(t.engine.status).toMatchObject({ online: true, pending: 0 });
  });

  it('sends later saves through the queue while an entry for the note is pending', async () => {
    const t = setup();
    const a = t.server.add('A.md', 'alpha');
    await t.engine.sync();
    t.net.online = false;
    await t.engine.save('v', a.id, 1, 'one');
    t.net.online = true;
    // Back online, but the queue hasn't drained: this must not race it with a direct PUT.
    const r = await t.engine.save('v', a.id, 1, 'one two');
    expect(r).toEqual({ kind: 'queued' });
    await t.engine.sync();
    expect(t.server.notes.get(a.id)).toMatchObject({ body: 'one two', version: 2 });
  });

  it('turns a 409 on replay into a draft and a conflict, never overwriting', async () => {
    const t = setup();
    const a = t.server.add('A.md', 'alpha');
    await t.engine.sync();
    t.net.online = false;
    await t.engine.save('v', a.id, 1, 'mine');
    t.server.edit(a.id, 'theirs');
    t.net.online = true;
    await t.engine.sync();
    expect(t.server.notes.get(a.id)?.body).toBe('theirs');
    expect(t.drafts.get(`v/${a.id}`)).toMatchObject({ body: 'mine', baseVersion: 1 });
    expect(t.events).toContainEqual({
      kind: 'conflict',
      vaultId: 'v',
      noteId: a.id,
      body: 'mine',
      current: expect.objectContaining({ body: 'theirs', version: 2 }),
    });
    expect(await t.store.outbox()).toEqual([]);
    expect(await t.store.getNote('v', a.id)).toMatchObject({ body: 'theirs', version: 2 });
  });

  it('clears the note’s draft once the replay saved exactly that text', async () => {
    const t = setup();
    const a = t.server.add('A.md', 'alpha');
    await t.engine.sync();
    t.net.online = false;
    await t.engine.save('v', a.id, 1, 'mine');
    t.drafts.set(`v/${a.id}`, { body: 'mine', baseVersion: 1, savedAt: '' });
    t.net.online = true;
    await t.engine.sync();
    expect(t.drafts.has(`v/${a.id}`)).toBe(false);
  });

  it('recreates a note trashed elsewhere instead of dropping the offline text', async () => {
    const t = setup();
    const a = t.server.add('Plan.md', 'alpha');
    await t.engine.sync();
    t.net.online = false;
    await t.engine.save('v', a.id, 1, 'offline text');
    t.server.notes.delete(a.id);
    t.net.online = true;
    await t.engine.sync();
    const created = [...t.server.notes.values()];
    expect(created.map((n) => [n.path, n.body])).toEqual([['Plan.md', 'offline text']]);
    expect(t.events).toContainEqual(
      expect.objectContaining({ kind: 'created', tempId: a.id, note: created[0] }),
    );
  });

  it('stops at a dropped connection, keeps the queue and retries with backoff', async () => {
    const t = setup();
    const a = t.server.add('A.md', 'alpha');
    await t.engine.sync();
    t.net.online = false;
    await t.engine.save('v', a.id, 1, 'x');
    t.net.online = true;
    t.server.down = true;
    t.engine.start({ win: new EventTarget(), doc: visibleDoc() });
    await t.engine.idle();
    expect(await t.store.outbox()).toHaveLength(1);
    expect(t.engine.status.online).toBe(false);
    expect(t.timers.at(-1)?.ms).toBe(5000);
    await t.engine.sync();
    expect(t.timers.at(-1)?.ms).toBe(10_000);
    t.server.down = false;
    await t.engine.sync();
    expect(await t.store.outbox()).toEqual([]);
    expect(t.timers.at(-1)?.ms).toBe(30_000);
    t.engine.dispose();
  });
});

describe('sync engine: creating', () => {
  it('creates online straight away, as "<name> 2.md" when the path is taken', async () => {
    const t = setup();
    t.server.add('Idea.md', '');
    await t.engine.sync();
    const n = await t.engine.create('v', 'Idea.md', 'x');
    expect(n).toMatchObject({ path: 'Idea 2.md', body: 'x' });
    expect(await t.store.getNote('v', n.id)).toEqual(n);
  });

  it('creates offline under a temporary id, visible in the local tree and readable', async () => {
    const t = setup();
    await t.engine.sync();
    t.net.online = false;
    const n = await t.engine.create('v', 'Daily/2026-12-08.md', '# Today');
    expect(n.id).toBe('tmp-1');
    expect((await t.engine.readTree('v'))?.notes.map((x) => x.id)).toContain('tmp-1');
    expect(await t.engine.readNote('v', 'tmp-1')).toMatchObject({
      pending: true,
      note: { path: 'Daily/2026-12-08.md', body: '# Today', version: 0 },
    });
    expect(t.engine.status.pending).toBe(1);
  });

  it('replays creates with path_taken retries and swaps the temp id for the real one', async () => {
    const t = setup();
    await t.engine.sync();
    t.net.online = false;
    await t.engine.create('v', 'Idea.md', '');
    await t.engine.save('v', 'tmp-1', 0, 'typed offline');
    t.server.add('Idea.md', 'someone else’s');
    t.server.add('Idea 2.md', 'and another');
    t.net.online = true;
    await t.engine.sync();
    const mine = [...t.server.notes.values()].find((n) => n.body === 'typed offline');
    expect(mine?.path).toBe('Idea 3.md');
    expect(t.events).toContainEqual({ kind: 'created', vaultId: 'v', tempId: 'tmp-1', note: mine });
    expect(await t.store.getNote('v', 'tmp-1')).toBeUndefined();
    expect((await t.engine.readTree('v'))?.notes.map((n) => n.id)).not.toContain('tmp-1');
    // An editor still holding the temp id saves to the real note.
    expect(await t.engine.readNote('v', 'tmp-1')).toMatchObject({ note: { id: mine?.id } });
    const r = await t.engine.save('v', 'tmp-1', 0, 'typed offline, then more');
    expect(r).toMatchObject({ kind: 'saved' });
    expect(mine && t.server.notes.get(mine.id)?.body).toBe('typed offline, then more');
  });

  it.each(['before', 'after'] as const)(
    'a save racing the create’s ack (%s it is stored) goes to the real id',
    async (when) => {
      const t = setup();
      await t.engine.sync();
      t.net.online = false;
      await t.engine.create('v', 'Race.md', 'one');
      t.net.online = true;
      const ack = t.store.ackCreate.bind(t.store);
      const results: unknown[] = [];
      t.store.ackCreate = async (seq, sent, note) => {
        if (when === 'before') results.push(await t.engine.save('v', 'tmp-1', 0, 'one two'));
        await ack(seq, sent, note);
        if (when === 'after') results.push(await t.engine.save('v', 'tmp-1', 0, 'one two'));
      };
      await t.engine.sync();
      await t.engine.sync();
      const notes = [...t.server.notes.values()];
      expect(
        notes.map((n) => [n.path, n.body]),
        when,
      ).toEqual([['Race.md', 'one two']]);
      expect(t.events.filter((e) => e.kind === 'conflict' || e.kind === 'failed')).toEqual([]);
      expect(await t.store.outbox()).toEqual([]);
    },
  );

  it('picks a free name locally when creating offline', async () => {
    const t = setup();
    t.server.add('Idea.md', '');
    await t.engine.sync();
    t.net.online = false;
    expect((await t.engine.create('v', 'Idea.md', '')).path).toBe('Idea 2.md');
  });
});

describe('sync engine: reading', () => {
  it('opens notes from the local copy, and refreshes them from the network', async () => {
    const t = setup();
    const a = t.server.add('A.md', 'alpha');
    await t.engine.sync();
    t.server.edit(a.id, 'alpha 2');
    expect((await t.engine.readNote('v', a.id))?.note.body).toBe('alpha');
    await t.engine.refreshNote('v', a.id);
    expect(t.events).toContainEqual({
      kind: 'remote',
      vaultId: 'v',
      note: expect.objectContaining({ body: 'alpha 2' }),
    });
    t.server.notes.delete(a.id);
    await t.engine.refreshNote('v', a.id);
    expect(t.events).toContainEqual({ kind: 'gone', vaultId: 'v', noteId: a.id });
  });

  it('fetches a note it doesn’t hold yet, and says so offline', async () => {
    const t = setup();
    const a = t.server.add('A.md', 'alpha');
    expect((await t.engine.loadNote('v', a.id)).note.body).toBe('alpha');
    t.net.online = false;
    const b = t.server.add('B.md', 'beta');
    await expect(t.engine.loadNote('v', b.id)).rejects.toMatchObject({
      name: 'NotAvailableOffline',
    });
  });
});

function visibleDoc() {
  const doc = new EventTarget() as EventTarget & { visibilityState: string };
  doc.visibilityState = 'visible';
  return doc;
}

describe('sync engine: when it polls', () => {
  it('polls every 30 s while visible, not while hidden, and at once on focus/online/visible', async () => {
    const t = setup();
    const win = new EventTarget();
    const doc = visibleDoc();
    const stop = t.engine.start({ win, doc });
    await t.engine.idle();
    expect(t.server.ops()).toEqual(['tree']);
    expect(t.timers.map((x) => x.ms)).toEqual([30_000]);

    t.clock.now += 30_000;
    t.timers[0]?.fn();
    await t.engine.idle();
    expect(t.server.ops()).toEqual(['tree', 'tree']);

    doc.visibilityState = 'hidden';
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(t.timers).toEqual([]);

    t.clock.now += 10_000;
    doc.visibilityState = 'visible';
    doc.dispatchEvent(new Event('visibilitychange'));
    await t.engine.idle();
    t.clock.now += 10_000;
    win.dispatchEvent(new Event('focus'));
    await t.engine.idle();
    win.dispatchEvent(new Event('online'));
    await t.engine.idle();
    expect(t.server.ops()).toEqual(['tree', 'tree', 'tree', 'tree', 'tree']);

    stop();
    expect(t.timers).toEqual([]);
    win.dispatchEvent(new Event('focus'));
    await t.engine.idle();
    expect(t.server.ops()).toHaveLength(5);
  });

  it('polls the open vault every 30 s, the others at start and every 5 minutes', async () => {
    const t = setup();
    t.engine.setVaults(['v', 'w', 'x'], 'v');
    t.engine.start({ win: new EventTarget(), doc: visibleDoc() });
    await t.engine.idle();
    const pulled = () => t.server.calls.filter((c) => c.op === 'tree').map((c) => c.args[0]);
    expect(pulled()).toEqual(['v', 'w', 'x']);
    t.server.calls = [];
    for (let i = 0; i < 9; i++) {
      t.clock.now += 30_000;
      t.timers.at(-1)?.fn();
      await t.engine.idle();
    }
    expect(pulled()).toEqual(['v', 'v', 'v', 'v', 'v', 'v', 'v', 'v', 'v']);
    t.server.calls = [];
    t.clock.now += 30_000; // 5 minutes since the others were pulled
    t.timers.at(-1)?.fn();
    await t.engine.idle();
    expect(pulled()).toEqual(['v', 'w', 'x']);
    // Opening another vault pulls it at once.
    t.server.calls = [];
    t.clock.now += 1_000;
    t.engine.setVaults(['v', 'w', 'x'], 'w');
    await t.engine.idle();
    expect(pulled()).toEqual(['w']);
    t.engine.dispose();
  });

  it('syncs on focus at most every 10 s; coming back online always syncs', async () => {
    const t = setup();
    const win = new EventTarget();
    t.engine.start({ win, doc: visibleDoc() });
    await t.engine.idle();
    t.server.calls = [];
    t.clock.now += 3_000;
    win.dispatchEvent(new Event('focus'));
    await t.engine.idle();
    expect(t.server.ops()).toEqual([]);
    win.dispatchEvent(new Event('online'));
    await t.engine.idle();
    expect(t.server.ops()).toEqual(['tree']);
    t.clock.now += 10_000;
    win.dispatchEvent(new Event('focus'));
    await t.engine.idle();
    expect(t.server.ops()).toEqual(['tree', 'tree']);
    t.engine.dispose();
  });

  it('marks itself offline on the offline event without a request', async () => {
    const t = setup();
    const win = new EventTarget();
    t.engine.start({ win, doc: visibleDoc() });
    await t.engine.idle();
    t.net.online = false;
    win.dispatchEvent(new Event('offline'));
    expect(t.engine.status.online).toBe(false);
    t.engine.dispose();
  });
});

describe('sync engine: writes the server refuses for good', () => {
  async function refusedSave() {
    const t = setup();
    const a = t.server.add('A.md', 'alpha');
    await t.engine.sync();
    t.net.online = false;
    await t.engine.save('v', a.id, 1, 'mine');
    t.net.online = true;
    const realSave = t.server.saveNote.bind(t.server);
    t.server.saveNote = async () => {
      throw new ForbiddenError(403, 'forbidden');
    };
    await t.engine.sync();
    return { ...t, a, realSave };
  }

  it('marks the entry failed, in the store, and stops sending it', async () => {
    const t = await refusedSave();
    const [item] = await t.store.outbox();
    expect(item?.failed).toEqual({ status: 403, code: 'forbidden', message: '403 forbidden' });
    expect(t.engine.status).toMatchObject({ pending: 0, failed: 1 });
    expect(t.events).toContainEqual(
      expect.objectContaining({ kind: 'failed', noteId: t.a.id, status: 403 }),
    );
    t.server.calls = [];
    await t.engine.sync();
    expect(t.server.ops()).not.toContain('save');
    // A fresh engine (a reload) still knows it failed.
    const again = new SyncEngine({ api: t.server, store: t.store, isOnline: () => true });
    await again.sync();
    expect(t.server.ops()).not.toContain('save');
    expect(again.status).toMatchObject({ pending: 0, failed: 1 });
    again.dispose();
  });

  it('keeps later edits out of the failed entry, in an entry of their own', async () => {
    const t = await refusedSave();
    t.server.saveNote = t.realSave;
    expect(await t.engine.save('v', t.a.id, 1, 'mine, edited')).toEqual({ kind: 'queued' });
    await t.engine.sync();
    expect(t.server.notes.get(t.a.id)?.body).toBe('mine, edited');
    const left = await t.store.outbox();
    expect(left.map((i) => [i.entry.kind === 'save' && i.entry.body, !!i.failed])).toEqual([
      ['mine', true],
    ]);
  });

  it('lists a note’s failed entries; discarding one restores the server copy', async () => {
    const t = await refusedSave();
    const failed = await t.engine.failedFor('v', t.a.id);
    expect(failed).toEqual([
      expect.objectContaining({ body: 'mine', failed: expect.objectContaining({ status: 403 }) }),
    ]);
    expect((await t.engine.readNote('v', t.a.id))?.note.body).toBe('mine');
    const note = await t.engine.discardFailed('v', failed[0]?.seq ?? -1);
    expect(note).toMatchObject({ body: 'alpha', version: 1 });
    expect(await t.store.outbox()).toEqual([]);
    expect(await t.engine.readNote('v', t.a.id)).toMatchObject({
      pending: false,
      note: { body: 'alpha' },
    });
    expect(t.engine.status).toMatchObject({ pending: 0, failed: 0 });
  });

  it('discarding a refused create removes the note made offline', async () => {
    const t = setup();
    await t.engine.sync();
    t.net.online = false;
    await t.engine.create('v', 'New.md', 'x');
    t.net.online = true;
    t.server.createNote = async () => {
      throw new ForbiddenError(403, 'forbidden');
    };
    await t.engine.sync();
    const [f] = await t.engine.failedFor('v', 'tmp-1');
    expect(await t.engine.discardFailed('v', f?.seq ?? -1)).toBeUndefined();
    expect(await t.store.getNote('v', 'tmp-1')).toBeUndefined();
    expect((await t.engine.readTree('v'))?.notes ?? []).toEqual([]);
  });
});

describe('sync engine: several tabs share one outbox', () => {
  it('replays it in one tab at a time: no duplicate creates', async () => {
    const shared = tabs();
    const a = setup({ shared });
    const b = setup({ shared });
    await a.engine.sync();
    a.net.online = false;
    b.net.online = false;
    await a.engine.create('v', 'Idea.md', 'offline idea');
    a.net.online = true;
    b.net.online = true;
    await Promise.all([a.engine.sync(), b.engine.sync()]);
    expect([...shared.server.notes.values()].map((n) => n.path)).toEqual(['Idea.md']);
    expect(shared.server.ops().filter((o) => o === 'create')).toHaveLength(1);
    expect(await a.store.outbox()).toEqual([]);
    a.engine.dispose();
    b.engine.dispose();
  });

  it('tells the other tabs what a run did (acks, new ids, trees)', async () => {
    const shared = tabs();
    const a = setup({ shared });
    const b = setup({ shared });
    const n = shared.server.add('A.md', 'alpha');
    await a.engine.sync();
    b.net.online = false;
    await b.engine.save('v', n.id, 1, 'from b');
    await b.engine.create('v', 'B.md', 'new in b');
    b.net.online = true;
    const trees: string[] = [];
    b.engine.onTree((v) => trees.push(v));
    await a.engine.sync(); // tab A replays what tab B queued
    await settle();
    expect(b.events).toContainEqual(
      expect.objectContaining({ kind: 'saved', noteId: n.id, body: 'from b' }),
    );
    const created = b.events.find((e) => e.kind === 'created');
    expect(created).toMatchObject({ tempId: 'tmp-1' });
    expect(b.engine.resolve('v', 'tmp-1')).not.toBe('tmp-1');
    expect(trees).toContain('v');
    expect(b.engine.status).toMatchObject({ pending: 0 });
    a.engine.dispose();
    b.engine.dispose();
  });

  it('only the leader tab polls; another takes over when it is hidden', async () => {
    const shared = tabs();
    const a = setup({ shared });
    const b = setup({ shared });
    const docA = visibleDoc();
    const docB = visibleDoc();
    a.engine.start({ win: new EventTarget(), doc: docA });
    await settle();
    b.engine.start({ win: new EventTarget(), doc: docB });
    await settle();
    await a.engine.idle();
    await b.engine.idle();
    expect(a.timers.length).toBe(1);
    expect(b.timers).toEqual([]);
    docA.visibilityState = 'hidden';
    docA.dispatchEvent(new Event('visibilitychange'));
    await settle();
    await b.engine.idle();
    expect(a.timers).toEqual([]);
    expect(b.timers.length).toBe(1);
    a.engine.dispose();
    b.engine.dispose();
  });
});

describe('fake server: folders', () => {
  it('creates every ancestor and adopts the stored casing', async () => {
    const s = new FakeServer('v');
    expect(await s.createFolder('v', { path: 'Foo/Bar/Baz' })).toEqual({ path: 'Foo/Bar/Baz' });
    expect([...s.folders].sort()).toEqual(['Foo', 'Foo/Bar', 'Foo/Bar/Baz']);
    expect(await s.createFolder('v', { path: 'foo/bar/Qux' })).toEqual({ path: 'Foo/Bar/Qux' });
    expect(await s.createFolder('v', { path: 'foo' })).toEqual({ path: 'Foo' });
    expect([...s.folders].sort()).toEqual(['Foo', 'Foo/Bar', 'Foo/Bar/Baz', 'Foo/Bar/Qux']);
  });

  it('deletes a folder case-insensitively', async () => {
    const s = new FakeServer('v');
    await s.createFolder('v', { path: 'Foo' });
    await s.deleteFolder('v', 'foo');
    expect([...s.folders]).toEqual([]);
  });
});

describe('structure replay', () => {
  /** Online first sync (notes held locally), then offline. */
  async function offline(...paths: string[]) {
    const t = setup();
    const notes = paths.map((p) => t.server.add(p, `${p} body`));
    await t.engine.sync();
    t.net.online = false;
    return { ...t, notes };
  }
  const back = async (t: { net: { online: boolean }; server: FakeServer; engine: SyncEngine }) => {
    t.net.online = true;
    t.server.calls = [];
    await t.engine.sync();
  };
  const saves = (s: FakeServer) => s.calls.filter((c) => c.op === 'save').map((c) => c.args);

  it('own rename replays after the text of a note linking to it', async () => {
    const t = await offline('A.md', 'B.md');
    const [a, b] = t.notes as [Note, Note];
    await t.store.queueMove('v', a.id, { version: 1, path: 'A.md' }, 'A2.md');
    await t.engine.save('v', b.id, 1, 'links to [[A2]]');
    await back(t);
    expect(saves(t.server)).toEqual([
      ['v', b.id, 1, 'links to [[A2]]'],
      ['v', a.id, 1, 'A.md body', 'A2.md'],
    ]);
    expect(t.events).toContainEqual({
      kind: 'moved',
      vaultId: 'v',
      noteId: a.id,
      path: 'A2.md',
      requested: 'A2.md',
    });
    expect(await t.store.outbox()).toEqual([]);
    expect(t.engine.status).toMatchObject({ pending: 0 });
  });

  it('delete of a note changed elsewhere keeps it and emits kept', async () => {
    const t = await offline('A.md');
    const [a] = t.notes as [Note];
    await t.store.queueDelete('v', a.id, { version: 1, path: 'A.md' });
    t.server.edit(a.id, 'theirs');
    await back(t);
    expect(t.server.notes.get(a.id)?.body).toBe('theirs');
    expect(t.events).toContainEqual({
      kind: 'kept',
      vaultId: 'v',
      note: expect.objectContaining({ id: a.id, version: 2, body: 'theirs' }),
    });
    expect(await t.store.getNote('v', a.id)).toMatchObject({ version: 2, body: 'theirs' });
    expect(await t.store.outbox()).toEqual([]);
    expect(t.engine.status).toMatchObject({ pending: 0 });
  });

  it('delete of a note already gone is done', async () => {
    const t = await offline('A.md');
    const [a] = t.notes as [Note];
    await t.store.queueDelete('v', a.id, { version: 1, path: 'A.md' });
    t.server.trash(a.id);
    await back(t);
    expect(t.events).toContainEqual({ kind: 'gone', vaultId: 'v', noteId: a.id });
    expect(await t.store.getNote('v', a.id)).toBeUndefined();
    expect(await t.store.outbox()).toEqual([]);
  });

  it('a replayed delete trashes the note and emits gone', async () => {
    const t = await offline('A.md');
    const [a] = t.notes as [Note];
    await t.store.queueDelete('v', a.id, { version: 1, path: 'A.md' });
    await back(t);
    expect(t.server.calls.find((c) => c.op === 'delete')?.args).toEqual(['v', a.id, 1]);
    expect(t.server.notes.has(a.id)).toBe(false);
    expect(t.events).toContainEqual({ kind: 'gone', vaultId: 'v', noteId: a.id });
    expect(await t.store.getNote('v', a.id)).toBeUndefined();
  });

  it('rename to a taken path is numbered and emits moved with requested', async () => {
    const t = await offline('A.md');
    const [a] = t.notes as [Note];
    await t.store.queueMove('v', a.id, { version: 1, path: 'A.md' }, 'x.md');
    t.server.add('x.md', 'someone else’s');
    await back(t);
    expect(t.server.notes.get(a.id)?.path).toBe('x 2.md');
    expect(t.events).toContainEqual({
      kind: 'moved',
      vaultId: 'v',
      noteId: a.id,
      path: 'x 2.md',
      requested: 'x.md',
    });
    expect(await t.store.getNote('v', a.id)).toMatchObject({ path: 'x 2.md', version: 2 });
    expect(await t.store.outbox()).toEqual([]);
  });

  it('rename conflicting with a rename elsewhere drops ours', async () => {
    const t = await offline('A.md');
    const [a] = t.notes as [Note];
    await t.store.queueMove('v', a.id, { version: 1, path: 'A.md' }, 'Mine.md');
    t.server.rename(a.id, 'Theirs.md');
    await back(t);
    expect(t.server.notes.get(a.id)).toMatchObject({ path: 'Theirs.md', version: 2 });
    expect(saves(t.server)).toHaveLength(1);
    expect(t.events.filter((e) => e.kind === 'moved')).toEqual([]);
    expect(await t.store.getNote('v', a.id)).toMatchObject({ path: 'Theirs.md' });
    expect(await t.store.outbox()).toEqual([]);
    expect(t.engine.status).toMatchObject({ pending: 0 });
  });

  it('rename conflicting with an edit elsewhere retries on the current version', async () => {
    const t = await offline('A.md');
    const [a] = t.notes as [Note];
    await t.store.queueMove('v', a.id, { version: 1, path: 'A.md' }, 'Mine.md');
    t.server.edit(a.id, 'theirs');
    await back(t);
    expect(t.server.notes.get(a.id)).toMatchObject({ body: 'theirs', path: 'Mine.md' });
    expect(saves(t.server)).toEqual([
      ['v', a.id, 1, 'A.md body', 'Mine.md'],
      ['v', a.id, 2, 'theirs', 'Mine.md'],
    ]);
    expect(await t.store.outbox()).toEqual([]);
  });

  it('a rename whose base path is the fallback retries on a conflict instead of dropping', async () => {
    const t = await offline('A.md');
    const [a] = t.notes as [Note];
    await t.store.queueMove('v', a.id, { version: 1, path: 'Recovered note.md' }, 'Mine.md');
    t.server.edit(a.id, 'theirs');
    await back(t);
    expect(t.server.notes.get(a.id)).toMatchObject({ body: 'theirs', path: 'Mine.md' });
  });

  it('a second conflict on a rename rebases it and leaves it for the next run', async () => {
    const t = await offline('A.md');
    const [a] = t.notes as [Note];
    await t.store.queueMove('v', a.id, { version: 1, path: 'A.md' }, 'Mine.md');
    t.server.edit(a.id, 'theirs');
    const real = t.server.saveNote.bind(t.server);
    let n = 0;
    t.server.saveNote = async (v, id, version, req) => {
      if (++n === 2) t.server.edit(a.id, 'theirs again'); // races our retry
      return real(v, id, version, req);
    };
    await back(t);
    expect(saves(t.server)).toHaveLength(2);
    expect((await t.store.outbox()).map((i) => i.entry)).toEqual([
      { kind: 'save', noteId: a.id, baseVersion: 3, basePath: 'A.md', path: 'Mine.md' },
    ]);
    expect(t.engine.status).toMatchObject({ pending: 1 });
    t.server.saveNote = real;
    await back(t);
    expect(t.server.notes.get(a.id)).toMatchObject({ body: 'theirs again', path: 'Mine.md' });
  });

  it('edit + rename of one note sends two PUTs, text first', async () => {
    const t = await offline('A.md');
    const [a] = t.notes as [Note];
    await t.engine.save('v', a.id, 1, 'mine');
    await t.store.queueMove('v', a.id, { version: 1, path: 'A.md' }, 'A2.md');
    await back(t);
    expect(saves(t.server)).toEqual([
      ['v', a.id, 1, 'mine'],
      ['v', a.id, 2, 'mine', 'A2.md'],
    ]);
    expect(t.server.notes.get(a.id)).toMatchObject({ body: 'mine', path: 'A2.md', version: 3 });
    expect(await t.store.outbox()).toEqual([]);
  });

  it('a text conflict keeps the pending rename, which still goes', async () => {
    const t = await offline('A.md');
    const [a] = t.notes as [Note];
    await t.engine.save('v', a.id, 1, 'mine');
    await t.store.queueMove('v', a.id, { version: 1, path: 'A.md' }, 'A2.md');
    t.server.edit(a.id, 'theirs');
    await back(t);
    expect(t.drafts.get(`v/${a.id}`)).toMatchObject({ body: 'mine' });
    expect(t.events).toContainEqual(expect.objectContaining({ kind: 'conflict', noteId: a.id }));
    expect(t.server.notes.get(a.id)).toMatchObject({ body: 'theirs', path: 'A2.md' });
    expect(await t.store.outbox()).toEqual([]);
  });

  it('a text conflict with a rename elsewhere drops our rename too', async () => {
    const t = await offline('A.md');
    const [a] = t.notes as [Note];
    await t.engine.save('v', a.id, 1, 'mine');
    await t.store.queueMove('v', a.id, { version: 1, path: 'A.md' }, 'A2.md');
    t.server.rename(a.id, 'Theirs.md');
    await back(t);
    expect(t.drafts.get(`v/${a.id}`)).toMatchObject({ body: 'mine' });
    expect(t.server.notes.get(a.id)).toMatchObject({ path: 'Theirs.md', version: 2 });
    expect(saves(t.server)).toHaveLength(1);
    expect(await t.store.outbox()).toEqual([]);
  });

  it('a rename without the base text held starts from the server’s note', async () => {
    const t = await offline('A.md');
    const [a] = t.notes as [Note];
    await t.store.queueMove('v', a.id, { version: 1, path: 'A.md' }, 'A2.md');
    await t.store.deleteNotes('v', [a.id]);
    await back(t);
    expect(t.server.ops().slice(0, 2)).toEqual(['get', 'save']);
    expect(t.server.notes.get(a.id)).toMatchObject({ body: 'A.md body', path: 'A2.md' });
  });

  it('create renamed offline posts once at the final path', async () => {
    const t = await offline();
    await t.engine.create('v', 'New.md', 'x');
    await t.store.queueMove('v', 'tmp-1', { version: 0, path: 'New.md' }, 'Final.md');
    await back(t);
    expect(t.server.calls.filter((c) => c.op === 'create').map((c) => c.args)).toEqual([
      ['v', 'Final.md', 'x'],
    ]);
    expect(saves(t.server)).toEqual([]);
    expect([...t.server.notes.values()].map((n) => n.path)).toEqual(['Final.md']);
  });

  it('created then deleted offline sends nothing', async () => {
    const t = await offline();
    await t.engine.create('v', 'New.md', 'x');
    await t.store.queueDelete('v', 'tmp-1', { version: 0, path: 'New.md' });
    await back(t);
    expect(t.server.ops().filter((o) => o !== 'tree' && o !== 'batch')).toEqual([]);
    expect(await t.store.outbox()).toEqual([]);
    expect(await t.store.getNote('v', 'tmp-1')).toBeUndefined();
    expect(t.engine.status).toMatchObject({ pending: 0 });
  });

  it('mkdir then a create inside it: folder POST comes first', async () => {
    const t = await offline();
    await t.store.queueFolder('v', 'mkdir', 'Proj');
    await t.engine.create('v', 'Proj/a.md', 'x');
    await back(t);
    expect(t.server.ops().filter((o) => o === 'createFolder' || o === 'create')).toEqual([
      'createFolder',
      'create',
    ]);
    expect(t.server.folders.has('Proj')).toBe(true);
    expect(await t.store.outbox()).toEqual([]);
  });

  it('rmdir of a folder someone filled is dropped quietly', async () => {
    const t = setup();
    t.server.folders.add('Old');
    await t.engine.sync();
    t.net.online = false;
    await t.store.queueFolder('v', 'rmdir', 'Old');
    t.server.add('Old/n.md', 'new');
    await back(t);
    expect(t.server.ops()).toContain('deleteFolder');
    expect(t.server.folders.has('Old')).toBe(true);
    expect(t.events.filter((e) => e.kind === 'failed')).toEqual([]);
    expect(await t.store.outbox()).toEqual([]);
    expect(t.engine.status).toMatchObject({ pending: 0, failed: 0 });
  });

  it('saved text 404 recreates at the desired path and emits recreated', async () => {
    const t = await offline('A.md');
    const [a] = t.notes as [Note];
    await t.engine.save('v', a.id, 1, 'offline text');
    await t.store.queueMove('v', a.id, { version: 1, path: 'A.md' }, 'Moved.md');
    t.server.trash(a.id);
    await back(t);
    const made = [...t.server.notes.values()];
    expect(made.map((n) => [n.path, n.body])).toEqual([['Moved.md', 'offline text']]);
    expect(t.events).toContainEqual({
      kind: 'recreated',
      vaultId: 'v',
      tempId: a.id,
      note: made[0],
    });
    expect(await t.store.outbox()).toEqual([]);
  });

  it('a delete queued while its create is in flight still deletes the new note', async () => {
    const t = await offline();
    await t.engine.create('v', 'New.md', 'x');
    const create = t.server.createNote.bind(t.server);
    t.server.createNote = async (v, req) => {
      await t.store.queueDelete('v', 'tmp-1', { version: 0, path: 'New.md' });
      return create(v, req);
    };
    await back(t);
    expect(t.server.ops().filter((o) => o === 'create' || o === 'delete')).toEqual([
      'create',
      'delete',
    ]);
    expect([...t.server.notes.values()]).toEqual([]);
    expect(await t.store.outbox()).toEqual([]);
  });

  it('a rename queued while its create is in flight is sent after it', async () => {
    const t = await offline();
    await t.engine.create('v', 'New.md', 'x');
    const create = t.server.createNote.bind(t.server);
    t.server.createNote = async (v, req) => {
      await t.store.queueMove('v', 'tmp-1', { version: 0, path: 'New.md' }, 'Later.md');
      await t.store.queueSave('v', 'tmp-1', 0, 'x y');
      return create(v, req);
    };
    await back(t);
    expect([...t.server.notes.values()].map((n) => [n.path, n.body])).toEqual([
      ['Later.md', 'x y'],
    ]);
    expect(await t.store.outbox()).toEqual([]);
  });

  it('a create numbered on path_taken is not renamed back afterwards', async () => {
    const t = await offline();
    await t.engine.create('v', 'Idea.md', 'x');
    t.server.add('Idea.md', 'theirs');
    await back(t);
    expect(saves(t.server)).toEqual([]);
    expect(await t.store.outbox()).toEqual([]);
  });

  /** A rename that meets an edit elsewhere; `during` runs while its retry PUT is out. */
  async function retriedMove(during: (t: Awaited<ReturnType<typeof offline>>) => Promise<void>) {
    const t = await offline('A.md');
    const [a] = t.notes as [Note];
    await t.store.queueMove('v', a.id, { version: 1, path: 'A.md' }, 'Mine.md');
    t.server.edit(a.id, 'theirs');
    const real = t.server.saveNote.bind(t.server);
    let n = 0;
    t.server.saveNote = async (v, id, version, req) => {
      if (++n === 2) await during(t);
      return real(v, id, version, req);
    };
    return { ...t, a, real };
  }

  it('text typed during a retried move is not rebased over their edit', async () => {
    const t = await retriedMove((t) => t.store.queueSave('v', t.notes[0]?.id ?? '', 1, 'typed'));
    await back(t);
    expect(t.server.notes.get(t.a.id)).toMatchObject({ body: 'theirs', path: 'Mine.md' });
    expect(t.drafts.get(`v/${t.a.id}`)).toMatchObject({ body: 'typed' });
    expect(t.events).toContainEqual(expect.objectContaining({ kind: 'conflict', noteId: t.a.id }));
  });

  it('a delete queued during a retried move meets their edit and keeps the note', async () => {
    const t = await retriedMove((t) =>
      t.store.queueDelete('v', t.notes[0]?.id ?? '', { version: 1, path: 'A.md' }),
    );
    await back(t);
    expect(t.server.notes.get(t.a.id)).toMatchObject({ body: 'theirs', path: 'Mine.md' });
    expect(t.events).toContainEqual(expect.objectContaining({ kind: 'kept' }));
    expect(await t.store.outbox()).toEqual([]);
  });

  it('text typed during a second conflict on a move is not rebased either', async () => {
    const t = await retriedMove(async (t) => {
      const id = t.notes[0]?.id ?? '';
      t.server.edit(id, 'theirs again');
      await t.store.queueSave('v', id, 1, 'typed');
    });
    await back(t);
    expect((await t.store.outbox()).map((i) => i.entry)).toEqual([
      {
        kind: 'save',
        noteId: t.a.id,
        baseVersion: 1,
        basePath: 'A.md',
        path: 'Mine.md',
        body: 'typed',
      },
    ]);
    t.server.saveNote = t.real;
    await back(t);
    expect(t.server.notes.get(t.a.id)).toMatchObject({ body: 'theirs again', path: 'Mine.md' });
    expect(t.drafts.get(`v/${t.a.id}`)).toMatchObject({ body: 'typed' });
  });

  it('a delete queued during a second conflict on a move keeps their note', async () => {
    const t = await retriedMove(async (t) => {
      const id = t.notes[0]?.id ?? '';
      t.server.edit(id, 'theirs again');
      await t.store.queueDelete('v', id, { version: 1, path: 'A.md' });
    });
    await back(t);
    t.server.saveNote = t.real;
    await back(t);
    expect(t.server.notes.get(t.a.id)).toMatchObject({ body: 'theirs again' });
    expect(t.events).toContainEqual(expect.objectContaining({ kind: 'kept' }));
  });

  it('moved carries the path the server stored', async () => {
    const t = await offline('A.md');
    const [a] = t.notes as [Note];
    await t.store.queueMove('v', a.id, { version: 1, path: 'A.md' }, 'Mine.md');
    const real = t.server.saveNote.bind(t.server);
    t.server.saveNote = async (v, id, version, req) => {
      const r = await real(v, id, version, req);
      return r.kind === 'saved' ? { ...r, meta: { ...r.meta, path: 'MINE.md' } } : r;
    };
    await back(t);
    expect(t.events).toContainEqual(
      expect.objectContaining({ kind: 'moved', path: 'MINE.md', requested: 'Mine.md' }),
    );
  });

  it('failedFor gives the held text for a refused move', async () => {
    const t = await offline('A.md');
    const [a] = t.notes as [Note];
    await t.store.queueMove('v', a.id, { version: 1, path: 'A.md' }, 'Mine.md');
    t.server.saveNote = async () => {
      throw new ForbiddenError(403, 'forbidden');
    };
    await back(t);
    expect((await t.engine.failedFor('v', a.id)).map((f) => f.body)).toEqual(['A.md body']);
  });

  it('a refused folder entry is failed; discarding it removes it without a fetch', async () => {
    const t = await offline();
    await t.store.queueFolder('v', 'mkdir', 'Proj');
    t.server.createFolder = async () => {
      throw new ForbiddenError(403, 'forbidden');
    };
    await back(t);
    const [item] = await t.store.outbox();
    expect(item?.failed).toMatchObject({ status: 403 });
    expect(t.engine.status).toMatchObject({ pending: 0, failed: 1 });
    t.server.calls = [];
    expect(await t.engine.discardFailed('v', item?.seq ?? -1)).toBeUndefined();
    expect(t.server.ops()).toEqual([]);
    expect(await t.store.outbox()).toEqual([]);
    expect(t.engine.status).toMatchObject({ pending: 0, failed: 0 });
  });
});

describe('structure while offline', () => {
  /** Online first sync (notes held locally), then offline. */
  async function offline(...paths: string[]) {
    const t = setup();
    const notes = paths.map((p) => t.server.add(p, `${p} body`));
    await t.engine.sync();
    t.net.online = false;
    return { ...t, notes };
  }
  const paths = async (e: SyncEngine) =>
    ((await e.readTree('v'))?.notes ?? []).map((n) => n.path).sort();
  const writes = (s: FakeServer) => s.ops().filter((o) => o !== 'tree' && o !== 'batch');

  it('move offline moves the note in readTree at once', async () => {
    const t = await offline('A.md', 'B.md');
    const [a] = t.notes as [Note];
    let trees = 0;
    t.engine.onTree(() => trees++);
    t.server.calls = [];
    expect(await t.engine.move('v', a.id, 1, ' Proj//A2.md ')).toEqual({ kind: 'queued' });
    expect(t.server.ops()).toEqual([]);
    expect(await paths(t.engine)).toEqual(['B.md', 'Proj/A2.md']);
    expect((await t.engine.readTree('v'))?.folders).toContain('Proj');
    expect((await t.engine.readNote('v', a.id))?.note).toMatchObject({
      path: 'Proj/A2.md',
      title: 'A2',
      body: 'A.md body',
    });
    // The local copy keeps the server's path: the overlay lives in the reads.
    expect((await t.store.getNote('v', a.id))?.path).toBe('A.md');
    expect(trees).toBeGreaterThan(0);
    expect(t.engine.status).toMatchObject({ pending: 1 });
  });

  it('move of an open note with queued text keeps one record', async () => {
    const t = await offline('A.md');
    const [a] = t.notes as [Note];
    await t.engine.save('v', a.id, 1, 'mine');
    await t.engine.move('v', a.id, 1, 'A2.md');
    await t.engine.save('v', a.id, 1, 'mine, more');
    const out = await t.store.outbox();
    expect(out.map((i) => i.entry)).toEqual([
      {
        kind: 'save',
        noteId: a.id,
        baseVersion: 1,
        basePath: 'A.md',
        body: 'mine, more',
        path: 'A2.md',
      },
    ]);
    expect((await t.engine.readNote('v', a.id))?.note).toMatchObject({
      path: 'A2.md',
      body: 'mine, more',
    });
  });

  it('case-only rename is allowed', async () => {
    const t = await offline('notes.md');
    const [a] = t.notes as [Note];
    expect(await t.engine.move('v', a.id, 1, 'Notes.md')).toEqual({ kind: 'queued' });
    expect(await paths(t.engine)).toEqual(['Notes.md']);
    t.net.online = true;
    await t.engine.sync();
    expect(t.server.notes.get(a.id)?.path).toBe('Notes.md');
  });

  it('move onto another note’s path is refused locally', async () => {
    const t = await offline('A.md', 'B.md');
    const [a] = t.notes as [Note];
    await expect(t.engine.move('v', a.id, 1, 'b.md')).rejects.toBeInstanceOf(PathTakenError);
    // Also onto a note created offline, or moved there offline.
    await t.engine.create('v', 'C.md', 'x');
    await expect(t.engine.move('v', a.id, 1, 'C.md')).rejects.toBeInstanceOf(PathTakenError);
    expect(await t.store.outbox()).toHaveLength(1);
    await expect(t.engine.move('v', a.id, 1, 'Bad?.md')).rejects.toMatchObject({
      status: 400,
      code: 'invalid_path',
    });
  });

  it('trash offline hides the note; undoTrash brings it back with its text', async () => {
    const t = await offline('A.md', 'B.md');
    const [a] = t.notes as [Note];
    await t.engine.save('v', a.id, 1, 'mine');
    expect(await t.engine.hasUnsentText('v', a.id)).toBe(true);
    expect(await t.engine.trash('v', a.id, 1)).toEqual({ kind: 'queued' });
    expect(await paths(t.engine)).toEqual(['B.md']);
    expect(await t.engine.undoTrash('v', a.id)).toBe(true);
    expect(await paths(t.engine)).toEqual(['A.md', 'B.md']);
    expect((await t.engine.readNote('v', a.id))?.note.body).toBe('mine');
    expect(await t.engine.undoTrash('v', a.id)).toBe(false);
  });

  /** Holds the fake server's DELETE until `release`; `sent` resolves once it is out. */
  function holdDelete(server: FakeServer) {
    let release = () => {};
    let sent = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const out = new Promise<void>((r) => {
      sent = r;
    });
    const real = server.deleteNote.bind(server);
    server.deleteNote = async (...args: Parameters<FakeServer['deleteNote']>) => {
      sent();
      await gate;
      return real(...args);
    };
    return { release, out };
  }

  it('undo never races a delete already being sent', async () => {
    const t = setup({ shared: tabs() });
    const a = t.server.add('A.md', 'alpha');
    await t.engine.sync();
    t.net.online = false;
    await t.engine.trash('v', a.id, 1);
    const held = holdDelete(t.server);
    t.net.online = true;
    const run = t.engine.sync();
    await held.out;
    const undo = t.engine.undoTrash('v', a.id);
    held.release();
    await run;
    // The DELETE went: nothing to take back locally (the UI restores from the server trash).
    expect(await undo).toBe(false);
    expect(t.server.notes.has(a.id)).toBe(false);
    expect(await t.store.outbox()).toEqual([]);
    expect(await paths(t.engine)).toEqual([]);
  });

  it('undo waits for a delete being sent in this tab, without Web Locks', async () => {
    const t = setup();
    const a = t.server.add('A.md', 'alpha');
    await t.engine.sync();
    t.net.online = false;
    await t.engine.trash('v', a.id, 1);
    const held = holdDelete(t.server);
    t.net.online = true;
    const run = t.engine.sync();
    await held.out;
    const undo = t.engine.undoTrash('v', a.id);
    held.release();
    await run;
    expect(await undo).toBe(false);
    expect(t.server.notes.has(a.id)).toBe(false);
    expect(await t.store.outbox()).toEqual([]);
    expect(await paths(t.engine)).toEqual([]);
  });

  it('text typed while a delete is being sent survives as a new note', async () => {
    const t = setup({ shared: tabs() });
    const a = t.server.add('A.md', 'alpha');
    await t.engine.sync();
    t.net.online = false;
    await t.engine.trash('v', a.id, 1);
    const held = holdDelete(t.server);
    t.net.online = true;
    const run = t.engine.sync();
    await held.out;
    // Another tab still had the note open and typed into it.
    await t.engine.save('v', a.id, 1, 'typed meanwhile');
    held.release();
    await run;
    await t.engine.sync();
    expect(t.events).not.toContainEqual({ kind: 'gone', vaultId: 'v', noteId: a.id });
    expect(await t.store.outbox()).toEqual([]);
    expect([...t.server.notes.values()].map((n) => n.body)).toEqual(['typed meanwhile']);
    expect(t.events).toContainEqual(expect.objectContaining({ kind: 'recreated', tempId: a.id }));
  });

  it('online move never sends held text older than the version it was given', async () => {
    const t = setup();
    const a = t.server.add('A.md', 'alpha');
    await t.engine.sync();
    t.server.edit(a.id, 'theirs'); // v2, not pulled yet
    const r = await t.engine.move('v', a.id, 2, 'B.md');
    expect(r).toMatchObject({ kind: 'moved', meta: { path: 'B.md', version: 3 } });
    expect(t.server.notes.get(a.id)).toMatchObject({ body: 'theirs', path: 'B.md' });
  });

  it('online trash clears the draft and tells the other tabs the note is gone', async () => {
    const t = setup();
    const a = t.server.add('A.md', 'alpha');
    await t.engine.sync();
    t.drafts.set(`v/${a.id}`, { body: 'x', baseVersion: 1, savedAt: '' });
    expect(await t.engine.trash('v', a.id, 1)).toEqual({ kind: 'deleted' });
    expect(t.drafts.has(`v/${a.id}`)).toBe(false);
    expect(t.events).toContainEqual({ kind: 'gone', vaultId: 'v', noteId: a.id });
  });

  it('undo of a note made offline survives a sync tick (R11)', async () => {
    const t = await offline();
    const n = await t.engine.create('v', 'New.md', 'draft');
    expect(await t.engine.trash('v', n.id, 0)).toEqual({ kind: 'queued' });
    // A tick inside the Undo window (online it starts at once) keeps the only copy.
    t.net.online = true;
    t.clock.now += UNDO_GRACE_MS - 1;
    await t.engine.sync();
    expect(writes(t.server)).toEqual([]);
    expect(await t.engine.undoTrash('v', n.id)).toBe(true);
    expect((await t.engine.readNote('v', n.id))?.note.body).toBe('draft');
    // Online, the undo's own tick sends the create.
    await t.engine.idle();
    expect([...t.server.notes.values()].map((x) => x.body)).toEqual(['draft']);
    expect(await paths(t.engine)).toEqual(['New.md']);
  });

  it('a note made offline and deleted is dropped once the Undo window has passed', async () => {
    const t = await offline();
    const n = await t.engine.create('v', 'New.md', 'draft');
    await t.engine.trash('v', n.id, 0);
    t.net.online = true;
    t.clock.now += UNDO_GRACE_MS;
    await t.engine.sync();
    expect(await t.store.outbox()).toEqual([]);
    expect(await t.store.getNote('v', n.id)).toBeUndefined();
    expect(writes(t.server)).toEqual([]);
    expect(await t.engine.undoTrash('v', n.id)).toBe(false);
  });

  it('undo of a queued delete restores text and sends nothing', async () => {
    const t = await offline('A.md');
    const [a] = t.notes as [Note];
    expect(await t.engine.hasUnsentText('v', a.id)).toBe(false);
    await t.engine.trash('v', a.id, 1);
    expect(await t.engine.undoTrash('v', a.id)).toBe(true);
    expect((await t.engine.readNote('v', a.id))?.note.body).toBe('A.md body');
    expect(await t.store.outbox()).toEqual([]);
    t.net.online = true;
    t.server.calls = [];
    await t.engine.sync();
    expect(writes(t.server)).toEqual([]);
    expect(t.server.notes.has(a.id)).toBe(true);
  });

  it('deleteFolder offline refuses a folder with a note in the overlay', async () => {
    const t = await offline('A.md', 'Old/B.md');
    const [a] = t.notes as [Note];
    await t.engine.move('v', a.id, 1, 'Proj/A.md');
    await expect(t.engine.deleteFolder('v', 'proj')).rejects.toMatchObject({
      status: 409,
      code: 'folder_not_empty',
    });
    await t.engine.createFolder('v', 'Empty/Inner');
    await expect(t.engine.deleteFolder('v', 'Empty')).rejects.toMatchObject({
      code: 'folder_not_empty',
    });
    expect(await t.engine.deleteFolder('v', 'Empty/Inner')).toBe('queued');
    // The pending mkdir and the rmdir cancel out.
    expect((await t.store.outbox()).map((i) => i.entry.kind)).toEqual(['save']);
    expect((await t.engine.readTree('v'))?.folders).not.toContain('Empty/Inner');
  });

  it('createFolder offline shows the folder and its ancestors', async () => {
    const t = await offline('A.md');
    expect(await t.engine.createFolder('v', ' a/b//c ')).toBe('queued');
    expect((await t.engine.readTree('v'))?.folders).toEqual(['a', 'a/b', 'a/b/c']);
    expect((await t.store.outbox()).map((i) => i.entry)).toEqual([
      { kind: 'mkdir', path: 'a/b/c' },
    ]);
    await expect(t.engine.createFolder('v', 'x.md')).rejects.toMatchObject({ status: 400 });
  });

  it('deleteFolder offline hides a folder the server has', async () => {
    const t = setup();
    t.server.folders.add('Old');
    await t.engine.sync();
    t.net.online = false;
    expect(await t.engine.deleteFolder('v', 'Old')).toBe('queued');
    expect((await t.engine.readTree('v'))?.folders).toEqual([]);
    t.net.online = true;
    await t.engine.sync();
    expect(t.server.folders.size).toBe(0);
  });

  it('pending count counts folder entries', async () => {
    const t = await offline('A.md');
    const [a] = t.notes as [Note];
    await t.engine.createFolder('v', 'P');
    await t.engine.move('v', a.id, 1, 'P/A.md');
    expect(t.engine.status).toMatchObject({ pending: 2 });
  });

  it('a poll does not undo a pending move', async () => {
    const t = await offline('A.md');
    const [a] = t.notes as [Note];
    await t.engine.move('v', a.id, 1, 'A2.md');
    await t.engine.createFolder('v', 'P');
    t.server.edit(a.id, 'theirs');
    t.net.online = true;
    await t.engine.pullVault('v');
    expect(await paths(t.engine)).toEqual(['A2.md']);
    expect((await t.engine.readTree('v'))?.folders).toEqual(['P']);
  });

  it('online with nothing queued, moves and trashes go straight to the server', async () => {
    const t = setup();
    const a = t.server.add('A.md', 'alpha');
    const b = t.server.add('B.md', 'beta');
    await t.engine.sync();
    t.server.calls = [];
    const r = await t.engine.move('v', a.id, 1, 'Proj/A.md');
    expect(r).toMatchObject({ kind: 'moved', meta: { path: 'Proj/A.md', version: 2 } });
    expect(t.server.calls.map((c) => c.args)).toEqual([['v', a.id, 1, 'alpha', 'Proj/A.md']]);
    expect(await paths(t.engine)).toEqual(['B.md', 'Proj/A.md']);
    expect(await t.engine.move('v', a.id, 1, 'X.md')).toMatchObject({
      kind: 'conflict',
      current: { version: 2 },
    });
    expect(await t.engine.trash('v', b.id, 1)).toEqual({ kind: 'deleted' });
    expect(t.server.notes.has(b.id)).toBe(false);
    expect(await paths(t.engine)).toEqual(['Proj/A.md']);
    expect(await t.engine.createFolder('v', 'F')).toBe('created');
    expect((await t.engine.readTree('v'))?.folders).toContain('F');
    expect(await t.engine.deleteFolder('v', 'F')).toBe('deleted');
    expect((await t.engine.readTree('v'))?.folders).not.toContain('F');
    expect(await t.store.outbox()).toEqual([]);
  });

  it('a note whose change failed is blocked: no move or trash folds into it', async () => {
    const t = setup();
    const a = t.server.add('A.md', 'alpha');
    await t.engine.sync();
    t.net.online = false;
    await t.engine.save('v', a.id, 1, 'mine');
    t.net.online = true;
    const realSave = t.server.saveNote.bind(t.server);
    t.server.saveNote = async () => {
      throw new ForbiddenError(403, 'forbidden');
    };
    await t.engine.sync();
    t.server.saveNote = realSave;
    expect(await t.engine.blocked('v', a.id)).toBe(true);
    const before = await t.store.outbox();
    await expect(t.engine.move('v', a.id, 1, 'A2.md')).rejects.toThrow(
      'Resolve this note’s unsent change first',
    );
    await expect(t.engine.trash('v', a.id, 1)).rejects.toThrow(
      'Resolve this note’s unsent change first',
    );
    expect(await t.store.outbox()).toEqual(before);
    // The store itself never folds a move or delete into the failed record either.
    await t.store.queueMove('v', a.id, { version: 1, path: 'A.md' }, 'A2.md');
    await t.store.queueDelete('v', a.id, { version: 1, path: 'A.md' });
    const after = await t.store.outbox();
    expect(after[0]).toEqual(before[0]);
    expect(after.slice(1).every((i) => !i.failed)).toBe(true);
    expect(await t.engine.blocked('v', 'other')).toBe(false);
  });
});

describe('replay write-backs never lose what was queued meanwhile', () => {
  /** Online first sync (notes held locally), then offline. */
  async function offline(...paths: string[]) {
    const t = setup();
    const notes = paths.map((p) => t.server.add(p, `${p} body`));
    await t.engine.sync();
    t.net.online = false;
    return { ...t, notes };
  }
  const back = async (t: { net: { online: boolean }; server: FakeServer; engine: SyncEngine }) => {
    t.net.online = true;
    t.server.calls = [];
    await t.engine.sync();
  };

  /**
   * Once armed, the engine's next call into the store completes and then `during` runs
   * before the engine sees the result: the worst moment for an autosave to commit (after a
   * read the engine might act on, before its write-back).
   */
  function afterNextStoreCall(store: LocalStore, during: () => Promise<void>) {
    let armed = false;
    const s = store as unknown as Record<string, unknown>;
    for (const [k, real] of Object.entries(s)) {
      if (typeof real !== 'function' || k === 'close') continue;
      s[k] = async (...args: unknown[]) => {
        const r = await (real as (...a: unknown[]) => Promise<unknown>)(...args);
        if (armed) {
          armed = false;
          await during();
        }
        return r;
      };
    }
    return () => {
      armed = true;
    };
  }

  /** The text is on the server, still queued, or kept as a draft. */
  async function kept(t: Awaited<ReturnType<typeof offline>>, text: string): Promise<boolean> {
    const queued = (await t.store.outbox()).some((i) => 'body' in i.entry && i.entry.body === text);
    const sent = [...t.server.notes.values()].some((n) => n.body === text);
    const draft = [...t.drafts.values()].some((d) => d.body === text);
    return queued || sent || draft;
  }

  it('a move dropped for a rename elsewhere keeps text typed as it is dropped', async () => {
    const t = await offline('A.md');
    const [a] = t.notes as [Note];
    await t.store.queueMove('v', a.id, { version: 1, path: 'A.md' }, 'Mine.md');
    t.server.rename(a.id, 'Theirs.md');
    const arm = afterNextStoreCall(t.store, () => t.store.queueSave('v', a.id, 1, 'typed'));
    const real = t.server.saveNote.bind(t.server);
    t.server.saveNote = async (...args) => {
      const r = await real(...args);
      if (args[3].path !== undefined) arm();
      return r;
    };
    await back(t);
    expect(t.server.notes.get(a.id)).toMatchObject({ path: 'Theirs.md' });
    expect(await kept(t, 'typed')).toBe(true);
  });

  it('a move rebased after a second conflict keeps text typed as it is rebased', async () => {
    const t = await offline('A.md');
    const [a] = t.notes as [Note];
    await t.store.queueMove('v', a.id, { version: 1, path: 'A.md' }, 'Mine.md');
    t.server.edit(a.id, 'theirs');
    const arm = afterNextStoreCall(t.store, () => t.store.queueSave('v', a.id, 1, 'typed'));
    const real = t.server.saveNote.bind(t.server);
    let n = 0;
    t.server.saveNote = async (...args) => {
      if (++n === 2) t.server.edit(a.id, 'theirs again'); // races our retry
      const r = await real(...args);
      if (n === 2) arm();
      return r;
    };
    await back(t);
    expect(await kept(t, 'typed')).toBe(true);
  });

  it('a text conflict keeps text typed as the conflict is written back', async () => {
    const t = await offline('A.md');
    const [a] = t.notes as [Note];
    await t.engine.save('v', a.id, 1, 'mine');
    t.server.edit(a.id, 'theirs');
    const arm = afterNextStoreCall(t.store, () => t.store.queueSave('v', a.id, 1, 'typed'));
    const real = t.server.saveNote.bind(t.server);
    let n = 0;
    t.server.saveNote = async (...args) => {
      const r = await real(...args);
      if (++n === 1) arm();
      return r;
    };
    await back(t);
    expect(await kept(t, 'typed')).toBe(true);
    expect(t.server.notes.get(a.id)).toMatchObject({ body: 'theirs' });
  });

  it('text for a note trashed elsewhere keeps text typed as it becomes a create', async () => {
    const t = await offline('A.md');
    const [a] = t.notes as [Note];
    await t.engine.save('v', a.id, 1, 'mine');
    t.server.trash(a.id);
    const arm = afterNextStoreCall(t.store, () => t.store.queueSave('v', a.id, 1, 'typed'));
    const real = t.server.saveNote.bind(t.server);
    t.server.saveNote = async (...args) => {
      try {
        return await real(...args);
      } finally {
        arm();
      }
    };
    await back(t);
    expect(await kept(t, 'typed')).toBe(true);
  });

  it('a delete that went keeps text typed as it is written back', async () => {
    const t = await offline('A.md');
    const [a] = t.notes as [Note];
    await t.store.queueDelete('v', a.id, { version: 1, path: 'A.md' });
    const arm = afterNextStoreCall(t.store, () => t.store.queueSave('v', a.id, 1, 'typed'));
    const real = t.server.deleteNote.bind(t.server);
    t.server.deleteNote = async (...args) => {
      const r = await real(...args);
      arm();
      return r;
    };
    await back(t);
    expect(await kept(t, 'typed')).toBe(true);
  });

  it('a second rename made while the first is being sent still lands', async () => {
    const t = await offline('A.md');
    const [a] = t.notes as [Note];
    await t.engine.move('v', a.id, 1, 'First.md');
    let release = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    let out = () => {};
    const sent = new Promise<void>((r) => {
      out = r;
    });
    const real = t.server.saveNote.bind(t.server);
    t.server.saveNote = async (...args) => {
      out();
      await gate;
      return real(...args);
    };
    t.net.online = true;
    const run = t.engine.sync();
    await sent;
    await t.engine.move('v', a.id, 1, 'Second.md');
    t.server.saveNote = real;
    release();
    await run;
    await t.engine.idle();
    expect(t.server.notes.get(a.id)).toMatchObject({ path: 'Second.md' });
    expect(await t.store.outbox()).toEqual([]);
  });

  it('text for a note trashed elsewhere and deleted here meanwhile is not recreated', async () => {
    const t = await offline('A.md');
    const [a] = t.notes as [Note];
    await t.engine.save('v', a.id, 1, 'mine');
    t.server.trash(a.id);
    const real = t.server.saveNote.bind(t.server);
    t.server.saveNote = async (...args) => {
      // Deleted here while the PUT was out.
      await t.store.queueDelete('v', a.id, { version: 1, path: 'A.md' });
      return real(...args);
    };
    await back(t);
    expect(t.server.ops()).not.toContain('create');
    expect([...t.server.notes.values()]).toEqual([]);
    expect(t.events.filter((e) => e.kind === 'recreated')).toEqual([]);
    expect(t.events).toContainEqual({ kind: 'gone', vaultId: 'v', noteId: a.id });
    expect(await t.store.outbox()).toEqual([]);
    expect(await t.store.getNote('v', a.id)).toBeUndefined();
  });
});

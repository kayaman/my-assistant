/**
 * M10 local copy of the user's vaults in IndexedDB: trees (with their ETag), note bodies and
 * the outbox of offline writes. Every record is keyed by the signed-in user's id, so one
 * user's notes never show up for another on a shared device. Sign-out deletes that user's
 * records (`wipeUser`); account deletion deletes the whole database (`wipeLocalData`).
 */
import type { Me, Note, Tree } from '@notes/core';
import { type DBSchema, deleteDB, type IDBPDatabase, openDB } from 'idb';

export const DB_NAME = 'notes-offline';
const DB_VERSION = 2;

/** One offline write. Saves are coalesced per note; creates carry a temporary id. */
export type OutboxEntry =
  | { kind: 'save'; noteId: string; baseVersion: number; body: string }
  | { kind: 'create'; tempId: string; path: string; body: string };

/** The server refused an entry for good (403, 400, 413…): it is kept, but never resent. */
export type Failure = { status: number; code: string; message: string };

export type OutboxItem = { seq: number; vaultId: string; entry: OutboxEntry; failed?: Failure };

type OutboxRecord = {
  seq?: number;
  userId: string;
  vaultId: string;
  entry: OutboxEntry;
  failed?: Failure;
};

interface OfflineDB extends DBSchema {
  /** /api/me per account (OIDC subject, or 'mock'), for starting the app offline. */
  me: { key: string; value: { account: string; me: Me } };
  trees: {
    key: [string, string];
    value: { userId: string; vaultId: string; tree: Tree; etag?: string };
  };
  notes: {
    key: [string, string, string];
    value: { userId: string; vaultId: string; id: string; note: Note };
    indexes: { byVault: [string, string] };
  };
  outbox: {
    key: number;
    value: OutboxRecord;
    indexes: { byUser: string };
  };
  /** When this device last wrote a note (created or saved it); see `recentWrites`. */
  writes: {
    key: [string, string, string];
    value: { userId: string; vaultId: string; id: string; at: number };
  };
}

type DB = IDBPDatabase<OfflineDB>;
const open = new Set<DB>();

async function connect(): Promise<DB> {
  const db = await openDB<OfflineDB>(DB_NAME, DB_VERSION, {
    upgrade(d, oldVersion) {
      if (oldVersion < 1) {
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
      }
      if (oldVersion < 2) d.createObjectStore('writes', { keyPath: ['userId', 'vaultId', 'id'] });
    },
    // Another tab (or the wipe) wants to delete or upgrade the database: let it.
    blocking() {
      db.close();
      open.delete(db);
    },
  });
  open.add(db);
  return db;
}

const toItem = (r: OutboxRecord): OutboxItem => ({
  seq: r.seq ?? 0,
  vaultId: r.vaultId,
  entry: r.entry,
  ...(r.failed ? { failed: r.failed } : {}),
});

export type LocalStore = ReturnType<typeof openLocalStore>;

export function openLocalStore(userId: string) {
  let dbp: Promise<DB> | undefined;
  const db = () => {
    dbp ??= connect();
    return dbp;
  };

  return {
    async getTree(vaultId: string): Promise<{ tree: Tree; etag?: string } | undefined> {
      const r = await (await db()).get('trees', [userId, vaultId]);
      if (!r) return undefined;
      return r.etag === undefined ? { tree: r.tree } : { tree: r.tree, etag: r.etag };
    },
    async putTree(vaultId: string, tree: Tree, etag?: string): Promise<void> {
      await (await db()).put('trees', { userId, vaultId, tree, ...(etag ? { etag } : {}) });
    },
    async getNote(vaultId: string, id: string): Promise<Note | undefined> {
      return (await (await db()).get('notes', [userId, vaultId, id]))?.note;
    },
    /**
     * Stores the notes that are newer than the copy held (or not held yet) and returns them.
     * The version check runs inside the write transaction, so a slower pull or refresh can
     * never roll back a version saved meanwhile.
     */
    async putNotes(vaultId: string, notes: Note[]): Promise<Note[]> {
      const tx = (await db()).transaction('notes', 'readwrite');
      const written: Note[] = [];
      const put = async (note: Note) => {
        const held = await tx.store.get([userId, vaultId, note.id]);
        if (held && held.note.version >= note.version) return;
        written.push(note);
        await tx.store.put({ userId, vaultId, id: note.id, note });
      };
      await Promise.all([...notes.map(put), tx.done]);
      return notes.filter((n) => written.includes(n));
    },
    async deleteNotes(vaultId: string, ids: string[]): Promise<void> {
      const tx = (await db()).transaction(['notes', 'writes'], 'readwrite');
      await Promise.all([
        ...ids.map((id) => tx.objectStore('notes').delete([userId, vaultId, id])),
        ...ids.map((id) => tx.objectStore('writes').delete([userId, vaultId, id])),
        tx.done,
      ]);
    },
    /**
     * This device (any tab) wrote these notes at `at`. The tree is eventually consistent, so
     * a pull shortly after can miss them; `recentWrites` keeps them from being dropped.
     */
    async markWritten(vaultId: string, ids: string[], at: number): Promise<void> {
      const tx = (await db()).transaction('writes', 'readwrite');
      await Promise.all([...ids.map((id) => tx.store.put({ userId, vaultId, id, at })), tx.done]);
    },
    /** Ids of the vault written here at or after `since`; older marks are cleared. */
    async recentWrites(vaultId: string, since: number): Promise<Set<string>> {
      const tx = (await db()).transaction('writes', 'readwrite');
      const range = IDBKeyRange.bound([userId, vaultId, ''], [userId, vaultId, '\uffff']);
      const recent = new Set<string>();
      for (const r of await tx.store.getAll(range)) {
        if (r.at >= since) recent.add(r.id);
        else await tx.store.delete([userId, vaultId, r.id]);
      }
      await tx.done;
      return recent;
    },
    /** id -> version of every note held for the vault. */
    async noteVersions(vaultId: string): Promise<Map<string, number>> {
      const all = await (await db()).getAllFromIndex('notes', 'byVault', [userId, vaultId]);
      return new Map(all.map((r) => [r.id, r.note.version]));
    },

    /** Pending writes, oldest first; all vaults unless `vaultId` is given. */
    async outbox(vaultId?: string): Promise<OutboxItem[]> {
      const all = await (await db()).getAllFromIndex('outbox', 'byUser', userId);
      return all.filter((r) => vaultId === undefined || r.vaultId === vaultId).map(toItem);
    },
    /**
     * Queue the note's text; folds into a pending save or create for the same note, never
     * into a failed one (new text gets an entry of its own). `aliases` are other ids of the
     * same note (the temp id of a create being acknowledged).
     */
    async queueSave(
      vaultId: string,
      noteId: string,
      baseVersion: number,
      body: string,
      aliases: string[] = [],
    ) {
      const d = await db();
      const tx = d.transaction('outbox', 'readwrite');
      const all = await tx.store.index('byUser').getAll(userId);
      const ids = [noteId, ...aliases];
      const same = all.find(
        (r) =>
          r.vaultId === vaultId &&
          !r.failed &&
          ((r.entry.kind === 'save' && ids.includes(r.entry.noteId)) ||
            (r.entry.kind === 'create' && ids.includes(r.entry.tempId))),
      );
      if (same) await tx.store.put({ ...same, entry: { ...same.entry, body } });
      else
        await tx.store.add({ userId, vaultId, entry: { kind: 'save', noteId, baseVersion, body } });
      await tx.done;
    },
    async queueCreate(vaultId: string, tempId: string, path: string, body: string) {
      await (await db()).add('outbox', {
        userId,
        vaultId,
        entry: { kind: 'create', tempId, path, body },
      });
    },
    async updateEntry(seq: number, entry: OutboxEntry): Promise<void> {
      const d = await db();
      const tx = d.transaction('outbox', 'readwrite');
      const r = await tx.store.get(seq);
      if (r && r.userId === userId) await tx.store.put({ ...r, entry });
      await tx.done;
    },
    /** The server refused the entry for good: keep it (its text), marked, unsent. */
    async markFailed(seq: number, failed: Failure): Promise<void> {
      const d = await db();
      const tx = d.transaction('outbox', 'readwrite');
      const r = await tx.store.get(seq);
      if (r && r.userId === userId) await tx.store.put({ ...r, failed });
      await tx.done;
    },
    async removeEntry(seq: number): Promise<void> {
      const d = await db();
      const tx = d.transaction('outbox', 'readwrite');
      const r = await tx.store.get(seq);
      if (r && r.userId === userId) await tx.store.delete(seq);
      await tx.done;
    },
    /**
     * A queued save reached the server as `sentBody`, now at `version`. Text queued since
     * stays, rebased on the new version; otherwise the entry goes.
     */
    async ackSave(seq: number, sentBody: string, version: number): Promise<void> {
      const d = await db();
      const tx = d.transaction('outbox', 'readwrite');
      const r = await tx.store.get(seq);
      if (r && r.userId === userId && r.entry.kind === 'save') {
        if (r.entry.body === sentBody) await tx.store.delete(seq);
        else await tx.store.put({ ...r, entry: { ...r.entry, baseVersion: version } });
      }
      await tx.done;
    },
    /**
     * A queued create reached the server as `sentBody` and became `note`: the temp note is
     * replaced by the real one, and text typed since stays queued as a save of the real id.
     */
    async ackCreate(seq: number, sentBody: string, note: Note): Promise<void> {
      const d = await db();
      const tx = d.transaction(['outbox', 'notes'], 'readwrite');
      const out = tx.objectStore('outbox');
      const r = await out.get(seq);
      if (r && r.userId === userId && r.entry.kind === 'create') {
        const { tempId, body } = r.entry;
        if (body === sentBody) await out.delete(seq);
        else {
          await out.put({
            ...r,
            entry: { kind: 'save', noteId: note.id, baseVersion: note.version, body },
          });
        }
        // Anything else still naming the temp id now names the real note.
        for (const o of await out.index('byUser').getAll(userId)) {
          if (o.entry.kind === 'save' && o.entry.noteId === tempId) {
            await out.put({ ...o, entry: { ...o.entry, noteId: note.id } });
          }
        }
        const notes = tx.objectStore('notes');
        await notes.delete([userId, r.vaultId, tempId]);
        await notes.put({ userId, vaultId: r.vaultId, id: note.id, note });
      }
      await tx.done;
    },
    close(): void {
      void dbp?.then((d) => {
        d.close();
        open.delete(d);
      });
      dbp = undefined;
    },
  };
}

export async function loadCachedMe(account: string): Promise<Me | undefined> {
  const d = await connect();
  try {
    return (await d.get('me', account))?.me;
  } finally {
    d.close();
    open.delete(d);
  }
}

export async function saveCachedMe(account: string, me: Me): Promise<void> {
  const d = await connect();
  try {
    await d.put('me', { account, me });
  } finally {
    d.close();
    open.delete(d);
  }
}

/**
 * Deletes one user's local copy, outbox and write marks, and the account's cached /api/me
 * (sign-out). Other accounts signed in on this device keep theirs. Without `userId` it is
 * read from the account's cached /api/me.
 */
export async function wipeUser(userId: string | undefined, account?: string): Promise<void> {
  if (typeof indexedDB === 'undefined') return; // nothing was ever stored
  const d = await connect();
  try {
    const tx = d.transaction(['me', 'trees', 'notes', 'outbox', 'writes'], 'readwrite');
    const me = tx.objectStore('me');
    const uid = userId ?? (account ? (await me.get(account))?.me.user.id : undefined);
    if (account) await me.delete(account);
    if (uid) {
      // Keys start with the user id; [uid, []] sorts after every [uid, '<string>'…].
      const mine = IDBKeyRange.bound([uid], [uid, []]);
      await tx.objectStore('trees').delete(mine);
      await tx.objectStore('notes').delete(mine);
      await tx.objectStore('writes').delete(mine);
      const outbox = tx.objectStore('outbox');
      for (const seq of await outbox.index('byUser').getAllKeys(uid)) await outbox.delete(seq);
    }
    await tx.done;
  } finally {
    d.close();
    open.delete(d);
  }
}

/** Deletes every user's local copy and outbox on this device (account deletion). */
export async function wipeLocalData(): Promise<void> {
  if (typeof indexedDB === 'undefined') return; // nothing was ever stored
  for (const d of open) d.close();
  open.clear();
  await deleteDB(DB_NAME);
}

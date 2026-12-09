/**
 * M10 local copy of the user's vaults in IndexedDB: trees (with their ETag), note bodies and
 * the outbox of offline writes. Every record is keyed by the signed-in user's id, so one
 * user's notes never show up for another on a shared device. M11b adds attachments kept
 * offline: the folders pinned on this device per vault, and the downloaded file blobs.
 * Sign-out deletes that user's
 * records (`wipeUser`); account deletion deletes the whole database (`wipeLocalData`).
 */
import { type Me, type Note, normalizePath, pathKey, type Tree } from '@notes/core';
import { type DBSchema, deleteDB, type IDBPDatabase, type IDBPTransaction, openDB } from 'idb';

export const DB_NAME = 'notes-offline';
const DB_VERSION = 4;

/**
 * One offline write. Saves are coalesced per note and carry the text (`body`), a pending
 * rename (`path`) and/or a pending delete; `basePath` is the path the server knows.
 * Creates carry a temporary id. On a save, `deleted` keeps `body` and `path` only for Undo;
 * on a create it exists only so Undo can restore before the delete is sent (the create is
 * never sent and is removed when sync starts).
 */
export type SaveEntry = {
  kind: 'save';
  noteId: string;
  baseVersion: number;
  basePath: string;
  body?: string;
  path?: string;
  deleted?: true;
};
export type CreateEntry = {
  kind: 'create';
  tempId: string;
  path: string;
  body: string;
  deleted?: true;
  /** When it was deleted (epoch ms): dropped only after the Undo window (UNDO_GRACE_MS). */
  deletedAt?: number;
};
export type FolderEntry = { kind: 'mkdir' | 'rmdir'; path: string };
export type OutboxEntry = SaveEntry | CreateEntry | FolderEntry;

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
  /** M11b: the folders whose attachments this device keeps ('' = the whole vault). */
  pinned: {
    key: [string, string];
    value: { userId: string; vaultId: string; folders: string[] };
  };
  /** M11b: attachment bytes kept offline (files are immutable per id). */
  blobs: {
    key: [string, string, string];
    value: { userId: string; vaultId: string; fileId: string; blob: Blob };
  };
}

/** Every store holding a user's data, keyed by the user id first (wiped on sign-out). */
const USER_STORES = ['trees', 'notes', 'writes', 'pinned', 'blobs'] as const;

type DB = IDBPDatabase<OfflineDB>;
const open = new Set<DB>();

async function connect(): Promise<DB> {
  const db = await openDB<OfflineDB>(DB_NAME, DB_VERSION, {
    upgrade(d, oldVersion, _newVersion, transaction) {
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
      if (oldVersion < 3 && oldVersion >= 1) {
        // Saves gain `basePath`, the path the server knows, taken from the held note.
        const tx = transaction;
        void (async () => {
          const notes = tx.objectStore('notes');
          const out = tx.objectStore('outbox');
          for (let c = await out.openCursor(); c; c = await c.continue()) {
            const r = c.value;
            if (r.entry.kind !== 'save' || (r.entry as Partial<SaveEntry>).basePath !== undefined)
              continue;
            const held = await notes.get([r.userId, r.vaultId, r.entry.noteId]);
            await c.update({
              ...r,
              entry: { ...r.entry, basePath: held?.note.path ?? 'Recovered note.md' },
            });
          }
        })().catch(() => tx.abort());
      }
      // M11b: two new stores; nothing existing changes.
      if (oldVersion < 4) {
        d.createObjectStore('pinned', { keyPath: ['userId', 'vaultId'] });
        d.createObjectStore('blobs', { keyPath: ['userId', 'vaultId', 'fileId'] });
      }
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
  type Tx = IDBPTransaction<OfflineDB, ['outbox'], 'readwrite'>;
  /** The pending save or create for a note (any of `ids`), never a failed one. */
  const findNote = async (store: Tx['store'], vaultId: string, ids: string[]) =>
    (await store.index('byUser').getAll(userId)).find(
      (r) =>
        r.vaultId === vaultId &&
        !r.failed &&
        ((r.entry.kind === 'save' && ids.includes(r.entry.noteId)) ||
          (r.entry.kind === 'create' && ids.includes(r.entry.tempId))),
    );
  /** Store the record's new entry, or drop the record when a save has nothing left to send. */
  const putOrDrop = async (store: Tx['store'], r: OutboxRecord, entry: OutboxEntry) => {
    if (entry.kind === 'save' && entry.body === undefined && !entry.path && !entry.deleted) {
      if (r.seq !== undefined) await store.delete(r.seq);
    } else await store.put({ ...r, entry });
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
      const tx = d.transaction(['outbox', 'notes'], 'readwrite');
      const out = tx.objectStore('outbox');
      const all = await out.index('byUser').getAll(userId);
      const ids = [noteId, ...aliases];
      const same = all.find(
        (r) =>
          r.vaultId === vaultId &&
          !r.failed &&
          ((r.entry.kind === 'save' && ids.includes(r.entry.noteId)) ||
            (r.entry.kind === 'create' && ids.includes(r.entry.tempId))),
      );
      if (same && (same.entry.kind === 'save' || same.entry.kind === 'create')) {
        await out.put({ ...same, entry: { ...same.entry, body } });
      } else {
        const held = await tx.objectStore('notes').get([userId, vaultId, noteId]);
        const basePath = held?.note.path ?? 'Recovered note.md';
        await out.add({
          userId,
          vaultId,
          entry: { kind: 'save', noteId, baseVersion, basePath, body },
        });
      }
      await tx.done;
    },
    /**
     * Queue a rename or move. On a create it changes the create's path; otherwise it sets
     * (or, back at `base.path`, clears) the path of the note's save, creating a bare save.
     */
    async queueMove(
      vaultId: string,
      noteId: string,
      base: { version: number; path: string },
      path: string,
      aliases: string[] = [],
    ): Promise<void> {
      const d = await db();
      const tx = d.transaction('outbox', 'readwrite');
      const r = await findNote(tx.store, vaultId, [noteId, ...aliases]);
      if (r?.entry.kind === 'create') await tx.store.put({ ...r, entry: { ...r.entry, path } });
      else if (r?.entry.kind === 'save') {
        const { path: _old, ...rest } = r.entry;
        await putOrDrop(tx.store, r, path === r.entry.basePath ? rest : { ...rest, path });
      } else if (path !== base.path) {
        await tx.store.add({
          userId,
          vaultId,
          entry: {
            kind: 'save',
            noteId,
            baseVersion: base.version,
            basePath: base.path,
            path,
          },
        });
      }
      await tx.done;
    },
    /** Queue a delete: marks the note's pending record, or adds a bare save. */
    async queueDelete(
      vaultId: string,
      noteId: string,
      base: { version: number; path: string },
      aliases: string[] = [],
      deletedAt?: number,
    ): Promise<void> {
      const d = await db();
      const tx = d.transaction('outbox', 'readwrite');
      const r = await findNote(tx.store, vaultId, [noteId, ...aliases]);
      if (r?.entry.kind === 'create') {
        const at = deletedAt === undefined ? {} : { deletedAt };
        await tx.store.put({ ...r, entry: { ...r.entry, deleted: true, ...at } });
      } else if (r?.entry.kind === 'save') {
        await tx.store.put({ ...r, entry: { ...r.entry, deleted: true } });
      } else {
        await tx.store.add({
          userId,
          vaultId,
          entry: {
            kind: 'save',
            noteId,
            baseVersion: base.version,
            basePath: base.path,
            deleted: true,
          },
        });
      }
      await tx.done;
    },
    /** Undo a queued delete; true when there was one. */
    async cancelDelete(vaultId: string, noteId: string, aliases: string[] = []): Promise<boolean> {
      const d = await db();
      const tx = d.transaction('outbox', 'readwrite');
      const r = await findNote(tx.store, vaultId, [noteId, ...aliases]);
      let found = false;
      if ((r?.entry.kind === 'create' || r?.entry.kind === 'save') && r.entry.deleted) {
        found = true;
        const { deleted: _d, ...rest } = r.entry;
        if (rest.kind === 'create') delete rest.deletedAt;
        await putOrDrop(tx.store, r, rest as SaveEntry | CreateEntry);
      }
      await tx.done;
      return found;
    },
    /** Queue a folder change; an opposite pending one for the same folder cancels both. */
    async queueFolder(vaultId: string, kind: 'mkdir' | 'rmdir', path: string): Promise<void> {
      const d = await db();
      const tx = d.transaction('outbox', 'readwrite');
      const key = pathKey(normalizePath(path));
      const all = await tx.store.index('byUser').getAll(userId);
      const same = all.filter(
        (r) =>
          r.vaultId === vaultId &&
          !r.failed &&
          (r.entry.kind === 'mkdir' || r.entry.kind === 'rmdir') &&
          pathKey(r.entry.path) === key,
      );
      const opposite = same.find((r) => r.entry.kind !== kind);
      if (opposite?.seq !== undefined) await tx.store.delete(opposite.seq);
      else if (!same.length) {
        await tx.store.add({ userId, vaultId, entry: { kind, path: normalizePath(path) } });
      }
      await tx.done;
    },
    async queueCreate(vaultId: string, tempId: string, path: string, body: string) {
      await (await db()).add('outbox', {
        userId,
        vaultId,
        entry: { kind: 'create', tempId, path, body },
      });
    },
    /**
     * Read and rewrite one record in a single transaction, so text queued by the editor
     * (which doesn't take the sync lock) can never commit between the read and the write
     * and be overwritten. `fn` gets the record's entry as stored now and returns its new
     * entry, null to remove the record, or undefined to leave it. A missing record (or one
     * of another user) is left alone without calling `fn`.
     */
    async modifyEntry(
      seq: number,
      fn: (entry: OutboxEntry) => OutboxEntry | null | undefined,
    ): Promise<void> {
      const d = await db();
      const tx = d.transaction('outbox', 'readwrite');
      const r = await tx.store.get(seq);
      if (r && r.userId === userId) {
        const next = fn(r.entry);
        if (next === null) await tx.store.delete(seq);
        else if (next !== undefined) await tx.store.put({ ...r, entry: next });
      }
      await tx.done;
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
     * stays, rebased on the new version, and so does a pending rename or delete (without the
     * sent text); otherwise the entry goes.
     */
    async ackSave(seq: number, sentBody: string, version: number): Promise<void> {
      const d = await db();
      const tx = d.transaction('outbox', 'readwrite');
      const r = await tx.store.get(seq);
      if (r && r.userId === userId && r.entry.kind === 'save') {
        const { body, ...rest } = r.entry;
        if (body !== sentBody)
          await tx.store.put({ ...r, entry: { ...r.entry, baseVersion: version } });
        else if (rest.path !== undefined || rest.deleted) {
          await tx.store.put({ ...r, entry: { ...rest, baseVersion: version } });
        } else await tx.store.delete(seq);
      }
      await tx.done;
    },
    /**
     * A queued create reached the server as `sentBody` at `sentPath` and became `note`: the
     * temp note is replaced by the real one. What was queued on the create meanwhile stays
     * queued as a save of the real id: a delete, a rename (a path other than the one sent;
     * the one sent may have been numbered into `note.path`), and text typed since.
     */
    async ackCreate(seq: number, sentBody: string, note: Note, sentPath?: string): Promise<void> {
      const d = await db();
      const tx = d.transaction(['outbox', 'notes'], 'readwrite');
      const out = tx.objectStore('outbox');
      const r = await out.get(seq);
      if (r && r.userId === userId && r.entry.kind === 'create') {
        const { tempId, body, path, deleted } = r.entry;
        const base = {
          kind: 'save',
          noteId: note.id,
          baseVersion: note.version,
          basePath: note.path,
        } as const;
        const moved = path !== (sentPath ?? path) && path !== note.path;
        if (deleted) await out.put({ ...r, entry: { ...base, deleted: true } });
        else if (moved || body !== sentBody) {
          await out.put({
            ...r,
            entry: {
              ...base,
              ...(body !== sentBody ? { body } : {}),
              ...(moved ? { path } : {}),
            },
          });
        } else await out.delete(seq);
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

    // ---------------------------------------------------------------- M11b attachments

    async getPinned(vaultId: string): Promise<string[]> {
      return (await (await db()).get('pinned', [userId, vaultId]))?.folders ?? [];
    },
    async setPinned(vaultId: string, folders: string[]): Promise<void> {
      await (await db()).put('pinned', { userId, vaultId, folders });
    },
    async getBlob(vaultId: string, fileId: string): Promise<Blob | undefined> {
      return (await (await db()).get('blobs', [userId, vaultId, fileId]))?.blob;
    },
    async putBlob(vaultId: string, fileId: string, blob: Blob): Promise<void> {
      await (await db()).put('blobs', { userId, vaultId, fileId, blob });
    },
    /** Ids of the files held for the vault (keys only: the blobs aren't read). */
    async blobIds(vaultId: string): Promise<Set<string>> {
      const range = IDBKeyRange.bound([userId, vaultId, ''], [userId, vaultId, '\uffff']);
      const keys = await (await db()).getAllKeys('blobs', range);
      return new Set(keys.map((k) => k[2]));
    },
    async deleteBlobs(vaultId: string, ids: string[]): Promise<void> {
      const tx = (await db()).transaction('blobs', 'readwrite');
      await Promise.all([...ids.map((id) => tx.store.delete([userId, vaultId, id])), tx.done]);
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
 * Deletes one user's local copy, outbox, write marks, pinned folders and kept attachments,
 * and the account's cached /api/me (sign-out). Other accounts signed in on this device keep theirs. Without `userId` it is
 * read from the account's cached /api/me.
 */
export async function wipeUser(userId: string | undefined, account?: string): Promise<void> {
  if (typeof indexedDB === 'undefined') return; // nothing was ever stored
  const d = await connect();
  try {
    const tx = d.transaction(['me', 'outbox', ...USER_STORES], 'readwrite');
    const me = tx.objectStore('me');
    const uid = userId ?? (account ? (await me.get(account))?.me.user.id : undefined);
    if (account) await me.delete(account);
    if (uid) {
      // Keys start with the user id; [uid, []] sorts after every [uid, '<string>'…].
      const mine = IDBKeyRange.bound([uid], [uid, []]);
      for (const name of USER_STORES) await tx.objectStore(name).delete(mine);
      const outbox = tx.objectStore('outbox');
      for (const seq of await outbox.index('byUser').getAllKeys(uid)) await outbox.delete(seq);
    }
    await tx.done;
  } finally {
    d.close();
    open.delete(d);
  }
}

/** Deletes every user's local copy, outbox and kept attachments on this device (account deletion). */
export async function wipeLocalData(): Promise<void> {
  if (typeof indexedDB === 'undefined') return; // nothing was ever stored
  for (const d of open) d.close();
  open.clear();
  await deleteDB(DB_NAME);
}

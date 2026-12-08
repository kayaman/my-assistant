import type { DynamoDBRecord, DynamoDBStreamEvent } from 'aws-lambda';
import { beforeEach, describe, expect, it } from 'vitest';
import { call, mkFile, mkNote, type World, world } from './harness';

const { handler } = await import('../src/handlers/trashExpiry');

let w: World;
beforeEach(() => {
  w = world();
});

const TTL = { type: 'Service', principalId: 'dynamodb.amazonaws.com' };

/** The stream record TTL produces when it removes `item` (OldImage, AttributeValue form). */
function removed(item: Record<string, unknown>, userIdentity: unknown = TTL): DynamoDBRecord {
  const av = (x: unknown): unknown =>
    typeof x === 'number'
      ? { N: String(x) }
      : Array.isArray(x)
        ? { L: x.map(av) }
        : { S: String(x) };
  const OldImage = Object.fromEntries(Object.entries(item).map(([k, x]) => [k, av(x)]));
  return {
    eventName: 'REMOVE',
    userIdentity,
    dynamodb: { Keys: { PK: OldImage.PK, SK: OldImage.SK }, OldImage },
  } as unknown as DynamoDBRecord;
}

const run = (...Records: DynamoDBRecord[]) => handler({ Records } as DynamoDBStreamEvent);

/** Trash a note, then let "TTL" remove its trash item; returns the removed item. */
async function expiredNote(path: string, body: string) {
  const n = await mkNote(path, body);
  await call('PUT /api/vaults/{vaultId}/notes/{noteId}', {
    params: { noteId: n.id },
    headers: { 'if-match': '"1"' },
    body: { body: `${body} v2` },
  });
  await call('DELETE /api/vaults/{vaultId}/notes/{noteId}', { params: { noteId: n.id } });
  const t = w.table.get('VAULT#v1', `TRASH#NOTE#${n.id}`) as Record<string, unknown>;
  w.table.items.delete(`VAULT#v1\u0000TRASH#NOTE#${n.id}`);
  return { id: n.id, item: t };
}

const sks = () => w.table.all().map((i) => String(i.SK));

describe('trashExpiry', () => {
  it('a TTL-removed trashed note: its history and every S3 version go', async () => {
    const keep = await mkNote('keep.md', 'k');
    const { id, item } = await expiredNote('a.md', 'x');
    // A leftover Link item (cleanup after trashing failed) is swept too.
    w.table.put({ PK: 'VAULT#v1', SK: `LINK#${id}#zz`, GSI1PK: 'VAULT#v1#LINK#zz' });
    await run(removed({ ...item, linkTargets: ['zz'] }));
    expect(sks().filter((s) => s.includes(id))).toEqual([]);
    expect(w.bucket.versions.filter((v) => v.Key.includes(id))).toEqual([]);
    expect(w.bucket.latest(`vaults/v1/notes/${keep.id}.md`)).toBe('k');
    expect(sks()).toContain(`NOTEVER#${keep.id}#00000001`);
    // Idempotent.
    await run(removed(item));
  });

  it('a TTL-removed trashed file: every S3 version goes', async () => {
    mkFile(w, 'f1', 'a.png');
    mkFile(w, 'f10', 'b.png');
    await call('DELETE /api/vaults/{vaultId}/files/{fileId}', { params: { fileId: 'f1' } });
    const t = w.table.get('VAULT#v1', 'TRASH#FILE#f1') as Record<string, unknown>;
    w.table.items.delete('VAULT#v1\u0000TRASH#FILE#f1');
    await run(removed(t));
    expect(w.bucket.versions.filter((v) => v.Key === 'vaults/v1/files/f1')).toEqual([]);
    expect(w.bucket.latest('vaults/v1/files/f10')).toBe('img');
  });

  it('ignores user deletes (restore / purge), other events and other items', async () => {
    const { id, item } = await expiredNote('a.md', 'x');
    const before = w.bucket.versions.length;
    await run(
      removed(item, { type: 'User', principalId: 'someone' }),
      removed(item, null),
      { ...removed(item), eventName: 'MODIFY' } as DynamoDBRecord,
      removed({ PK: 'VAULT#v1', SK: `NOTE#${id}`, id }),
      removed({ PK: 'USER#u1', SK: 'DELETED', id: 'u1' }),
    );
    expect(w.bucket.versions.length).toBe(before);
    expect(sks()).toContain(`NOTEVER#${id}#00000002`);
  });

  it('a note that is live again (restored) is left alone', async () => {
    const n = await mkNote('a.md', 'x');
    await call('DELETE /api/vaults/{vaultId}/notes/{noteId}', { params: { noteId: n.id } });
    const t = w.table.get('VAULT#v1', `TRASH#NOTE#${n.id}`) as Record<string, unknown>;
    await call('POST /api/vaults/{vaultId}/trash/notes/{noteId}/restore', {
      params: { noteId: n.id },
    });
    await run(removed(t));
    expect(w.bucket.latest(`vaults/v1/notes/${n.id}.md`)).toBe('x');
    expect(sks()).toContain(`NOTEVER#${n.id}#00000001`);
  });

  it('a failure is thrown so the stream retries the batch', async () => {
    const { item } = await expiredNote('a.md', 'x');
    w.table.failWhen = (cmd) => (cmd === 'Query' ? new Error('throttled') : undefined);
    await expect(run(removed(item))).rejects.toThrow();
  });
});

import { describe, expect, it } from 'vitest';
import { clearDraft, type DraftStorage, draftOnOpen, stashDraft, takeDraft } from '../src/drafts';

function memoryStorage(): DraftStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}

const draft = { body: 'unsaved text', baseVersion: 3, savedAt: '2026-12-07T10:00:00.000Z' };

describe('drafts', () => {
  it('stashes under a notes.draft. key and takes it back', () => {
    const s = memoryStorage();
    expect(stashDraft('v1', 'n1', draft, s)).toBe(true);
    expect([...s.data.keys()]).toHaveLength(1);
    expect([...s.data.keys()][0]).toMatch(/^notes\.draft\./);
    expect(takeDraft('v1', 'n1', s)).toEqual(draft);
  });

  it('keeps the draft in storage until it is cleared, so a crash mid-decision loses nothing', () => {
    const s = memoryStorage();
    stashDraft('v1', 'n1', draft, s);
    takeDraft('v1', 'n1', s);
    expect(takeDraft('v1', 'n1', s)).toEqual(draft);
    clearDraft('v1', 'n1', s);
    expect(takeDraft('v1', 'n1', s)).toBeUndefined();
    expect(s.data.size).toBe(0);
  });

  it('keys drafts per vault and note, without collisions from separators in ids', () => {
    const s = memoryStorage();
    stashDraft('a.b', 'c', { ...draft, body: 'one' }, s);
    stashDraft('a', 'b.c', { ...draft, body: 'two' }, s);
    stashDraft('v2', 'n1', { ...draft, body: 'three' }, s);
    expect(takeDraft('a.b', 'c', s)?.body).toBe('one');
    expect(takeDraft('a', 'b.c', s)?.body).toBe('two');
    expect(takeDraft('v2', 'n1', s)?.body).toBe('three');
    expect(takeDraft('v1', 'n1', s)).toBeUndefined();
  });

  it('ignores malformed entries', () => {
    const s = memoryStorage();
    stashDraft('v1', 'n1', draft, s);
    const key = [...s.data.keys()][0]!;
    s.data.set(key, '{not json');
    expect(takeDraft('v1', 'n1', s)).toBeUndefined();
    s.data.set(key, JSON.stringify({ body: 1, baseVersion: 'x' }));
    expect(takeDraft('v1', 'n1', s)).toBeUndefined();
  });

  it('reports a failed write (quota, private mode) instead of throwing', () => {
    const s: DraftStorage = {
      getItem: () => null,
      setItem: () => {
        throw new DOMException('full', 'QuotaExceededError');
      },
      removeItem: () => {},
    };
    expect(stashDraft('v1', 'n1', draft, s)).toBe(false);
  });
});

describe('draftOnOpen', () => {
  it('has nothing to do without a draft', () => {
    expect(draftOnOpen(undefined, { body: 'x', version: 3 })).toEqual({ kind: 'none' });
  });
  it('drops a draft the server already holds', () => {
    expect(draftOnOpen(draft, { body: 'unsaved text', version: 9 })).toEqual({ kind: 'drop' });
  });
  it('offers a draft that differs from the server body, whatever the versions', () => {
    expect(draftOnOpen(draft, { body: 'server text', version: 3 })).toEqual({
      kind: 'offer',
      draft,
    });
    expect(draftOnOpen(draft, { body: 'server text', version: 8 })).toEqual({
      kind: 'offer',
      draft,
    });
  });
});

import type { NoteMeta, SearchHit } from '@notes/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApi } from '../src/api';
import { mockFetch } from '../src/mock/server';
import { createDebouncedSearch, mergeResults, type SearchState } from '../src/search/fullText';
import { highlightSegments } from '../src/search/highlight';

describe('highlightSegments', () => {
  it('slices text into plain and highlighted spans', () => {
    expect(
      highlightSegments('the quick fox', [
        [4, 9],
        [10, 13],
      ]),
    ).toEqual([
      { text: 'the ', hit: false },
      { text: 'quick', hit: true },
      { text: ' ', hit: false },
      { text: 'fox', hit: true },
    ]);
  });

  it('no highlights: one plain span; empty text: nothing', () => {
    expect(highlightSegments('abc', [])).toEqual([{ text: 'abc', hit: false }]);
    expect(highlightSegments('', [[0, 1]])).toEqual([]);
  });

  it('sorts, merges overlaps, clamps out-of-range and drops empty or inverted ranges', () => {
    expect(
      highlightSegments('abcdefghij', [
        [6, 20],
        [0, 2],
        [1, 3],
        [4, 4],
        [5, 1],
        [-5, 0],
      ]),
    ).toEqual([
      { text: 'abc', hit: true },
      { text: 'def', hit: false },
      { text: 'ghij', hit: true },
    ]);
  });

  it('keeps markup-looking text as text (rendered as React text, never HTML)', () => {
    const segs = highlightSegments('<img src=x onerror=alert(1)> hit', [[29, 32]]);
    expect(segs.map((s) => s.text).join('')).toBe('<img src=x onerror=alert(1)> hit');
    expect(segs.at(-1)).toEqual({ text: 'hit', hit: true });
  });
});

const meta = (id: string, title: string, path = `${title}.md`): NoteMeta => ({
  id,
  path,
  title,
  tags: [],
  version: 1,
  updatedAt: '2026-12-07T00:00:00Z',
  updatedBy: 'u1',
});
const hit = (note: NoteMeta, snippet = 'x'): SearchHit => ({
  note,
  snippet,
  highlights: [],
  score: 1,
});

describe('mergeResults', () => {
  const notes = [meta('a', 'Apple pie'), meta('b', 'Banana'), meta('c', 'Cherry')];

  it('title matches first; server hits below without the notes already listed', () => {
    const r = mergeResults('title', 'apple', notes, [hit(notes[0]!), hit(notes[2]!)]);
    expect(r.titles.map((n) => n.id)).toEqual(['a']);
    expect(r.hits.map((h) => h.note.id)).toEqual(['c']);
  });

  it('prefers the tree’s (fresher) metadata for a server hit', () => {
    const stale = { ...notes[2]!, title: 'Old name', path: 'Old name.md' };
    const r = mergeResults('title', 'zzz', notes, [hit(stale)]);
    expect(r.hits[0]!.note.title).toBe('Cherry');
  });

  it('caps title matches when a query is typed, lists every note when it is empty', () => {
    const many = Array.from({ length: 30 }, (_, i) => meta(`n${i}`, `Note ${i}`));
    expect(mergeResults('title', 'note', many, []).titles).toHaveLength(10);
    expect(mergeResults('title', '', many, []).titles).toHaveLength(30);
  });

  it('full-text mode shows only server hits', () => {
    const r = mergeResults('fulltext', 'apple', notes, [hit(notes[0]!)]);
    expect(r.titles).toEqual([]);
    expect(r.hits.map((h) => h.note.id)).toEqual(['a']);
  });
});

describe('createDebouncedSearch', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function setup(run = vi.fn(async (q: string) => [q])) {
    const states: SearchState<string[]>[] = [];
    const s = createDebouncedSearch({ delay: 250, run, onState: (st) => states.push(st) });
    return { s, run, states, last: () => states.at(-1) };
  }

  it('waits 250 ms after the last keystroke and runs once', async () => {
    const { s, run, last } = setup();
    s.set('a');
    s.set('ap');
    await vi.advanceTimersByTimeAsync(200);
    s.set('app');
    await vi.advanceTimersByTimeAsync(249);
    expect(run).not.toHaveBeenCalled();
    expect(last()).toEqual({ status: 'loading', q: 'app' });
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]![0]).toBe('app');
    expect(last()).toEqual({ status: 'done', q: 'app', result: ['app'] });
  });

  it('an empty or blank query is idle and never hits the server', async () => {
    const { s, run, last } = setup();
    s.set('   ');
    await vi.advanceTimersByTimeAsync(500);
    expect(run).not.toHaveBeenCalled();
    expect(last()).toEqual({ status: 'idle' });
  });

  it('drops a stale response and aborts the request it supersedes', async () => {
    const resolvers: ((v: string[]) => void)[] = [];
    const signals: AbortSignal[] = [];
    const run = vi.fn(
      (_q: string, signal: AbortSignal) =>
        new Promise<string[]>((resolve) => {
          signals.push(signal);
          resolvers.push(resolve);
        }),
    );
    const { s, states, last } = setup(run);
    s.set('one');
    await vi.advanceTimersByTimeAsync(250);
    s.set('two');
    await vi.advanceTimersByTimeAsync(250);
    expect(signals[0]!.aborted).toBe(true);
    resolvers[1]!(['second']);
    resolvers[0]!(['first']); // arrives late
    await vi.advanceTimersByTimeAsync(0);
    expect(last()).toEqual({ status: 'done', q: 'two', result: ['second'] });
    expect(states.some((st) => st.status === 'done' && st.q === 'one')).toBe(false);
  });

  it('reports errors (but not aborts) for the current query', async () => {
    const run = vi.fn(async () => {
      throw new Error('boom');
    });
    const { s, last } = setup(run);
    s.set('x');
    await vi.advanceTimersByTimeAsync(250);
    expect(last()).toMatchObject({ status: 'error', q: 'x' });
  });

  it('dispose cancels the pending timer', async () => {
    const { s, run } = setup();
    s.set('x');
    s.dispose();
    await vi.advanceTimersByTimeAsync(500);
    expect(run).not.toHaveBeenCalled();
  });
});

describe('api.search', () => {
  it('GETs /search with q and limit, encoded, and returns SearchRes', async () => {
    const calls: { path: string; init?: RequestInit }[] = [];
    const api = createApi(async (path, init) => {
      calls.push({ path, init });
      return new Response(JSON.stringify({ hits: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    const ctl = new AbortController();
    expect(await api.search('v 1', 'a&b c', { limit: 5, signal: ctl.signal })).toEqual({
      hits: [],
    });
    expect(calls[0]!.path).toBe('/api/vaults/v%201/search?q=a%26b%20c&limit=5');
    expect(calls[0]!.init?.signal).toBe(ctl.signal);
    expect(calls[0]!.init?.method ?? 'GET').toBe('GET');
  });

  it('omits limit when not given and surfaces 400 invalid_query as an ApiError', async () => {
    const calls: string[] = [];
    const api = createApi(async (path) => {
      calls.push(path);
      return new Response(JSON.stringify({ error: 'invalid_query' }), { status: 400 });
    });
    await expect(api.search('v1', 'x')).rejects.toMatchObject({
      status: 400,
      code: 'invalid_query',
    });
    expect(calls[0]).toBe('/api/vaults/v1/search?q=x');
  });
});

describe('mock search route', () => {
  const api = createApi(mockFetch);

  it('finds a body term with a highlighted plain-text snippet', async () => {
    const res = await api.search('personal', 'drawer');
    const ids = res.hits.map((h) => h.note.path);
    expect(ids).toContain('Journal/2026-12-07.md');
    const h = res.hits.find((x) => x.note.path === 'Journal/2026-12-07.md')!;
    expect(h.highlights.length).toBeGreaterThan(0);
    for (const [a, b] of h.highlights) expect(h.snippet.slice(a, b).toLowerCase()).toBe('drawer');
  });

  it('ranks a title match above a body-only match, and requires every term', async () => {
    const res = await api.search('personal', 'notes app');
    expect(res.hits[0]!.note.title).toBe('Notes app');
    for (const h of res.hits) {
      expect(`${h.note.path} ${h.snippet}`.toLowerCase()).toContain('notes');
    }
  });

  it('400 invalid_query for a blank q; 403 for an unknown vault', async () => {
    await expect(api.search('personal', '  ')).rejects.toMatchObject({ code: 'invalid_query' });
    await expect(api.search('nope', 'x')).rejects.toMatchObject({ status: 403 });
  });

  it('honours limit', async () => {
    const res = await api.search('personal', 'the', { limit: 1 });
    expect(res.hits).toHaveLength(1);
  });
});

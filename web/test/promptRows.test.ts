import type { NoteMeta, NotesBatchRes } from '@notes/core';
import { describe, expect, it, vi } from 'vitest';
import { loadPromptRows } from '../src/workspace/promptRows';

const meta = (path: string, id = path): NoteMeta => ({
  id,
  path,
  title: path.split('/').pop()?.replace(/\.md$/, '') ?? '',
  tags: [],
  version: 1,
  updatedAt: '2026-12-10T10:00:00Z',
  updatedBy: 'u1',
});

describe('loadPromptRows', () => {
  it('reads prompts from this device and ignores other notes', async () => {
    const fetch = vi.fn();
    const rows = await loadPromptRows(
      [meta('Prompts/A.md', 'a'), meta('Journal/x.md', 'x'), meta('prompts/Jobs/B.md', 'b')],
      { local: async (id) => (id === 'a' ? 'Do {{thing}}' : 'Write {{to}}'), fetch },
    );
    expect(rows.map((r) => [r.id, r.args, r.folder])).toEqual([
      ['a', ['thing'], ''],
      ['b', ['to'], 'Jobs'],
    ]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('fetches only what is missing, 100 at a time, and re-queues deferred ids', async () => {
    const metas = Array.from({ length: 150 }, (_, i) => meta(`Prompts/P${i}.md`, `p${i}`));
    const calls: string[][] = [];
    const fetch = vi.fn(async (ids: string[]): Promise<NotesBatchRes> => {
      calls.push(ids);
      // The first call answers half and defers the rest.
      const answer = calls.length === 1 ? ids.slice(0, 50) : ids;
      return {
        notes: answer.map((id) => ({ ...meta(`Prompts/${id}.md`, id), body: `Body of ${id}` })),
        missing: [],
        deferred: calls.length === 1 ? ids.slice(50) : [],
      };
    });
    const rows = await loadPromptRows(metas, {
      local: async (id) => (id === 'p0' ? 'Local' : undefined),
      fetch,
    });
    expect(calls[0]).toHaveLength(100);
    expect(calls[0]).not.toContain('p0');
    // The deferred half is asked again; an answered id never is.
    const answered = new Set(calls[0]?.slice(0, 50));
    expect(calls[1]?.slice(0, 50)).toEqual(calls[0]?.slice(50));
    expect(
      calls
        .slice(1)
        .flat()
        .some((id) => answered.has(id)),
    ).toBe(false);
    expect(rows).toHaveLength(150);
    expect(rows.every((r) => r.loaded)).toBe(true);
    expect(rows[0]?.description).toBe('Local');
  });

  it('stops when the server makes no progress, and offline leaves title-only rows', async () => {
    const stuck = vi.fn(
      async (ids: string[]): Promise<NotesBatchRes> => ({ notes: [], missing: [], deferred: ids }),
    );
    const a = await loadPromptRows([meta('Prompts/A.md', 'a')], {
      local: async () => undefined,
      fetch: stuck,
    });
    expect(stuck).toHaveBeenCalledTimes(1);
    expect(a[0]).toMatchObject({ title: 'A', loaded: false });

    const b = await loadPromptRows([meta('Prompts/B.md', 'b')], { local: async () => undefined });
    expect(b[0]).toMatchObject({ title: 'B', loaded: false });
  });
});

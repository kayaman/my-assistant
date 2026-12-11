import type { NoteMeta, NotesBatchRes } from '@notes/core';
import { describe, expect, it, vi } from 'vitest';
import { loadSkillRows } from '../src/workspace/skillRows';

const meta = (path: string, id = path): NoteMeta => ({
  id,
  path,
  title: '',
  tags: [],
  version: 1,
  updatedAt: '2026-12-10T10:00:00Z',
  updatedBy: 'u1',
});

const SKILL = '---\nname: pdf-forms\ndescription: Fills PDF forms.\n---\nSteps.';

describe('loadSkillRows', () => {
  it('one row per Skills/<dir>/SKILL.md with its file count; bodies local first', async () => {
    const fetch = vi.fn(
      async (ids: string[]): Promise<NotesBatchRes> => ({
        notes: ids.map((id) => ({ ...meta(`Skills/${id}/SKILL.md`, id), body: 'No frontmatter.' })),
        missing: [],
        deferred: [],
      }),
    );
    const rows = await loadSkillRows(
      {
        notes: [
          meta('Skills/pdf/SKILL.md', 'pdf'),
          meta('Skills/pdf/ref.md', 'ref'),
          meta('Skills/pdf/deep/SKILL.md', 'deep'),
          meta('Skills/new/SKILL.md', 'new'),
          meta('Prompts/A.md', 'a'),
        ],
        files: [
          { id: 'f', name: 'logo.png', folder: 'Skills/pdf', size: 1, contentType: 'image/png' },
        ],
      },
      { local: async (id) => (id === 'pdf' ? SKILL : undefined), fetch },
    );
    expect(rows.map((r) => [r.id, r.name, r.files, r.problems.length])).toEqual([
      ['new', 'new', 0, 2],
      ['pdf', 'pdf-forms', 3, 0],
    ]);
    expect(fetch).toHaveBeenCalledWith(['new']);
  });

  it('offline: a skill not on this device is a name-only row', async () => {
    const rows = await loadSkillRows(
      { notes: [meta('Skills/pdf/SKILL.md', 'pdf')] },
      { local: async () => undefined },
    );
    expect(rows).toEqual([expect.objectContaining({ name: 'pdf', loaded: false })]);
  });
});

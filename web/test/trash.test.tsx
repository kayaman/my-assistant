import type { TrashRes } from '@notes/core';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { daysLeft, TrashList } from '../src/workspace/TrashView';

const DAY = 86_400_000;
const now = Date.UTC(2026, 11, 8, 12);
const iso = (t: number) => new Date(t).toISOString();

const trash: TrashRes = {
  notes: [
    {
      id: 'n1',
      path: 'Projects/Old plan.md',
      title: 'Old plan',
      tags: [],
      version: 3,
      updatedAt: iso(now - 5 * DAY),
      updatedBy: 'u-ana',
      deletedAt: iso(now - 3 * DAY),
      deletedBy: 'u-ana',
      expiresAt: iso(now + 27 * DAY),
    },
  ],
  files: [
    {
      id: 'f1',
      name: 'diagram.png',
      folder: '',
      size: 2048,
      contentType: 'image/png',
      status: 'ready',
      createdAt: iso(now - 9 * DAY),
      createdBy: 'u-dev',
      deletedAt: iso(now - 29.5 * DAY),
      deletedBy: 'u-dev',
      expiresAt: iso(now + 0.5 * DAY),
    },
  ],
};
const noop = () => {};
const nameOf = (id: string) => (id === 'u-dev' ? 'you' : id === 'u-ana' ? 'Ana Lima' : id);

function render(canEdit: boolean, data: TrashRes | undefined = trash) {
  return renderToStaticMarkup(
    <TrashList
      trash={data}
      error={null}
      canEdit={canEdit}
      now={now}
      nameOf={nameOf}
      onRestore={noop}
      onPurge={noop}
      onEmpty={noop}
    />,
  );
}

describe('trash', () => {
  it('counts whole days left, rounding up, never below 0', () => {
    expect(daysLeft(iso(now + 27 * DAY), now)).toBe(27);
    expect(daysLeft(iso(now + 0.5 * DAY), now)).toBe(1);
    expect(daysLeft(iso(now - DAY), now)).toBe(0);
  });

  it('lists notes and files with who deleted them, when, and the days left', () => {
    const html = render(true);
    expect(html).toContain('Old plan');
    expect(html).toContain('Projects');
    expect(html).toContain('diagram.png');
    expect(html).toContain('Deleted by Ana Lima');
    expect(html).toContain('Deleted by you');
    expect(html).toContain('27 days left');
    expect(html).toContain('1 day left');
  });

  it('gives editors Restore, Delete forever and Empty trash', () => {
    const html = render(true);
    expect(html.match(/>Restore</g)).toHaveLength(2);
    expect(html.match(/>Delete forever</g)).toHaveLength(2);
    expect(html).toContain('Empty trash');
  });

  it('is read-only for viewers', () => {
    const html = render(false);
    expect(html).toContain('Old plan');
    expect(html).not.toContain('Restore');
    expect(html).not.toContain('Delete forever');
    expect(html).not.toContain('Empty trash');
  });

  it('says when the trash is empty', () => {
    expect(render(true, { notes: [], files: [] })).toContain('The trash is empty');
  });
});

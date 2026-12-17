import type { NoteMeta } from '@notes/core';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { HomeView, type HomeViewProps, homeConnection } from '../src/workspace/HomeView';

const noop = () => {};
const note = (id: string, path: string): NoteMeta =>
  ({ id, path, title: path.split('/').at(-1), updatedAt: '2026-12-01T00:00:00Z' }) as NoteMeta;

const props = (over: Partial<HomeViewProps> = {}): HomeViewProps => ({
  vaultName: 'Personal',
  notes: [note('a', 'Start here'), note('p', 'Prompts/Cover letter')],
  pinned: [],
  recent: [],
  canEdit: true,
  offline: false,
  onOpen: noop,
  onNewNote: noop,
  onNewPrompt: noop,
  onNewSkill: noop,
  onSearch: noop,
  onView: noop,
  ...over,
});
const render = (over: Partial<HomeViewProps> = {}) =>
  renderToStaticMarkup(<HomeView {...props(over)} now={new Date(2026, 11, 17, 14)} />);

describe('homeConnection', () => {
  it('counts pending and approved connections, with the newest request', () => {
    expect(
      homeConnection([
        { status: 'pending', createdAt: '2026-12-17T10:00:00Z' },
        { status: 'pending', createdAt: '2026-12-17T12:00:00Z' },
        { status: 'approved', createdAt: '2026-12-01T00:00:00Z' },
        { status: 'revoked', createdAt: '2026-11-01T00:00:00Z' },
      ]),
    ).toEqual({ pending: 2, pendingSince: '2026-12-17T12:00:00Z', approved: 1 });
    expect(homeConnection([])).toEqual({ pending: 0, pendingSince: undefined, approved: 0 });
  });
});

describe('Home', () => {
  it('puts New prompt first among the quick actions', () => {
    const html = render();
    const labels = [...html.matchAll(/class="home-action-label">([^<]+)</g)].map((m) => m[1]);
    expect(labels).toEqual(['New prompt', 'New note', 'New skill', 'Find anything', 'Tasks']);
    expect(html).toContain('aria-keyshortcuts="Control+K Meta+K"');
  });

  it('asks for approval while an AI client waits, and offers no connect card then', () => {
    const html = render({
      onConnect: noop,
      connection: { pending: 1, pendingSince: '2026-12-17T12:00:00Z', approved: 1 },
      ago: () => '5 minutes ago',
    });
    expect(html).toContain('An AI client is waiting for your approval');
    expect(html).toContain('Requested 5 minutes ago.');
    expect(html).toMatch(/class="btn btn-primary"[^>]*>Review</);
    expect(html).not.toContain('How to connect');
  });

  it('counts several waiting clients, and disables Review offline', () => {
    const html = render({
      onConnect: noop,
      offline: true,
      connection: { pending: 2, approved: 0 },
    });
    expect(html).toContain('2 AI clients are waiting for your approval');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Review</);
  });

  it('suggests connecting until a client is approved, or while that is unknown', () => {
    expect(render({ onConnect: noop })).toContain('How to connect');
    expect(render({ onConnect: noop, connection: { pending: 0, approved: 0 } })).toContain(
      'How to connect',
    );
    const connected = render({ onConnect: noop, connection: { pending: 0, approved: 1 } });
    expect(connected).not.toContain('How to connect');
    expect(connected).not.toContain('waiting for your approval');
  });

  it('says nothing about connecting when this build has no MCP server', () => {
    const html = render({ connection: { pending: 3, approved: 0 } });
    expect(html).not.toContain('waiting for your approval');
    expect(html).not.toContain('How to connect');
  });
});

import type { McpConnection } from '@notes/core';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../src/api';
import { OFFLINE_HINT } from '../src/offline/ui';
import { DEFAULT_THEME } from '../src/theme';
import {
  ClaudeConnectionsView,
  ConnectClaudeView,
  type CopyKey,
  claudeCodeCommand,
  connectionErrorText,
  mcpConfig,
  relativeTime,
} from '../src/workspace/ConnectClaude';
import { SettingsDialog } from '../src/workspace/SettingsDialog';

const config = {
  url: 'https://dev.assistant-mcp.com/mcp',
  clientId: '7abc123clientid',
};
const COMMAND =
  'claude mcp add --transport http --client-id 7abc123clientid --callback-port 33418 assistant https://dev.assistant-mcp.com/mcp';

type Props = {
  onClick?: () => void;
  'aria-label'?: string;
  disabled?: boolean;
  title?: string;
  children?: ReactNode;
};
/** Every host <button> in an element tree (the view has no hooks, so it can be called). */
function buttons(node: ReactNode): ReactElement<Props>[] {
  if (Array.isArray(node)) return node.flatMap(buttons);
  if (!isValidElement<Props>(node)) return [];
  const own = node.type === 'button' ? [node] : [];
  return [...own, ...buttons(node.props.children)];
}
const view = (props: Partial<Parameters<typeof ConnectClaudeView>[0]> = {}) =>
  ConnectClaudeView({ config, onCopy: vi.fn(), ...props });

describe('mcpConfig', () => {
  it('needs both the URL and the client ID', () => {
    expect(mcpConfig({ VITE_MCP_URL: config.url, VITE_MCP_CLIENT_ID: config.clientId })).toEqual(
      config,
    );
    expect(mcpConfig({ VITE_MCP_URL: config.url })).toBeUndefined();
    expect(mcpConfig({ VITE_MCP_CLIENT_ID: config.clientId })).toBeUndefined();
    expect(mcpConfig({ VITE_MCP_URL: ' ', VITE_MCP_CLIENT_ID: config.clientId })).toBeUndefined();
    expect(mcpConfig({})).toBeUndefined();
  });
});

describe('Connect Claude', () => {
  it('builds the Claude Code command (public client: no secret, fixed callback port)', () => {
    expect(claudeCodeCommand(config)).toBe(COMMAND);
  });

  it('shows the server URL, client ID, the claude.ai steps and the Claude Code command', () => {
    const html = renderToStaticMarkup(view());
    expect(html).toContain('Connect Claude');
    expect(html).toContain(`value="${config.url}"`);
    expect(html).toContain(`value="${config.clientId}"`);
    expect(html).toContain(COMMAND);
    for (const step of [
      'Settings',
      'Connectors',
      'Add custom connector',
      'Advanced settings',
      'client secret empty',
      '/mcp',
    ]) {
      expect(html).toContain(step);
    }
  });

  it('copies the URL, the client ID and the command', () => {
    const onCopy = vi.fn();
    const bs = buttons(view({ onCopy }));
    expect(bs.map((b) => b.props['aria-label'])).toEqual([
      'Copy server URL',
      'Copy client ID',
      'Copy Claude Code command',
    ]);
    for (const b of bs) b.props.onClick?.();
    expect(onCopy.mock.calls).toEqual([
      ['url', config.url],
      ['clientId', config.clientId],
      ['command', COMMAND],
    ]);
  });

  it('says the first use must be approved below', () => {
    const html = renderToStaticMarkup(view());
    expect(html).toContain('approve the connection');
  });

  it('marks the copied value, and explains a failed copy', () => {
    const labels = (status: { key: CopyKey; ok: boolean }) =>
      buttons(view({ status })).map((b) => b.props.children);
    expect(labels({ key: 'clientId', ok: true })).toEqual(['Copy', 'Copied', 'Copy']);
    const html = renderToStaticMarkup(view({ status: { key: 'url', ok: false } }));
    expect(html).toContain('role="alert"');
    expect(html).toContain('Couldn’t copy');
  });
});

const NOW = new Date('2026-12-08T12:00:00.000Z');
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
const MIN = 60_000;

describe('relativeTime', () => {
  it('says how long ago, in the largest whole unit', () => {
    expect(relativeTime(ago(10_000), NOW)).toBe('just now');
    expect(relativeTime(ago(MIN), NOW)).toBe('1 minute ago');
    expect(relativeTime(ago(5 * MIN), NOW)).toBe('5 minutes ago');
    expect(relativeTime(ago(60 * MIN), NOW)).toBe('1 hour ago');
    expect(relativeTime(ago(23 * 60 * MIN), NOW)).toBe('23 hours ago');
    expect(relativeTime(ago(24 * 60 * MIN), NOW)).toBe('1 day ago');
    expect(relativeTime(ago(30 * 24 * 60 * MIN), NOW)).toBe('30 days ago');
    // A clock a little ahead of the server's.
    expect(relativeTime(new Date(NOW.getTime() + 5000).toISOString(), NOW)).toBe('just now');
  });
});

describe('connectionErrorText', () => {
  it('explains each refusal', () => {
    expect(connectionErrorText(new ApiError(409, 'connection_expired'))).toMatch(/expired/);
    expect(connectionErrorText(new ApiError(409, 'connection_state'))).toMatch(/changed/);
    expect(connectionErrorText(new ApiError(404, 'connection_not_found'))).toMatch(
      /no longer exists/,
    );
    expect(connectionErrorText(new Error('x'))).toMatch(/Couldn’t update/);
  });
});

describe('Claude connections list', () => {
  const pending: McpConnection = { id: 'p1', status: 'pending', createdAt: ago(5 * MIN) };
  const approved: McpConnection = {
    id: 'a1',
    status: 'approved',
    createdAt: ago(3 * 24 * 60 * MIN),
    approvedAt: ago(3 * 24 * 60 * MIN),
    lastUsedAt: ago(2 * 60 * MIN),
  };
  const revoked: McpConnection = {
    id: 'r1',
    status: 'revoked',
    createdAt: ago(5 * 24 * 60 * MIN),
    revokedAt: ago(4 * 24 * 60 * MIN),
  };
  const listView = (props: Partial<Parameters<typeof ClaudeConnectionsView>[0]> = {}) =>
    ClaudeConnectionsView({
      connections: [pending, approved, revoked],
      offline: false,
      now: NOW,
      onRefresh: vi.fn(),
      onApprove: vi.fn(),
      onRevoke: vi.fn(),
      ...props,
    });

  it('shows each connection with its state and times', () => {
    const html = renderToStaticMarkup(listView());
    expect(html).toContain('Claude connections');
    expect(html).toContain('Waiting for approval');
    expect(html).toContain('Requested 5 minutes ago');
    expect(html).toContain('Approved');
    expect(html).toContain('Last used 2 hours ago');
    expect(html).toContain('Revoked 4 days ago');
  });

  it('pending: Approve and Revoke; approved: Revoke; revoked: nothing; plus Refresh', () => {
    const onApprove = vi.fn();
    const onRevoke = vi.fn();
    const onRefresh = vi.fn();
    const bs = buttons(listView({ onApprove, onRevoke, onRefresh }));
    expect(bs.map((b) => b.props['aria-label'] ?? b.props.children)).toEqual([
      'Refresh Claude connections',
      'Approve connection requested 5 minutes ago',
      'Revoke connection requested 5 minutes ago',
      'Revoke connection approved 3 days ago',
    ]);
    for (const b of bs) b.props.onClick?.();
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(onApprove.mock.calls).toEqual([['p1']]);
    expect(onRevoke.mock.calls).toEqual([['p1'], ['a1']]);
  });

  it('offline: every button is disabled with the offline hint', () => {
    const bs = buttons(listView({ offline: true }));
    expect(bs.length).toBe(4);
    for (const b of bs) {
      expect(b.props.disabled).toBe(true);
      expect(b.props.title).toBe(OFFLINE_HINT);
    }
  });

  it('disables the buttons of the connection being changed', () => {
    const bs = buttons(listView({ busyId: 'p1' }));
    expect(bs.map((b) => !!b.props.disabled)).toEqual([false, true, true, false]);
  });

  it('loading, empty and error states', () => {
    expect(renderToStaticMarkup(listView({ connections: undefined }))).toContain('Loading');
    expect(renderToStaticMarkup(listView({ connections: [] }))).toContain(
      'No Claude connections yet',
    );
    const html = renderToStaticMarkup(listView({ error: 'Nope.' }));
    expect(html).toContain('role="alert"');
    expect(html).toContain('Nope.');
  });
});

describe('SettingsDialog', () => {
  const render = (mcp?: typeof config, offline = false) =>
    renderToStaticMarkup(
      <SettingsDialog
        prefs={DEFAULT_THEME}
        onTheme={() => {}}
        vault={undefined}
        notes={[]}
        onSaveVault={async () => undefined}
        mcp={mcp}
        offline={offline}
        initialTab="connect"
        onClose={() => {}}
      />,
    );

  it('shows Connect Claude only when the build has the MCP URL and client ID', () => {
    expect(render(config)).toContain('Connect Claude');
    expect(render(config)).toMatch(/role="tab"[^>]*aria-selected="true"[^>]*>Connect AI/);
    expect(render(undefined)).not.toContain('Connect Claude');
    expect(render(undefined)).not.toContain('role="tab"');
  });

  it('explains ChatGPT as well as Claude', () => {
    const html = render(config);
    expect(html).toContain('ChatGPT');
    expect(html).toContain('Developer mode');
    expect(html).toContain('redirect URI');
  });

  it('shows the Claude connections list, offline-aware', () => {
    expect(render(config)).toContain('Claude connections');
    const offline = render(config, true);
    expect(offline).toMatch(/<button[^>]*disabled=""[^>]*title="Not available offline"/);
  });
});

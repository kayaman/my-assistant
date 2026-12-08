import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_THEME } from '../src/theme';
import {
  ConnectClaudeView,
  type CopyKey,
  claudeCodeCommand,
  mcpConfig,
} from '../src/workspace/ConnectClaude';
import { SettingsDialog } from '../src/workspace/SettingsDialog';

const config = {
  url: 'https://dev.notes.magj.dev/mcp',
  clientId: '7abc123clientid',
};
const COMMAND =
  'claude mcp add --transport http --client-id 7abc123clientid --callback-port 33418 notes https://dev.notes.magj.dev/mcp';

type Props = { onClick?: () => void; 'aria-label'?: string; children?: ReactNode };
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

  it('marks the copied value, and explains a failed copy', () => {
    const labels = (status: { key: CopyKey; ok: boolean }) =>
      buttons(view({ status })).map((b) => b.props.children);
    expect(labels({ key: 'clientId', ok: true })).toEqual(['Copy', 'Copied', 'Copy']);
    const html = renderToStaticMarkup(view({ status: { key: 'url', ok: false } }));
    expect(html).toContain('role="alert"');
    expect(html).toContain('Couldn’t copy');
  });
});

describe('SettingsDialog', () => {
  const render = (mcp?: typeof config) =>
    renderToStaticMarkup(
      <SettingsDialog
        prefs={DEFAULT_THEME}
        onTheme={() => {}}
        vault={undefined}
        notes={[]}
        onSaveVault={async () => undefined}
        mcp={mcp}
        onClose={() => {}}
      />,
    );

  it('shows Connect Claude only when the build has the MCP URL and client ID', () => {
    expect(render(config)).toContain('Connect Claude');
    expect(render(undefined)).not.toContain('Connect Claude');
  });
});

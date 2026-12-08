import { useId, useState } from 'react';
import { copyText } from './PublishDialog';

/** The notes MCP server and its pre-registered public OAuth client (stack outputs). */
export interface McpConfig {
  url: string;
  clientId: string;
}

/** From the build env (scripts/deploy-web.sh); undefined unless both values are set. */
export function mcpConfig(env: {
  VITE_MCP_URL?: string;
  VITE_MCP_CLIENT_ID?: string;
}): McpConfig | undefined {
  const url = env.VITE_MCP_URL?.trim();
  const clientId = env.VITE_MCP_CLIENT_ID?.trim();
  return url && clientId ? { url, clientId } : undefined;
}

/** The loopback port registered on the MCP client for Claude Code (infra/lib/notes-stack.ts). */
const CALLBACK_PORT = 33418;

/** Public client: no --client-secret. Options go before the server name and URL. */
export const claudeCodeCommand = ({ url, clientId }: McpConfig) =>
  `claude mcp add --transport http --client-id ${clientId} --callback-port ${CALLBACK_PORT} notes ${url}`;

export type CopyKey = 'url' | 'clientId' | 'command';

const row = { display: 'flex', gap: '0.5rem' } as const;
const grow = { flex: 1, minWidth: 0 } as const;

/** Stateless: the copy result comes back in through `status`. */
export function ConnectClaudeView({
  config,
  status,
  onCopy,
  ids = { url: 'mcp-url', clientId: 'mcp-client-id', command: 'mcp-command' },
}: {
  config: McpConfig;
  status?: { key: CopyKey; ok: boolean };
  onCopy: (key: CopyKey, text: string) => void;
  ids?: Record<CopyKey, string>;
}) {
  const command = claudeCodeCommand(config);
  const copyButton = (key: CopyKey, text: string, what: string) => (
    <button
      type="button"
      className="btn"
      aria-label={`Copy ${what}`}
      onClick={() => onCopy(key, text)}
    >
      {status?.ok && status.key === key ? 'Copied' : 'Copy'}
    </button>
  );
  const field = (key: CopyKey, label: string, value: string, what: string) => (
    <div className="field">
      <label htmlFor={ids[key]}>{label}</label>
      <div style={row}>
        <input
          id={ids[key]}
          value={value}
          readOnly
          spellCheck={false}
          style={grow}
          onFocus={(e) => e.currentTarget.select()}
        />
        {copyButton(key, value, what)}
      </div>
    </div>
  );

  return (
    <section className="settings-section" aria-labelledby="set-claude">
      <h3 id="set-claude">Connect Claude</h3>
      <p className="field-hint">Let Claude read and write your notes. It can’t delete anything.</p>
      {field('url', 'Server URL', config.url, 'server URL')}
      {field('clientId', 'Client ID', config.clientId, 'client ID')}
      <p className="field-hint">
        On claude.ai: open Settings → Connectors → Add custom connector and paste the server URL.
        Open Advanced settings, paste the client ID and leave the client secret empty. Then connect
        and sign in.
      </p>
      {field('command', 'Claude Code', command, 'Claude Code command')}
      <p className="field-hint">
        Run this in a terminal, then run <code>/mcp</code> in Claude Code and sign in.
      </p>
      {status && !status.ok && (
        <p className="field-error" role="alert">
          Couldn’t copy. Select the text and copy it.
        </p>
      )}
    </section>
  );
}

export function ConnectClaude({
  config,
  copy = copyText,
}: {
  config: McpConfig;
  copy?: (text: string) => Promise<boolean>;
}) {
  const [status, setStatus] = useState<{ key: CopyKey; ok: boolean }>();
  const base = useId();
  const ids = { url: `${base}-url`, clientId: `${base}-client`, command: `${base}-command` };
  return (
    <ConnectClaudeView
      config={config}
      status={status}
      ids={ids}
      onCopy={(key, text) => {
        void copy(text).then((ok) => setStatus({ key, ok }));
      }}
    />
  );
}

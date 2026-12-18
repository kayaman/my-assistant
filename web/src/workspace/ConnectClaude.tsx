import type { McpConnection } from '@notes/core';
import { type CSSProperties, type ReactNode, useCallback, useEffect, useId, useState } from 'react';
import { type Api, ApiError, api } from '../api';
import { OFFLINE_HINT } from '../offline/ui';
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
  `claude mcp add --transport http --client-id ${clientId} --callback-port ${CALLBACK_PORT} assistant ${url}`;

export type CopyKey = 'url' | 'clientId' | 'command';

const row = { display: 'flex', gap: '0.5rem' } as const;
const grow = { flex: 1, minWidth: 0 } as const;

/** Stateless: the copy result comes back in through `status`. */
export function ConnectClaudeView({
  config,
  status,
  onCopy,
  ids = { url: 'mcp-url', clientId: 'mcp-client-id', command: 'mcp-command' },
  children,
}: {
  config: McpConfig;
  status?: { key: CopyKey; ok: boolean };
  onCopy: (key: CopyKey, text: string) => void;
  ids?: Record<CopyKey, string>;
  /** Rendered at the end of the section (the connections list). */
  children?: ReactNode;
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
      <p className="field-hint">
        Connect an AI assistant to this app once, and it can use every library you belong to: run
        your saved prompts, follow your skills, and search, read, create and update notes, tasks and
        attachments. It can’t delete anything or change who a library is shared with.
      </p>
      {field('url', 'Server URL', config.url, 'server URL')}
      {field('clientId', 'Client ID', config.clientId, 'client ID')}

      <h4>Claude on the web, desktop and mobile</h4>
      <ol className="connect-steps">
        <li>
          On claude.ai, open Settings → Connectors → Add custom connector. Name it My Assistant and
          paste the server URL.
        </li>
        <li>
          Open Advanced settings, paste the client ID and leave the client secret empty. Add it.
        </li>
        <li>Choose Connect and sign in with the same account you use here.</li>
        <li>
          The connector then works in the Claude desktop and mobile apps too. In a chat, turn it on
          from the tools menu if it isn’t already.
        </li>
      </ol>

      <h4>Claude Code</h4>
      {field('command', 'Claude Code', command, 'Claude Code command')}
      <p className="field-hint">
        Run this in a terminal, then run <code>/mcp</code> in Claude Code, pick assistant and sign
        in.
      </p>

      <h4>ChatGPT</h4>
      <ol className="connect-steps">
        <li>
          ChatGPT needs a plan with developer mode (Plus, Pro, Business or Enterprise). Turn it on
          under Settings → Apps &amp; Connectors → Advanced settings → Developer mode.
        </li>
        <li>
          Choose Create (or Add app), name it My Assistant, paste the server URL as the MCP server
          URL and pick OAuth as the authentication.
        </li>
        <li>
          In the OAuth settings, paste the client ID and leave the client secret empty. ChatGPT
          shows the redirect URI it will use: the server must accept it, so send it to whoever runs
          this app if signing in fails with a redirect error.
        </li>
        <li>Create it, sign in, and in a chat turn the app on from the + menu (Developer mode).</li>
      </ol>

      <h4>Approve the connection</h4>
      <p className="field-hint">
        The first time Claude uses your prompts, approve the connection under Claude connections
        below. Claude asks you to sign in again about once a month; approve that new connection too.
        ChatGPT connections show up in the same list.
      </p>

      <h4>What to ask</h4>
      <ul className="connect-examples">
        <li>“What prompts do I have?”</li>
        <li>“Run my apply prompt” or just “prompt apply”</li>
        <li>“Use my cover-letters skill for this job”</li>
        <li>“Save this as a prompt called weekly review”</li>
        <li>“Add this to today’s note” · “What tasks are open in Jobs?”</li>
      </ul>
      {status && !status.ok && (
        <p className="field-error" role="alert">
          Couldn’t copy. Select the text and copy it.
        </p>
      )}
      {children}
    </section>
  );
}

const UNITS: [number, string][] = [
  [86_400_000, 'day'],
  [3_600_000, 'hour'],
  [60_000, 'minute'],
];

/** "just now", "5 minutes ago", "1 hour ago", "3 days ago". */
export function relativeTime(iso: string, now: Date = new Date()): string {
  const ms = now.getTime() - Date.parse(iso);
  for (const [size, unit] of UNITS) {
    const n = Math.floor(ms / size);
    if (n >= 1) return `${n} ${unit}${n === 1 ? '' : 's'} ago`;
  }
  return 'just now';
}

/** What went wrong with an approve / revoke, for the user. */
export function connectionErrorText(err: unknown): string {
  const code = err instanceof ApiError ? err.code : undefined;
  if (code === 'connection_expired') {
    return 'This request expired. Use Claude again to make a new one, then approve it.';
  }
  if (code === 'connection_state') return 'This connection changed meanwhile. The list is updated.';
  if (code === 'connection_not_found') return 'This connection no longer exists.';
  return 'Couldn’t update the connection. Try again.';
}

function summary(c: McpConnection, now: Date): { state: string; when: string } {
  if (c.status === 'pending') {
    return { state: 'Waiting for approval', when: `Requested ${relativeTime(c.createdAt, now)}` };
  }
  if (c.status === 'revoked') {
    return { state: 'Revoked', when: `Revoked ${relativeTime(c.revokedAt ?? c.createdAt, now)}` };
  }
  const approved = `Approved ${relativeTime(c.approvedAt ?? c.createdAt, now)}`;
  return {
    state: 'Approved',
    when: c.lastUsedAt ? `${approved} · Last used ${relativeTime(c.lastUsedAt, now)}` : approved,
  };
}

const listStyle: CSSProperties = {
  listStyle: 'none',
  margin: 0,
  padding: 0,
  display: 'grid',
  gap: '0.5rem',
};
const itemStyle: CSSProperties = {
  display: 'flex',
  gap: '0.5rem',
  alignItems: 'center',
  flexWrap: 'wrap',
};

/**
 * Stateless list of the user's Claude connections. `connections` undefined: still loading.
 * Every button is disabled offline (the API is online-only) and while `busyId`'s change runs.
 */
export function ClaudeConnectionsView({
  connections,
  error,
  busyId,
  offline,
  now,
  onRefresh,
  onApprove,
  onRevoke,
}: {
  connections?: McpConnection[];
  error?: string;
  busyId?: string;
  offline: boolean;
  now: Date;
  onRefresh: () => void;
  onApprove: (id: string) => void;
  onRevoke: (id: string) => void;
}) {
  const title = offline ? OFFLINE_HINT : undefined;
  return (
    <div className="mcp-connections">
      <div style={itemStyle}>
        <h4 style={{ margin: 0, flex: 1 }}>Claude connections</h4>
        <button
          type="button"
          className="btn"
          aria-label="Refresh Claude connections"
          disabled={offline}
          title={title}
          onClick={onRefresh}
        >
          Refresh
        </button>
      </div>
      <p className="field-hint">
        Approve a connection only if you just connected Claude yourself. Revoke any you don’t
        recognise.
      </p>
      {connections === undefined && !error && <p className="field-hint">Loading…</p>}
      {connections?.length === 0 && <p className="field-hint">No Claude connections yet.</p>}
      {connections && connections.length > 0 && (
        <ul style={listStyle}>
          {connections.map((c) => {
            const d = summary(c, now);
            const busy = offline || busyId === c.id;
            const what =
              c.status === 'pending'
                ? `connection requested ${relativeTime(c.createdAt, now)}`
                : `connection approved ${relativeTime(c.approvedAt ?? c.createdAt, now)}`;
            return (
              <li key={c.id} style={itemStyle}>
                <span style={{ flex: 1, minWidth: '12rem' }}>
                  <strong>{d.state}</strong>
                  <br />
                  <span className="field-hint">{d.when}</span>
                </span>
                {c.status === 'pending' && (
                  <button
                    type="button"
                    className="btn btn-primary"
                    aria-label={`Approve ${what}`}
                    disabled={busy}
                    title={title}
                    onClick={() => onApprove(c.id)}
                  >
                    Approve
                  </button>
                )}
                {c.status !== 'revoked' && (
                  <button
                    type="button"
                    className="btn"
                    aria-label={`Revoke ${what}`}
                    disabled={busy}
                    title={title}
                    onClick={() => onRevoke(c.id)}
                  >
                    Revoke
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** Loads the connections on mount (when online) and on Refresh; approves and revokes. */
export function ClaudeConnections({
  offline = false,
  client,
}: {
  offline?: boolean;
  /** Defaults to the app-wide client (the dev mock swaps it before the app renders). */
  client?: Api;
}) {
  const [connections, setConnections] = useState<McpConnection[]>();
  const [error, setError] = useState<string>();
  const [busyId, setBusyId] = useState<string>();
  const cl = client ?? api;

  const load = useCallback(async () => {
    try {
      setConnections((await cl.mcpConnections()).connections);
      setError(undefined);
    } catch {
      setError('Couldn’t load the Claude connections. Try Refresh.');
    }
  }, [cl]);

  useEffect(() => {
    if (!offline) void load();
  }, [offline, load]);

  const change = async (id: string, action: 'approve' | 'revoke') => {
    setBusyId(id);
    try {
      const { connection } =
        action === 'approve' ? await cl.approveMcpConnection(id) : await cl.revokeMcpConnection(id);
      setConnections((cs) => cs?.map((x) => (x.id === id ? connection : x)));
      setError(undefined);
    } catch (err) {
      setError(connectionErrorText(err));
      await load().catch(() => {});
    } finally {
      setBusyId(undefined);
    }
  };

  return (
    <ClaudeConnectionsView
      connections={connections}
      error={error}
      busyId={busyId}
      offline={offline}
      now={new Date()}
      onRefresh={() => void load()}
      onApprove={(id) => void change(id, 'approve')}
      onRevoke={(id) => void change(id, 'revoke')}
    />
  );
}

export function ConnectClaude({
  config,
  offline = false,
  copy = copyText,
}: {
  config: McpConfig;
  offline?: boolean;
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
    >
      <ClaudeConnections offline={offline} />
    </ConnectClaudeView>
  );
}

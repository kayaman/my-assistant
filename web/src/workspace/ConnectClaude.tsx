import type { McpConnection } from '@notes/core';
import { type CSSProperties, type ReactNode, useCallback, useEffect, useId, useState } from 'react';
import { type Api, ApiError, api } from '../api';
import { type MessageKey, type PluralKey, t, tn, tx, useT } from '../i18n';
import { offlineHint } from '../offline/ui';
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

const WEB_STEPS: MessageKey[] = [
  'dialogs.connect.web.1',
  'dialogs.connect.web.2',
  'dialogs.connect.web.3',
  'dialogs.connect.web.4',
];
const GPT_STEPS: MessageKey[] = [
  'dialogs.connect.gpt.1',
  'dialogs.connect.gpt.2',
  'dialogs.connect.gpt.3',
  'dialogs.connect.gpt.4',
];
const ASK: MessageKey[] = [
  'dialogs.connect.ask.1',
  'dialogs.connect.ask.2',
  'dialogs.connect.ask.3',
  'dialogs.connect.ask.4',
  'dialogs.connect.ask.5',
];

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
  // No hooks: tests call this as a plain function. ConnectClaude re-renders it on a language change.
  const command = claudeCodeCommand(config);
  const copyButton = (key: CopyKey, text: string, aria: string) => (
    <button type="button" className="btn" aria-label={aria} onClick={() => onCopy(key, text)}>
      {status?.ok && status.key === key ? t('common.copied') : t('common.copy')}
    </button>
  );
  const field = (key: CopyKey, label: string, value: string, aria: string) => (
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
        {copyButton(key, value, aria)}
      </div>
    </div>
  );

  return (
    <section className="settings-section" aria-labelledby="set-claude">
      <h3 id="set-claude">{t('dialogs.connect.heading')}</h3>
      <p className="field-hint">{t('dialogs.connect.intro')}</p>
      {field('url', t('dialogs.connect.serverUrl'), config.url, t('dialogs.connect.copyUrl'))}
      {field(
        'clientId',
        t('dialogs.connect.clientId'),
        config.clientId,
        t('dialogs.connect.copyClientId'),
      )}

      <h4>{t('dialogs.connect.web.heading')}</h4>
      <ol className="connect-steps">
        {WEB_STEPS.map((k) => (
          <li key={k}>{t(k)}</li>
        ))}
      </ol>

      <h4>Claude Code</h4>
      {field('command', 'Claude Code', command, t('dialogs.connect.copyCommand'))}
      <p className="field-hint">{tx('dialogs.connect.code.hint', { mcp: <code>/mcp</code> })}</p>

      <h4>ChatGPT</h4>
      <ol className="connect-steps">
        {GPT_STEPS.map((k) => (
          <li key={k}>{t(k)}</li>
        ))}
      </ol>

      <h4>{t('dialogs.connect.approve.heading')}</h4>
      <p className="field-hint">{t('dialogs.connect.approve.hint')}</p>

      <h4>{t('dialogs.connect.ask.heading')}</h4>
      <ul className="connect-examples">
        {ASK.map((k) => (
          <li key={k}>{t(k)}</li>
        ))}
      </ul>
      {status && !status.ok && (
        <p className="field-error" role="alert">
          {t('dialogs.connect.copyFailed')}
        </p>
      )}
      {children}
    </section>
  );
}

const UNITS: [number, PluralKey][] = [
  [86_400_000, 'dialogs.connect.daysAgo'],
  [3_600_000, 'dialogs.connect.hoursAgo'],
  [60_000, 'dialogs.connect.minutesAgo'],
];

/** "just now", "5 minutes ago", "1 hour ago", "3 days ago". */
export function relativeTime(iso: string, now: Date = new Date()): string {
  const ms = now.getTime() - Date.parse(iso);
  for (const [size, unit] of UNITS) {
    const n = Math.floor(ms / size);
    if (n >= 1) return tn(unit, n);
  }
  return t('dialogs.connect.justNow');
}

/** What went wrong with an approve / revoke, for the user. */
export function connectionErrorText(err: unknown): string {
  const code = err instanceof ApiError ? err.code : undefined;
  if (code === 'connection_expired') {
    return t('dialogs.connect.err.expired');
  }
  if (code === 'connection_state') return t('dialogs.connect.err.state');
  if (code === 'connection_not_found') return t('dialogs.connect.err.notFound');
  return t('dialogs.connect.err.other');
}

function summary(c: McpConnection, now: Date): { state: string; when: string } {
  if (c.status === 'pending') {
    return {
      state: t('dialogs.connect.state.pending'),
      when: t('dialogs.connect.requested', { when: relativeTime(c.createdAt, now) }),
    };
  }
  if (c.status === 'revoked') {
    return {
      state: t('dialogs.connect.state.revoked'),
      when: t('dialogs.connect.revokedWhen', {
        when: relativeTime(c.revokedAt ?? c.createdAt, now),
      }),
    };
  }
  const approved = t('dialogs.connect.approvedWhen', {
    when: relativeTime(c.approvedAt ?? c.createdAt, now),
  });
  return {
    state: t('dialogs.connect.state.approved'),
    when: c.lastUsedAt
      ? t('dialogs.connect.lastUsed', { approved, when: relativeTime(c.lastUsedAt, now) })
      : approved,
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
  // No hooks (called as a plain function in tests); ClaudeConnections re-renders on a language change.
  const title = offline ? offlineHint() : undefined;
  return (
    <div className="mcp-connections">
      <div style={itemStyle}>
        <h4 style={{ margin: 0, flex: 1 }}>{t('dialogs.connect.list.heading')}</h4>
        <button
          type="button"
          className="btn"
          aria-label={t('dialogs.connect.list.refreshAria')}
          disabled={offline}
          title={title}
          onClick={onRefresh}
        >
          {t('dialogs.connect.list.refresh')}
        </button>
      </div>
      <p className="field-hint">{t('dialogs.connect.list.hint')}</p>
      {connections === undefined && !error && <p className="field-hint">{t('common.loading')}</p>}
      {connections?.length === 0 && <p className="field-hint">{t('dialogs.connect.list.empty')}</p>}
      {connections && connections.length > 0 && (
        <ul style={listStyle}>
          {connections.map((c) => {
            const d = summary(c, now);
            const busy = offline || busyId === c.id;
            const what =
              c.status === 'pending'
                ? t('dialogs.connect.what.requested', { when: relativeTime(c.createdAt, now) })
                : t('dialogs.connect.what.approved', {
                    when: relativeTime(c.approvedAt ?? c.createdAt, now),
                  });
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
                    aria-label={t('dialogs.connect.approveAria', { what })}
                    disabled={busy}
                    title={title}
                    onClick={() => onApprove(c.id)}
                  >
                    {t('dialogs.connect.approve')}
                  </button>
                )}
                {c.status !== 'revoked' && (
                  <button
                    type="button"
                    className="btn"
                    aria-label={t('dialogs.connect.revokeAria', { what })}
                    disabled={busy}
                    title={title}
                    onClick={() => onRevoke(c.id)}
                  >
                    {t('dialogs.connect.revoke')}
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
  useT(); // re-render the list on a language change
  const [connections, setConnections] = useState<McpConnection[]>();
  const [error, setError] = useState<string>();
  const [busyId, setBusyId] = useState<string>();
  const cl = client ?? api;

  const load = useCallback(async () => {
    try {
      setConnections((await cl.mcpConnections()).connections);
      setError(undefined);
    } catch {
      setError(t('dialogs.connect.err.load'));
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
  useT(); // re-render the view on a language change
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

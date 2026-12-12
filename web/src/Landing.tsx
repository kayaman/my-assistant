import { BRAND } from '@notes/core';
import { type ReactNode, useState } from 'react';
import { appleSignInEnabled, type IdentityProvider } from './auth';
import { BrandMark } from './ui/BrandMark';
import { type CopyKey, claudeCodeCommand, type McpConfig } from './workspace/ConnectClaude';
import { copyText } from './workspace/PublishDialog';

/**
 * The public landing page: what Assistant is, how to use it day to day, and how to connect an
 * AI client (Claude on the web / desktop / mobile, Claude Code, ChatGPT or any MCP client).
 * Rendered at /landing for everyone, and at / as the signed-out screen. The Connect AI values
 * come from the build's MCP config (stack outputs), exactly as Settings → Connect AI shows them.
 */
export function Landing({
  apple = appleSignInEnabled(),
  mcp,
  onSignIn,
  copy = copyText,
}: {
  /** Show "Sign in with Apple"; the deployment decides. */
  apple?: boolean;
  /** Server URL + client ID of this deployment; undefined shows the "after sign-in" pointer. */
  mcp?: McpConfig;
  onSignIn: (provider: IdentityProvider) => void;
  copy?: (text: string) => Promise<boolean>;
}) {
  const [status, setStatus] = useState<{ key: CopyKey; ok: boolean } | undefined>(undefined);
  const doCopy = (key: CopyKey, text: string) =>
    void copy(text).then((ok) => setStatus({ key, ok }));

  const signInButtons = (
    <div className="gate-actions">
      <button
        type="button"
        className="btn btn-primary btn-large"
        onClick={() => onSignIn('Google')}
      >
        Sign in with Google
      </button>
      {apple && (
        <button type="button" className="btn btn-large" onClick={() => onSignIn('SignInWithApple')}>
          Sign in with Apple
        </button>
      )}
    </div>
  );

  const copyField = (key: CopyKey, label: string, value: string, what: string) => (
    <div className="field">
      <label htmlFor={`landing-${key}`}>{label}</label>
      <div className="landing-copy-row">
        <input
          id={`landing-${key}`}
          value={value}
          readOnly
          spellCheck={false}
          onFocus={(e) => e.currentTarget.select()}
        />
        <button
          type="button"
          className="btn"
          aria-label={`Copy ${what}`}
          onClick={() => doCopy(key, value)}
        >
          {status?.ok && status.key === key ? 'Copied' : 'Copy'}
        </button>
      </div>
    </div>
  );

  const section = (id: string, title: string, children: ReactNode) => (
    <section className="landing-section" aria-labelledby={`landing-${id}-title`}>
      <h2 id={`landing-${id}-title`}>{title}</h2>
      {children}
    </section>
  );

  return (
    <main className="landing">
      <title>{BRAND} — your prompts, notes and skills, ready for Claude</title>
      <div className="landing-inner">
        <header className="landing-hero">
          <p className="gate-mark" aria-hidden="true">
            <BrandMark size={44} />
          </p>
          <h1>{BRAND}</h1>
          <p className="gate-text">
            Your prompts, ready to fill in and send to Claude, with their files and notes, on every
            device.
          </p>
          {signInButtons}
          <nav className="landing-nav" aria-label="This page">
            <a href="#landing-start">Get started</a>
            <a href="#landing-everyday">Every day</a>
            <a href="#landing-prompts">Prompts &amp; skills</a>
            <a href="#landing-connect">Connect AI</a>
          </nav>
        </header>

        {section(
          'start',
          'Get started',
          <ol className="connect-steps">
            <li>
              <strong>Sign in</strong> with the button above — the same account on the web, your
              phone and any AI client you connect.
            </li>
            <li>
              <strong>Create a library.</strong> A library holds notes, prompts, skills and files;
              your first one is offered the name Assistant. Make more for different areas, and share
              one with other people when you want them in it.
            </li>
            <li>
              <strong>Press + New</strong> to create a note, a prompt, a skill, today’s note, a
              folder, or to upload files. The Home page brings pinned items, recent notes, prompts,
              skills and tasks together.
            </li>
          </ol>,
        )}

        {section(
          'everyday',
          'Notes, every day',
          <ul className="connect-examples">
            <li>Write in folders, link notes with [[brackets]], and embed files with ![[name]].</li>
            <li>Today’s note and the Tasks view keep the day’s list in one place.</li>
            <li>Search everything, or filter the tree by tag.</li>
            <li>
              Attach images, PDFs and other files to notes and prompts — drag them in, or use the
              folder’s “Upload here…” menu.
            </li>
            <li>
              Share a library with people, or publish a single note as a link anyone can read.
            </li>
            <li>
              Install it like an app (Add to home screen): the notes you’ve opened stay available
              offline and sync when you’re back.
            </li>
            <li>Deleted things go to Trash; export a library (.zip) whenever you want a copy.</li>
          </ul>,
        )}

        {section(
          'prompts',
          'Prompts & skills',
          <>
            <p className="field-hint">
              A <strong>prompt</strong> is a note in the Prompts folder, written once and reused.
              Write the parts that change as {'{{placeholders}}'} — the Prompts page (or Claude,
              when you connect it) asks for their values and fills them in. Files embedded in a
              prompt travel with it.
            </p>
            <p className="field-hint">
              A <strong>skill</strong> is a folder in Skills holding a SKILL.md — Claude’s format,
              with a name and a description saying when to use it, followed by the instructions.
              Every other note and file in that folder is part of the skill. Download a skill for
              Claude (.zip) from its row when you want to use it outside Assistant.
            </p>
          </>,
        )}

        {section(
          'connect',
          'Connect AI',
          <>
            <p className="field-hint">
              Connect an AI assistant once, and it can use every library you belong to: run your
              saved prompts, follow your skills, and search, read, create and update notes, tasks
              and attachments. It can’t delete anything or change who a library is shared with.
            </p>
            {mcp ? (
              <>
                {copyField('url', 'Server URL', mcp.url, 'server URL')}
                {copyField('clientId', 'Client ID', mcp.clientId, 'client ID')}
                <p className="field-hint">
                  The client ID is public — there is no client secret to enter anywhere below.
                </p>

                <h3>Claude on the web, desktop and mobile</h3>
                <ol className="connect-steps">
                  <li>
                    On claude.ai, open Settings → Connectors → Add custom connector. Name it
                    Assistant and paste the server URL.
                  </li>
                  <li>
                    Open Advanced settings, paste the client ID above and leave the client secret
                    empty. Add it.
                  </li>
                  <li>Choose Connect and sign in with the same account you use here.</li>
                  <li>
                    The connector then works in the Claude desktop and mobile apps too. In a chat,
                    turn it on from the tools menu if it isn’t already.
                  </li>
                </ol>

                <h3>Claude Code</h3>
                {copyField('command', 'Claude Code', claudeCodeCommand(mcp), 'Claude Code command')}
                <p className="field-hint">
                  Run this in a terminal, then run <code>/mcp</code> in Claude Code, pick assistant
                  and sign in. If assistant is already configured,{' '}
                  <code>claude mcp auth assistant</code> signs it in.
                </p>

                <h3>ChatGPT</h3>
                <ol className="connect-steps">
                  <li>
                    ChatGPT needs a plan with developer mode (Plus, Pro, Business or Enterprise).
                    Turn it on under Settings → Apps &amp; Connectors → Advanced settings →
                    Developer mode.
                  </li>
                  <li>
                    Choose Create (or Add app), name it Assistant, paste the server URL as the MCP
                    server URL and pick OAuth as the authentication.
                  </li>
                  <li>
                    In the OAuth settings, paste the client ID above and leave the client secret
                    empty. Create it, sign in, and in a chat turn the app on from the + menu
                    (Developer mode). If ChatGPT shows a redirect URI your sign-in is rejected with,
                    that URI has to be registered by whoever runs this deployment.
                  </li>
                </ol>

                <h3>Any other MCP client</h3>
                <p className="field-hint">
                  Add a remote (Streamable HTTP) server at the server URL, with OAuth, using the
                  client ID above and no secret. Loopback clients such as Claude Code use callback
                  port 33418.
                </p>
              </>
            ) : (
              <p className="field-hint">
                Sign in, then open <strong>Settings → Connect AI</strong> — it shows this
                deployment’s exact server URL, client ID and commands for Claude on the web, desktop
                and mobile, Claude Code, ChatGPT and other MCP clients.
              </p>
            )}
            {status && !status.ok && (
              <p className="field-error" role="alert">
                Couldn’t copy. Select the text and copy it.
              </p>
            )}

            <h3>Approve the connection</h3>
            <p className="field-hint">
              The first time an AI client uses your prompts, approve the connection under{' '}
              <strong>Settings → Claude connections</strong> after signing in. Claude asks you to
              sign in again about once a month; approve that new connection too. Revoke any
              connection you don’t recognise.
            </p>
          </>,
        )}

        {section(
          'ask',
          'What to ask',
          <>
            <ul className="connect-examples">
              <li>“What prompts do I have?”</li>
              <li>“Run my apply prompt” — or just “prompt apply”</li>
              <li>“Use my cover-letters skill for this job”</li>
              <li>“Save this as a prompt called weekly review”</li>
              <li>“Add this to today’s note” · “What tasks are open in Jobs?”</li>
            </ul>
            <h3>If sign-in is blocked</h3>
            <ul className="connect-examples">
              <li>
                “Access blocked / invalid request” at Google means the redirect URI isn’t registered
                for the client you used — use exactly the server URL and client ID above, and sign
                in with the same account as in Assistant.
              </li>
              <li>
                An “approve the connection” error just means the connection is waiting: open
                Settings → Claude connections and approve it.
              </li>
            </ul>
          </>,
        )}

        <footer className="landing-footer">
          <p className="gate-text">Start with one prompt you reuse every week.</p>
          {signInButtons}
        </footer>
      </div>
    </main>
  );
}

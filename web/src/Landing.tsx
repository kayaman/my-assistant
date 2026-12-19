import { BRAND } from '@notes/core';
import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { appleSignInEnabled, type IdentityProvider } from './auth';
import { BrandMark } from './ui/BrandMark';
import { Icon, type IconName } from './ui/Icon';
import { LocaleToggle } from './ui/LocaleToggle';
import { ThemeToggle } from './ui/ThemeToggle';
import { type CopyKey, claudeCodeCommand, type McpConfig } from './workspace/ConnectClaude';
import { copyText } from './workspace/PublishDialog';

/**
 * The public landing page: what My Assistant is, a prompt you can fill in right here, how it works,
 * how to connect an AI client (Claude on the web / desktop / mobile, Claude Code, ChatGPT or any
 * MCP client) and answers to the usual questions. Rendered at /landing for everyone, and at / as
 * the signed-out screen. The Connect AI values come from the build's MCP config (stack outputs),
 * exactly as Settings → Connect AI shows them.
 */
export function Landing({
  apple = appleSignInEnabled(),
  mcp,
  signedIn = false,
  onSignIn,
  copy = copyText,
}: {
  /** Show "Sign in with Apple"; the deployment decides. */
  apple?: boolean;
  /** Server URL + client ID of this deployment; undefined shows the "after sign-in" pointer. */
  mcp?: McpConfig;
  /** This browser already has a session: offer "Open My Assistant" instead of signing in again. */
  signedIn?: boolean;
  onSignIn: (provider: IdentityProvider) => void;
  copy?: (text: string) => Promise<boolean>;
}) {
  const [status, setStatus] = useState<{ key: CopyKey; ok: boolean } | undefined>(undefined);
  // A link to a section (/landing#landing-connect) arrives before the page has rendered, so the
  // browser can't scroll to it: do it once mounted.
  useEffect(() => {
    const id = globalThis.location?.hash.slice(1);
    if (!id) return;
    const go = () => document.getElementById(decodeURIComponent(id))?.scrollIntoView();
    // After the web font: it changes the height of everything above the section.
    if (document.fonts) void document.fonts.ready.then(go);
    else go();
  }, []);
  const doCopy = (key: CopyKey, text: string) =>
    void copy(text).then((ok) => setStatus({ key, ok }));

  const signInButtons = (large: boolean) =>
    signedIn ? (
      <div className="landing-actions">
        <a className={`btn btn-primary${large ? ' btn-large' : ''}`} href="/">
          Open {BRAND}
        </a>
      </div>
    ) : (
      <div className="landing-actions">
        <button
          type="button"
          className={`btn btn-primary${large ? ' btn-large' : ''}`}
          onClick={() => onSignIn('Google')}
        >
          Sign in with Google
        </button>
        {apple && (
          <button
            type="button"
            className={`btn${large ? ' btn-large' : ''}`}
            onClick={() => onSignIn('SignInWithApple')}
          >
            Sign in with Apple
          </button>
        )}
      </div>
    );

  const copyField = (key: CopyKey, label: string, value: string, what: string) => (
    <div className="field landing-copy">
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
          <Icon name="copy" size={14} />
          {status?.ok && status.key === key ? 'Copied' : 'Copy'}
        </button>
      </div>
    </div>
  );

  /** A section: a small mono label (the nav's word for it), the headline, an optional intro. */
  const section = (
    id: string,
    label: string,
    title: string,
    intro: ReactNode,
    children: ReactNode,
  ) => (
    <section
      id={`landing-${id}`}
      className={`landing-section landing-section-${id}`}
      aria-labelledby={`landing-${id}-title`}
    >
      <header className="landing-section-head">
        <p className="landing-eyebrow">{label}</p>
        <h2 id={`landing-${id}-title`}>{title}</h2>
        {intro && <p className="landing-intro">{intro}</p>}
      </header>
      <div className="landing-section-body">{children}</div>
    </section>
  );

  const urlWord = mcp ? 'the server URL above' : 'the server URL';
  const idWord = mcp ? 'the client ID above' : 'the client ID';

  return (
    <div className="landing">
      <title>{`${BRAND} — your prompts, notes and skills, ready for Claude`}</title>
      <a className="skip-link" href="#landing-main">
        Skip to content
      </a>
      <header className="landing-bar">
        <a className="landing-brand" href="#landing-top" aria-label={`${BRAND}, top of page`}>
          <BrandMark size={22} />
          <span>{BRAND}</span>
        </a>
        <nav className="landing-nav" aria-label="This page">
          <a href="#landing-how">How it works</a>
          <a href="#landing-features">What’s in it</a>
          <a href="#landing-connect">Connect AI</a>
          <a href="#landing-faq">Questions</a>
        </nav>
        <div className="landing-bar-actions">
          <LocaleToggle />
          <ThemeToggle />
          {signedIn ? (
            // On a phone the bar has no room for the name: the hero's button below carries it.
            <a className="btn btn-primary" href="/" aria-label={`Open ${BRAND}`}>
              <span>
                Open<span className="landing-bar-name"> {BRAND}</span>
              </span>
            </a>
          ) : apple ? (
            // Two providers: the hero's buttons choose between them.
            <a className="btn btn-primary" href="#landing-top">
              Sign in
            </a>
          ) : (
            <button type="button" className="btn btn-primary" onClick={() => onSignIn('Google')}>
              Sign in
            </button>
          )}
        </div>
      </header>

      <main id="landing-main" className="landing-main" tabIndex={-1}>
        <section id="landing-top" className="landing-hero" aria-labelledby="landing-title">
          <div className="landing-hero-text">
            <a className="landing-pill" href="#landing-connect">
              <span className="landing-pill-tag">MCP</span>
              Works with Claude, ChatGPT and Claude Code
              <Icon name="chevron" size={14} />
            </a>
            <h1 id="landing-title">
              <span>Write it once.</span> <span className="landing-accent">Run it by name.</span>
            </h1>
            <p className="landing-lede">
              {BRAND} is a library for the prompts, skills and notes you use again and again. Leave
              a <span className="landing-blank">{'{{blank}}'}</span> for each part that changes,
              connect Claude, ChatGPT or Claude Code once, and ask for any prompt by name.
            </p>
            {signInButtons(true)}
            <p className="landing-works">
              Works with Claude on the web, desktop and phone, Claude Code, ChatGPT and any MCP
              client. Use it in the browser, install it as an app, or on Android.
            </p>
          </div>
          <PromptDemo copy={copy} />
        </section>

        <section className="landing-strip" aria-label="Works with">
          <span>Connect it to</span>
          <ul>
            <li>Claude</li>
            <li>Claude Code</li>
            <li>ChatGPT</li>
            <li>any MCP client</li>
          </ul>
        </section>

        {section(
          'how',
          'How it works',
          'Write it once. Connect once. Then just ask.',
          'Three steps, and the second one you only do once.',
          <ol className="landing-steps">
            <li>
              <h3>Write it once</h3>
              <p>
                Save a prompt in your library and put each part that changes in double braces, like{' '}
                <span className="landing-blank">{'{{company}}'}</span>. Attach the files it needs;
                they travel with it.
              </p>
            </li>
            <li>
              <h3>Connect your AI</h3>
              <p>
                Add one server URL to Claude, ChatGPT or Claude Code and sign in with the same
                account. There’s no key or secret to copy.
              </p>
            </li>
            <li>
              <h3>Run it by name</h3>
              <p>
                Ask for “prompt cover letter”. Your AI reads the prompt, asks you for each blank and
                gets to work, with your files and notes at hand.
              </p>
            </li>
          </ol>,
        )}

        {section(
          'features',
          'What’s in it',
          'Everything a prompt needs, kept with it, on every device.',
          null,
          <ul className="landing-features">
            <Feature icon="prompt" title="Prompts with blanks">
              Fill in the fields on a prompt’s page and copy it, or open it straight in Claude.
              Files embedded in a prompt go with it.
            </Feature>
            <Feature icon="skill" title="Skills in Claude’s format">
              A skill is a folder in Skills holding a SKILL.md and its files. Claude uses it when
              your request matches; download it as a .zip whenever you need it elsewhere.
            </Feature>
            <Feature icon="link" title="Notes that link up">
              Link notes with [[brackets]], embed files with ![[name]], keep today’s note, and see
              every open task in one list.
            </Feature>
            <Feature icon="paperclip" title="Files travel along">
              Drag images, PDFs and documents into a note or prompt, or upload them into any folder.
            </Feature>
            <Feature icon="download" title="Works offline">
              Install it from the browser or on Android. Notes you’ve opened stay readable offline
              and sync when you’re back.
            </Feature>
            <Feature icon="share" title="Shared libraries">
              Invite people into a library, or publish a single note as a link anyone can read.
            </Feature>
            <Feature icon="check" title="Safe to connect">
              A connected AI can search, read, create and update. It can’t delete anything or change
              who a library is shared with, and you can revoke it at any time.
            </Feature>
            <Feature icon="folder" title="Yours to take with you">
              Export a library as a .zip whenever you like. Deleted things wait in Trash first.
            </Feature>
          </ul>,
        )}

        {section(
          'connect',
          'Connect AI',
          'Connect once. Every library comes along.',
          'Connect once, and your AI can use every library you belong to.',
          <>
            <div className="landing-connect-main">
              {mcp ? (
                <div className="landing-copy-fields">
                  {copyField('url', 'Server URL', mcp.url, 'server URL')}
                  {copyField('clientId', 'Client ID', mcp.clientId, 'client ID')}
                  <p className="field-hint">
                    The client ID is public — there is no client secret to enter anywhere below.
                  </p>
                </div>
              ) : (
                <p className="landing-note">
                  Sign in, then open <strong>Settings → Connect AI</strong> — it shows this
                  deployment’s exact server URL, client ID and commands for Claude on the web,
                  desktop and mobile, Claude Code, ChatGPT and other MCP clients.
                </p>
              )}
              {status && !status.ok && (
                <p className="field-error" role="alert">
                  Couldn’t copy. Select the text and copy it.
                </p>
              )}

              <ClientTabs
                tabs={[
                  {
                    id: 'claude',
                    label: 'Claude',
                    title: 'Claude on the web, desktop and mobile',
                    body: (
                      <ol className="landing-list">
                        <li>
                          On claude.ai, open Settings → Connectors → Add custom connector. Name it{' '}
                          {BRAND} and paste {urlWord}.
                        </li>
                        <li>
                          Open Advanced settings, paste {idWord} and leave the client secret empty.
                          Add it.
                        </li>
                        <li>Choose Connect and sign in with the same account you use here.</li>
                        <li>
                          The connector then works in the Claude desktop and mobile apps too. In a
                          chat, turn it on from the tools menu if it isn’t already.
                        </li>
                      </ol>
                    ),
                  },
                  {
                    id: 'code',
                    label: 'Claude Code',
                    title: 'Claude Code',
                    body: mcp ? (
                      <>
                        {copyField(
                          'command',
                          'Claude Code',
                          claudeCodeCommand(mcp),
                          'Claude Code command',
                        )}
                        <p className="landing-note">
                          Run this in a terminal, then run <code>/mcp</code> in Claude Code, pick
                          assistant and sign in. If assistant is already configured,{' '}
                          <code>claude mcp auth assistant</code> signs it in.
                        </p>
                      </>
                    ) : (
                      <p className="landing-note">
                        Settings → Connect AI gives you the one command to run in a terminal. Then
                        run <code>/mcp</code> in Claude Code, pick assistant and sign in.
                      </p>
                    ),
                  },
                  {
                    id: 'chatgpt',
                    label: 'ChatGPT',
                    title: 'ChatGPT',
                    body: (
                      <ol className="landing-list">
                        <li>
                          ChatGPT needs a plan with developer mode (Plus, Pro, Business or
                          Enterprise). Turn it on under Settings → Apps &amp; Connectors → Advanced
                          settings → Developer mode.
                        </li>
                        <li>
                          Choose Create (or Add app), name it {BRAND}, paste {urlWord} as the MCP
                          server URL and pick OAuth as the authentication.
                        </li>
                        <li>
                          In the OAuth settings, paste {idWord} and leave the client secret empty.
                          Create it, sign in, and in a chat turn the app on from the + menu
                          (Developer mode). If ChatGPT shows a redirect URI your sign-in is rejected
                          with, that URI has to be registered by whoever runs this deployment.
                        </li>
                      </ol>
                    ),
                  },
                  {
                    id: 'other',
                    label: 'Other clients',
                    title: 'Any other MCP client',
                    body: (
                      <p className="landing-note">
                        Add a remote (Streamable HTTP) server at {urlWord}, with OAuth, using{' '}
                        {idWord} and no secret. Loopback clients such as Claude Code use callback
                        port 33418.
                      </p>
                    ),
                  },
                ]}
              />
            </div>
            <aside className="landing-connect-aside">
              <div className="landing-callout">
                <span className="landing-icon-tile">
                  <Icon name="check" size={20} />
                </span>
                <h3>Approve the connection</h3>
                <p>
                  The first time an AI client uses your prompts, approve the connection under{' '}
                  <strong>Settings → Claude connections</strong> after signing in. Claude asks you
                  to sign in again about once a month; approve that new connection too. Revoke any
                  connection you don’t recognise.
                </p>
              </div>
              <div className="landing-callout">
                <h3>What a connected AI can do</h3>
                <div className="landing-can">
                  <ul>
                    <li>Search</li>
                    <li>Read</li>
                    <li>Create</li>
                    <li>Update</li>
                  </ul>
                  <ul className="landing-cannot">
                    <li>Delete anything</li>
                    <li>Change sharing</li>
                  </ul>
                </div>
                <p className="landing-small">You can revoke a client at any time.</p>
              </div>
            </aside>
          </>,
        )}

        {section(
          'ask',
          'What to ask',
          'Ask in your own words.',
          'Once connected, talk to your AI the way you’d ask a colleague.',
          <ul className="landing-asks">
            <li>
              <span className="landing-ask-bubble">“What prompts do I have?”</span>
            </li>
            <li>
              <span className="landing-ask-bubble">
                “Run my apply prompt” — or just “prompt apply”
              </span>
            </li>
            <li>
              <span className="landing-ask-bubble">“Use my cover-letters skill for this job”</span>
            </li>
            <li>
              <span className="landing-ask-bubble">
                “Save this as a prompt called weekly review”
              </span>
            </li>
            <li>
              <span className="landing-ask-bubble">“Add this to today’s note”</span>
            </li>
            <li>
              <span className="landing-ask-bubble">“What tasks are open in Jobs?”</span>
            </li>
          </ul>,
        )}

        {section(
          'faq',
          'Questions',
          'The short answers.',
          'How to get going, and what to do when a sign-in is blocked.',
          <div className="landing-faq">
            <Question title="How do I get started?" open>
              <ol className="landing-list">
                <li>
                  <strong>Sign in</strong> — the same account on the web, your phone and any AI
                  client you connect.
                </li>
                <li>
                  <strong>Create a library.</strong> A library holds notes, prompts, skills and
                  files; your first one is offered the name {BRAND}. Make more for different areas,
                  and share one with other people when you want them in it.
                </li>
                <li>
                  <strong>Press + New</strong> to create a note, a prompt, a skill, today’s note, a
                  folder, or to upload files. The Home page brings pinned items, recent notes,
                  prompts, skills and tasks together.
                </li>
              </ol>
            </Question>
            <Question title="What’s the difference between a prompt and a skill?">
              <p>
                A <strong>prompt</strong> is a note in the Prompts folder, written once and reused.
                Write the parts that change as {'{{placeholders}}'} — the Prompts page (or Claude,
                when you connect it) asks for their values and fills them in. Files embedded in a
                prompt travel with it.
              </p>
              <p>
                A <strong>skill</strong> is a folder in Skills holding a SKILL.md — Claude’s format,
                with a name and a description saying when to use it, followed by the instructions.
                Every other note and file in that folder is part of the skill. Download a skill for
                Claude (.zip) from its row when you want to use it outside {BRAND}.
              </p>
            </Question>
            <Question title="What else can I do with notes, every day?">
              <ul className="landing-list">
                <li>Write in folders, search everything, or filter the tree by tag.</li>
                <li>Today’s note and the Tasks view keep the day’s list in one place.</li>
                <li>Attach files with drag and drop, or with a folder’s “Upload here…” menu.</li>
                <li>
                  Deleted things go to Trash; export a library (.zip) whenever you want a copy.
                </li>
              </ul>
            </Question>
            <Question title="Google says “Access blocked” or “invalid request”">
              <p>
                The redirect URI isn’t registered for the client you used. Use exactly the server
                URL and client ID from Connect AI, and sign in with the same account as in {BRAND}.
              </p>
            </Question>
            <Question title="My AI says to approve the connection">
              <p>
                The connection is waiting for you: open Settings → Claude connections and approve
                it. It happens the first time, and again when Claude asks you to sign in about once
                a month.
              </p>
            </Question>
            <Question title="Can a connected AI delete my notes?">
              <p>
                No. It can search, read, create and update notes, prompts, skills, tasks and
                attachments, but it can’t delete anything or change who a library is shared with.
              </p>
            </Question>
          </div>,
        )}
      </main>

      <section className="landing-cta" aria-labelledby="landing-cta-title">
        <div className="landing-band">
          <span className="landing-band-mark" aria-hidden="true">
            {'{ }'}
          </span>
          <div className="landing-band-text">
            <h2 id="landing-cta-title">Your best prompts, one name away.</h2>
            <p>
              Make a library, save the prompt you keep retyping, and connect the AI you already use.
            </p>
          </div>
          {signInButtons(true)}
        </div>
      </section>

      <footer className="landing-footer">
        <span className="landing-brand">
          <BrandMark size={18} />
          <span>{BRAND}</span>
        </span>
        <p>Your prompts, ready to fill in and send to Claude, with their files and notes.</p>
        <nav aria-label="Footer">
          <a href="#landing-how">How it works</a>
          <a href="#landing-connect">Connect AI</a>
          <a href="#landing-faq">Questions</a>
        </nav>
      </footer>
    </div>
  );
}

function Feature({
  icon,
  title,
  children,
}: {
  icon: IconName;
  title: string;
  children: ReactNode;
}) {
  return (
    <li className="landing-feature">
      <span className="landing-icon-tile">
        <Icon name={icon} size={20} />
      </span>
      <div>
        <h3>{title}</h3>
        <p>{children}</p>
      </div>
    </li>
  );
}

function Question({
  title,
  open = false,
  children,
}: {
  title: string;
  open?: boolean;
  children: ReactNode;
}) {
  return (
    <details className="landing-question" open={open}>
      <summary>{title}</summary>
      <div className="landing-answer">{children}</div>
    </details>
  );
}

type ClientTab = { id: string; label: string; title: string; body: ReactNode };

/**
 * One client's steps at a time. Every panel is in the markup (the inactive ones `hidden`), so the
 * page reads in full without script and in find-in-page once a tab is chosen.
 */
function ClientTabs({ tabs }: { tabs: ClientTab[] }) {
  const base = useId();
  const [active, setActive] = useState(tabs[0]?.id ?? '');
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});

  const onKey = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const step =
      e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : e.key === 'Home' ? 0 : null;
    if (step === null && e.key !== 'End') return;
    e.preventDefault();
    const next =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? tabs.length - 1
          : (index + (step ?? 0) + tabs.length) % tabs.length;
    const id = tabs[next]?.id;
    if (!id) return;
    setActive(id);
    refs.current[id]?.focus();
  };

  return (
    <div className="landing-tabs">
      <div className="landing-tablist" role="tablist" aria-label="AI client">
        {tabs.map((t, i) => (
          <button
            key={t.id}
            ref={(el) => {
              refs.current[t.id] = el;
            }}
            type="button"
            role="tab"
            id={`${base}-tab-${t.id}`}
            aria-controls={`${base}-panel-${t.id}`}
            aria-selected={active === t.id}
            tabIndex={active === t.id ? 0 : -1}
            onClick={() => setActive(t.id)}
            onKeyDown={(e) => onKey(e, i)}
          >
            {t.label}
          </button>
        ))}
      </div>
      {tabs.map((t) => (
        <div
          key={t.id}
          role="tabpanel"
          id={`${base}-panel-${t.id}`}
          aria-labelledby={`${base}-tab-${t.id}`}
          className="landing-tabpanel"
          hidden={active !== t.id}
        >
          <h3>{t.title}</h3>
          {t.body}
        </div>
      ))}
    </div>
  );
}

const DEMO_FIELDS = [
  { name: 'role', example: 'Solutions Architect' },
  { name: 'company', example: 'Northwind' },
] as const;
type DemoField = (typeof DEMO_FIELDS)[number]['name'];

/** The prompt the hero demo fills in, as the Prompts page would. */
export function fillDemo(values: Record<DemoField, string>): string {
  const v = (k: DemoField) => values[k].trim() || `{{${k}}}`;
  return `Write a cover letter for the ${v('role')} role at ${v('company')}. Keep it under 250 words and follow house-style.md.`;
}

/**
 * A working copy of the "Use this prompt" panel: the blanks stay highlighted until filled, and
 * "Copy prompt" copies the result, as in the app.
 */
function PromptDemo({ copy }: { copy: (text: string) => Promise<boolean> }) {
  const base = useId();
  const [values, setValues] = useState<Record<DemoField, string>>({ role: '', company: '' });
  const [copied, setCopied] = useState<boolean | undefined>(undefined);
  const filled = DEMO_FIELDS.filter((f) => values[f.name].trim()).length;

  const blank = (k: DemoField) => {
    const v = values[k].trim();
    return v ? (
      <span className="demo-filled">{v}</span>
    ) : (
      <span className="landing-blank">{`{{${k}}}`}</span>
    );
  };

  return (
    <figure className="landing-demo" aria-labelledby={`${base}-cap`}>
      <div className="demo-sheet">
        <div className="demo-head">
          <Icon name="prompt" size={18} />
          <span className="demo-title">Cover letter</span>
          <small>Prompts</small>
        </div>
        <fieldset className="demo-panel">
          <legend>
            Use this prompt{' '}
            <small>
              {filled} of {DEMO_FIELDS.length} filled
            </small>
          </legend>
          {DEMO_FIELDS.map((f) => (
            <label key={f.name} className="demo-field">
              <span>{f.name}</span>
              <input
                value={values[f.name]}
                placeholder={`e.g. ${f.example}`}
                spellCheck={false}
                onChange={(e) => {
                  setCopied(undefined);
                  setValues((cur) => ({ ...cur, [f.name]: e.target.value }));
                }}
              />
            </label>
          ))}
        </fieldset>
        <p className="demo-text" aria-live="polite">
          Write a cover letter for the {blank('role')} role at {blank('company')}. Keep it under 250
          words and follow <span className="demo-file">house-style.md</span>.
        </p>
        <div className="demo-actions">
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void copy(fillDemo(values)).then(setCopied)}
          >
            <Icon name="copy" size={14} />
            {copied ? 'Copied' : 'Copy prompt'}
          </button>
          <span className="demo-ask">
            or ask Claude: <q>prompt cover letter</q>
          </span>
        </div>
      </div>
      <figcaption id={`${base}-cap`}>
        Try it: type in the blanks. A real prompt works the same way in your library.
      </figcaption>
    </figure>
  );
}

import { BRAND } from '@notes/core';
import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { appleSignInEnabled, type IdentityProvider } from './auth';
import { type MessageKey, t, useT } from './i18n';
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
  const { t, tx } = useT();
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
          {t('landing.open', { brand: BRAND })}
        </a>
      </div>
    ) : (
      <div className="landing-actions">
        <button
          type="button"
          className={`btn btn-primary${large ? ' btn-large' : ''}`}
          onClick={() => onSignIn('Google')}
        >
          {t('landing.signIn.google')}
        </button>
        {apple && (
          <button
            type="button"
            className={`btn${large ? ' btn-large' : ''}`}
            onClick={() => onSignIn('SignInWithApple')}
          >
            {t('landing.signIn.apple')}
          </button>
        )}
      </div>
    );

  const copyField = (key: CopyKey, label: string, value: string, copyLabel: string) => (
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
          aria-label={copyLabel}
          onClick={() => doCopy(key, value)}
        >
          <Icon name="copy" size={14} />
          {status?.ok && status.key === key ? t('common.copied') : t('common.copy')}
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

  const urlWord = mcp ? t('landing.connect.urlAbove') : t('landing.connect.url');
  const idWord = mcp ? t('landing.connect.idAbove') : t('landing.connect.id');
  const mcpCommand = <code>/mcp</code>;

  return (
    <div className="landing">
      <title>{t('landing.title', { brand: BRAND })}</title>
      <a className="skip-link" href="#landing-main">
        {t('landing.skip')}
      </a>
      <header className="landing-bar">
        <a
          className="landing-brand"
          href="#landing-top"
          aria-label={t('landing.brandTop', { brand: BRAND })}
        >
          <BrandMark size={22} />
          <span>{BRAND}</span>
        </a>
        <nav className="landing-nav" aria-label={t('landing.nav.label')}>
          <a href="#landing-how">{t('landing.nav.how')}</a>
          <a href="#landing-features">{t('landing.nav.features')}</a>
          <a href="#landing-connect">{t('landing.nav.connect')}</a>
          <a href="#landing-faq">{t('landing.nav.faq')}</a>
        </nav>
        <div className="landing-bar-actions">
          <LocaleToggle />
          <ThemeToggle />
          {signedIn ? (
            // On a phone the bar has no room for the name: the hero's button below carries it.
            <a
              className="btn btn-primary"
              href="/"
              aria-label={t('landing.open', { brand: BRAND })}
            >
              <span>
                {t('landing.bar.open')}
                <span className="landing-bar-name"> {BRAND}</span>
              </span>
            </a>
          ) : apple ? (
            // Two providers: the hero's buttons choose between them.
            <a className="btn btn-primary" href="#landing-top">
              {t('landing.signIn')}
            </a>
          ) : (
            <button type="button" className="btn btn-primary" onClick={() => onSignIn('Google')}>
              {t('landing.signIn')}
            </button>
          )}
        </div>
      </header>

      <main id="landing-main" className="landing-main" tabIndex={-1}>
        <section id="landing-top" className="landing-hero" aria-labelledby="landing-title">
          <div className="landing-hero-text">
            <a className="landing-pill" href="#landing-connect">
              <span className="landing-pill-tag">MCP</span>
              {t('landing.hero.pill')}
              <Icon name="chevron" size={14} />
            </a>
            <h1 id="landing-title">
              <span>{t('landing.hero.title1')}</span>{' '}
              <span className="landing-accent">{t('landing.hero.title2')}</span>
            </h1>
            <p className="landing-lede">
              {tx('landing.hero.lede', {
                brand: BRAND,
                blank: <span className="landing-blank">{t('landing.hero.blankWord')}</span>,
              })}
            </p>
            {signInButtons(true)}
            <p className="landing-works">{t('landing.hero.works')}</p>
          </div>
          <PromptDemo copy={copy} />
        </section>

        <section className="landing-strip" aria-label={t('landing.strip.label')}>
          <span>{t('landing.strip.lead')}</span>
          <ul>
            <li>Claude</li>
            <li>Claude Code</li>
            <li>ChatGPT</li>
            <li>{t('landing.strip.anyClient')}</li>
          </ul>
        </section>

        {section(
          'how',
          t('landing.nav.how'),
          t('landing.how.title'),
          t('landing.how.intro'),
          <ol className="landing-steps">
            <li>
              <h3>{t('landing.how.write.title')}</h3>
              <p>
                {tx('landing.how.write.body', {
                  example: <span className="landing-blank">{t('landing.how.write.example')}</span>,
                })}
              </p>
            </li>
            <li>
              <h3>{t('landing.how.connect.title')}</h3>
              <p>{t('landing.how.connect.body')}</p>
            </li>
            <li>
              <h3>{t('landing.how.run.title')}</h3>
              <p>{t('landing.how.run.body')}</p>
            </li>
          </ol>,
        )}

        {section(
          'features',
          t('landing.nav.features'),
          t('landing.features.title'),
          null,
          <ul className="landing-features">
            <Feature icon="prompt" title={t('landing.features.prompts.title')}>
              {t('landing.features.prompts.body')}
            </Feature>
            <Feature icon="skill" title={t('landing.features.skills.title')}>
              {t('landing.features.skills.body')}
            </Feature>
            <Feature icon="link" title={t('landing.features.notes.title')}>
              {t('landing.features.notes.body')}
            </Feature>
            <Feature icon="paperclip" title={t('landing.features.files.title')}>
              {t('landing.features.files.body')}
            </Feature>
            <Feature icon="download" title={t('landing.features.offline.title')}>
              {t('landing.features.offline.body')}
            </Feature>
            <Feature icon="share" title={t('landing.features.shared.title')}>
              {t('landing.features.shared.body')}
            </Feature>
            <Feature icon="check" title={t('landing.features.safe.title')}>
              {t('landing.features.safe.body')}
            </Feature>
            <Feature icon="folder" title={t('landing.features.export.title')}>
              {t('landing.features.export.body')}
            </Feature>
          </ul>,
        )}

        {section(
          'connect',
          t('landing.nav.connect'),
          t('landing.connect.title'),
          t('landing.connect.intro'),
          <>
            <div className="landing-connect-main">
              {mcp ? (
                <div className="landing-copy-fields">
                  {copyField(
                    'url',
                    t('landing.connect.serverUrl'),
                    mcp.url,
                    t('landing.connect.copyUrl'),
                  )}
                  {copyField(
                    'clientId',
                    t('landing.connect.clientId'),
                    mcp.clientId,
                    t('landing.connect.copyClientId'),
                  )}
                  <p className="field-hint">{t('landing.connect.publicId')}</p>
                </div>
              ) : (
                <p className="landing-note">
                  {tx('landing.connect.afterSignIn', {
                    settings: <strong>{t('landing.connect.settingsPath')}</strong>,
                  })}
                </p>
              )}
              {status && !status.ok && (
                <p className="field-error" role="alert">
                  {t('landing.connect.copyFailed')}
                </p>
              )}

              <ClientTabs
                label={t('landing.connect.tabs')}
                tabs={[
                  {
                    id: 'claude',
                    label: 'Claude',
                    title: t('landing.connect.claude.title'),
                    body: (
                      <ol className="landing-list">
                        <li>{t('landing.connect.claude.step1', { brand: BRAND, url: urlWord })}</li>
                        <li>{t('landing.connect.claude.step2', { id: idWord })}</li>
                        <li>{t('landing.connect.claude.step3')}</li>
                        <li>{t('landing.connect.claude.step4')}</li>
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
                          t('landing.connect.copyCommand'),
                        )}
                        <p className="landing-note">
                          {tx('landing.connect.code.run', {
                            mcp: mcpCommand,
                            auth: <code>claude mcp auth assistant</code>,
                          })}
                        </p>
                      </>
                    ) : (
                      <p className="landing-note">
                        {tx('landing.connect.code.later', { mcp: mcpCommand })}
                      </p>
                    ),
                  },
                  {
                    id: 'chatgpt',
                    label: 'ChatGPT',
                    title: 'ChatGPT',
                    body: (
                      <ol className="landing-list">
                        <li>{t('landing.connect.chatgpt.step1')}</li>
                        <li>
                          {t('landing.connect.chatgpt.step2', { brand: BRAND, url: urlWord })}
                        </li>
                        <li>{t('landing.connect.chatgpt.step3', { id: idWord })}</li>
                      </ol>
                    ),
                  },
                  {
                    id: 'other',
                    label: t('landing.connect.other.label'),
                    title: t('landing.connect.other.title'),
                    body: (
                      <p className="landing-note">
                        {t('landing.connect.other.body', { url: urlWord, id: idWord })}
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
                <h3>{t('landing.connect.approve.title')}</h3>
                <p>
                  {tx('landing.connect.approve.body', {
                    path: <strong>{t('landing.connect.approve.path')}</strong>,
                  })}
                </p>
              </div>
              <div className="landing-callout">
                <h3>{t('landing.connect.can.title')}</h3>
                <div className="landing-can">
                  <ul>
                    <li>{t('landing.connect.can.search')}</li>
                    <li>{t('landing.connect.can.read')}</li>
                    <li>{t('landing.connect.can.create')}</li>
                    <li>{t('landing.connect.can.update')}</li>
                  </ul>
                  <ul className="landing-cannot">
                    <li>{t('landing.connect.cannot.delete')}</li>
                    <li>{t('landing.connect.cannot.share')}</li>
                  </ul>
                </div>
                <p className="landing-small">{t('landing.connect.can.revoke')}</p>
              </div>
            </aside>
          </>,
        )}

        {section(
          'ask',
          t('landing.ask.label'),
          t('landing.ask.title'),
          t('landing.ask.intro'),
          <ul className="landing-asks">
            {ASKS.map((key) => (
              <li key={key}>
                <span className="landing-ask-bubble">{t(key)}</span>
              </li>
            ))}
          </ul>,
        )}

        {section(
          'faq',
          t('landing.nav.faq'),
          t('landing.faq.title'),
          t('landing.faq.intro'),
          <div className="landing-faq">
            <Question title={t('landing.faq.start.q')} open>
              <ol className="landing-list">
                <li>
                  {tx('landing.faq.start.signIn', {
                    strong: <strong>{t('landing.signIn')}</strong>,
                  })}
                </li>
                <li>
                  {tx('landing.faq.start.library', {
                    strong: <strong>{t('landing.faq.start.library.strong')}</strong>,
                    brand: BRAND,
                  })}
                </li>
                <li>
                  {tx('landing.faq.start.new', {
                    strong: <strong>{t('landing.faq.start.new.strong')}</strong>,
                  })}
                </li>
              </ol>
            </Question>
            <Question title={t('landing.faq.diff.q')}>
              <p>
                {tx('landing.faq.diff.prompt', {
                  prompt: <strong>{t('landing.faq.diff.promptWord')}</strong>,
                  ph: t('landing.faq.diff.placeholders'),
                })}
              </p>
              <p>
                {tx('landing.faq.diff.skill', {
                  skill: <strong>{t('landing.faq.diff.skillWord')}</strong>,
                  brand: BRAND,
                })}
              </p>
            </Question>
            <Question title={t('landing.faq.daily.q')}>
              <ul className="landing-list">
                <li>{t('landing.faq.daily.folders')}</li>
                <li>{t('landing.faq.daily.today')}</li>
                <li>{t('landing.faq.daily.attach')}</li>
                <li>{t('landing.faq.daily.trash')}</li>
              </ul>
            </Question>
            <Question title={t('landing.faq.blocked.q')}>
              <p>{t('landing.faq.blocked.a', { brand: BRAND })}</p>
            </Question>
            <Question title={t('landing.faq.approve.q')}>
              <p>{t('landing.faq.approve.a')}</p>
            </Question>
            <Question title={t('landing.faq.delete.q')}>
              <p>{t('landing.faq.delete.a')}</p>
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
            <h2 id="landing-cta-title">{t('landing.cta.title')}</h2>
            <p>{t('landing.cta.body')}</p>
          </div>
          {signInButtons(true)}
        </div>
      </section>

      <footer className="landing-footer">
        <span className="landing-brand">
          <BrandMark size={18} />
          <span>{BRAND}</span>
        </span>
        <p>{t('landing.footer.text')}</p>
        <nav aria-label={t('landing.footer.label')}>
          <a href="#landing-how">{t('landing.nav.how')}</a>
          <a href="#landing-connect">{t('landing.nav.connect')}</a>
          <a href="#landing-faq">{t('landing.nav.faq')}</a>
        </nav>
      </footer>
    </div>
  );
}

/** The example requests in "What to ask", in order. */
const ASKS = [
  'landing.ask.list',
  'landing.ask.run',
  'landing.ask.skill',
  'landing.ask.save',
  'landing.ask.today',
  'landing.ask.tasks',
] as const satisfies readonly MessageKey[];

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
function ClientTabs({ label, tabs }: { label: string; tabs: ClientTab[] }) {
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
      <div className="landing-tablist" role="tablist" aria-label={label}>
        {tabs.map((tab, i) => (
          <button
            key={tab.id}
            ref={(el) => {
              refs.current[tab.id] = el;
            }}
            type="button"
            role="tab"
            id={`${base}-tab-${tab.id}`}
            aria-controls={`${base}-panel-${tab.id}`}
            aria-selected={active === tab.id}
            tabIndex={active === tab.id ? 0 : -1}
            onClick={() => setActive(tab.id)}
            onKeyDown={(e) => onKey(e, i)}
          >
            {tab.label}
          </button>
        ))}
      </div>
      {tabs.map((tab) => (
        <div
          key={tab.id}
          role="tabpanel"
          id={`${base}-panel-${tab.id}`}
          aria-labelledby={`${base}-tab-${tab.id}`}
          className="landing-tabpanel"
          hidden={active !== tab.id}
        >
          <h3>{tab.title}</h3>
          {tab.body}
        </div>
      ))}
    </div>
  );
}

const DEMO_FIELDS = ['role', 'company'] as const;
type DemoField = (typeof DEMO_FIELDS)[number];

/** A blank's name as the demo shows it ("role"; "cargo" in Portuguese). */
const fieldName = (k: DemoField) => t(`landing.demo.field.${k}`);

/** The prompt the hero demo fills in, as the Prompts page would. */
export function fillDemo(values: Record<DemoField, string>): string {
  const v = (k: DemoField) => values[k].trim() || `{{${fieldName(k)}}}`;
  return t('landing.demo.text', { role: v('role'), company: v('company'), file: 'house-style.md' });
}

/**
 * A working copy of the "Use this prompt" panel: the blanks stay highlighted until filled, and
 * "Copy prompt" copies the result, as in the app.
 */
function PromptDemo({ copy }: { copy: (text: string) => Promise<boolean> }) {
  const { tx } = useT();
  const base = useId();
  const [values, setValues] = useState<Record<DemoField, string>>({ role: '', company: '' });
  const [copied, setCopied] = useState<boolean | undefined>(undefined);
  const filled = DEMO_FIELDS.filter((f) => values[f].trim()).length;

  const blank = (k: DemoField) => {
    const v = values[k].trim();
    return v ? (
      <span className="demo-filled">{v}</span>
    ) : (
      <span className="landing-blank">{`{{${fieldName(k)}}}`}</span>
    );
  };

  return (
    <figure className="landing-demo" aria-labelledby={`${base}-cap`}>
      <div className="demo-sheet">
        <div className="demo-head">
          <Icon name="prompt" size={18} />
          <span className="demo-title">{t('landing.demo.title')}</span>
          <small>Prompts</small>
        </div>
        <fieldset className="demo-panel">
          <legend>
            {t('landing.demo.use')}{' '}
            <small>{t('landing.demo.filled', { filled, total: DEMO_FIELDS.length })}</small>
          </legend>
          {DEMO_FIELDS.map((f) => (
            <label key={f} className="demo-field">
              <span>{fieldName(f)}</span>
              <input
                value={values[f]}
                placeholder={t('landing.demo.example', { example: t(`landing.demo.example.${f}`) })}
                spellCheck={false}
                onChange={(e) => {
                  setCopied(undefined);
                  setValues((cur) => ({ ...cur, [f]: e.target.value }));
                }}
              />
            </label>
          ))}
        </fieldset>
        <p className="demo-text" aria-live="polite">
          {tx('landing.demo.text', {
            role: blank('role'),
            company: blank('company'),
            file: <span className="demo-file">house-style.md</span>,
          })}
        </p>
        <div className="demo-actions">
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void copy(fillDemo(values)).then(setCopied)}
          >
            <Icon name="copy" size={14} />
            {copied ? t('common.copied') : t('landing.demo.copy')}
          </button>
          <span className="demo-ask">
            {tx('landing.demo.ask', { q: <q>{t('landing.demo.askName')}</q> })}
          </span>
        </div>
      </div>
      <figcaption id={`${base}-cap`}>{t('landing.demo.caption')}</figcaption>
    </figure>
  );
}

/**
 * "Use this prompt": shown above a note in the Prompts folder. One field per `{{placeholder}}`,
 * the files it embeds, and three ways out: Copy (text; files named), Open in Claude (claude.ai
 * with the text filled in) and Share (the system share sheet with the text and the files
 * themselves, e.g. into the Claude app on Android).
 */
import {
  type FileMeta,
  fillPrompt,
  promptArgs,
  promptFileNames,
  promptText,
  resolveEmbed,
} from '@notes/core';
import { useId, useMemo, useState } from 'react';
import { useT } from '../i18n';
import type { Toast } from '../ui/Toasts';

export type PromptFile = FileMeta;

export type PromptDeps = {
  clipboard?: { writeText: (text: string) => Promise<void> };
  share?: (data: ShareData) => Promise<void>;
  canShare?: (data: ShareData) => boolean;
  open: (url: string) => void;
  now: () => Date;
};

/** claude.ai/new?q= is cut by browsers and proxies past this; longer prompts are copied. */
export const MAX_CLAUDE_URL_TEXT = 6000;

export function claudeUrl(text: string): string {
  return `https://claude.ai/new?q=${encodeURIComponent(text)}`;
}

export function browserPromptDeps(): PromptDeps {
  const nav = globalThis.navigator;
  return {
    clipboard: nav?.clipboard,
    share: typeof nav?.share === 'function' ? (d) => nav.share(d) : undefined,
    canShare: typeof nav?.canShare === 'function' ? (d) => nav.canShare(d) : undefined,
    open: (url) => window.open(url, '_blank', 'noopener'),
    now: () => new Date(),
  };
}

type Props = {
  title: string;
  /** The note's whole text (frontmatter included); the panel follows edits. */
  body: string;
  /** The note's folder: embeds resolve from it, like in the editor. */
  noteFolder: string;
  files: readonly PromptFile[];
  asFile: (file: PromptFile) => Promise<File>;
  notify: (t: Toast) => void;
  deps?: PromptDeps;
};

export function PromptPanel({ title, body, noteFolder, files, asFile, notify, deps }: Props) {
  const { t, tn } = useT();
  const d = deps ?? browserPromptDeps();
  const id = useId();
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const text = useMemo(() => promptText(body), [body]);
  const args = useMemo(() => promptArgs(text), [text]);
  const attached = useMemo(
    () =>
      promptFileNames(text).map((name) => ({ name, file: resolveEmbed(name, noteFolder, files) })),
    [text, noteFolder, files],
  );
  const ready = attached.flatMap((a) => (a.file ? [a.file] : []));
  const filled = args.filter((a) => values[a]?.trim()).length;

  const output = () =>
    fillPrompt(text, values, {
      now: d.now(),
      title,
      embed: (name) => t('dialogs.promptPanel.attachedFile', { name }),
    });

  const attachHint = ready.length ? tn('dialogs.promptPanel.attachHint', ready.length) : '';

  async function copy(): Promise<boolean> {
    if (!d.clipboard) {
      notify({
        text: t('dialogs.promptPanel.cantCopy'),
        severity: 'error',
      });
      return false;
    }
    try {
      await d.clipboard.writeText(output());
      return true;
    } catch {
      notify({ text: t('dialogs.promptPanel.copyFailed'), severity: 'error' });
      return false;
    }
  }

  async function onCopy() {
    if (await copy())
      notify({ text: t('dialogs.promptPanel.copied', { hint: attachHint }), severity: 'success' });
  }

  async function onOpen() {
    const out = output();
    if (out.length > MAX_CLAUDE_URL_TEXT) {
      if (await copy()) {
        notify({
          text: t('dialogs.promptPanel.tooLong', { hint: attachHint }),
        });
      }
      d.open('https://claude.ai/new');
      return;
    }
    d.open(claudeUrl(out));
    if (ready.length) notify({ text: t('dialogs.promptPanel.opened', { hint: attachHint }) });
  }

  async function onShare() {
    if (!d.share) return;
    setBusy(true);
    let data: ShareData = { title, text: output() };
    try {
      if (ready.length) {
        const withFiles = { ...data, files: await Promise.all(ready.map(asFile)) };
        if (d.canShare?.(withFiles)) data = withFiles;
        else notify({ text: t('dialogs.promptPanel.noFileShare', { hint: attachHint }) });
      }
      await d.share(data);
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return;
      if (e instanceof DOMException && e.name === 'NotAllowedError') {
        notify({
          text: t('dialogs.promptPanel.filesReady'),
          action: { label: t('dialogs.promptPanel.share'), run: () => void onShare() },
        });
        return;
      }
      notify({ text: t('dialogs.promptPanel.shareFailed'), severity: 'error' });
    } finally {
      setBusy(false);
    }
  }

  const summary = [
    args.length
      ? t('dialogs.promptPanel.filled', { filled, total: args.length })
      : t('dialogs.promptPanel.noFields'),
    attached.length ? tn('dialogs.prompts.files', attached.length) : '',
  ]
    .filter(Boolean)
    .join(', ');

  return (
    <details className="prompt-panel" open>
      <summary>
        <span className="prompt-panel-title">{t('dialogs.promptPanel.use')}</span>
        <span className="prompt-panel-summary">{summary}</span>
      </summary>
      {args.length > 0 && (
        <div className="prompt-fields">
          {args.map((a) => (
            <label key={a} className="prompt-field">
              <span>{a}</span>
              <textarea
                rows={1}
                value={values[a] ?? ''}
                onChange={(e) => setValues((v) => ({ ...v, [a]: e.target.value }))}
                aria-describedby={`${id}-hint`}
              />
            </label>
          ))}
          <p id={`${id}-hint`} className="prompt-hint">
            {t('dialogs.promptPanel.emptyHint', { code: '{{name}}' })}
          </p>
        </div>
      )}
      {attached.length > 0 && (
        <ul className="prompt-files" aria-label={t('dialogs.promptPanel.attached')}>
          {attached.map((a) => (
            <li key={a.name} className={a.file ? undefined : 'missing'}>
              {a.name}
              {!a.file && <span className="sr-only">{t('dialogs.promptPanel.notInLibrary')}</span>}
            </li>
          ))}
        </ul>
      )}
      <div className="prompt-actions">
        <button type="button" className="btn btn-primary" onClick={() => void onCopy()}>
          {t('dialogs.promptPanel.copy')}
        </button>
        <button type="button" className="btn" onClick={() => void onOpen()}>
          {t('dialogs.promptPanel.open')}
        </button>
        {d.share && (
          <button type="button" className="btn" disabled={busy} onClick={() => void onShare()}>
            {busy ? t('dialogs.promptPanel.preparing') : t('dialogs.promptPanel.shareMenu')}
          </button>
        )}
      </div>
    </details>
  );
}

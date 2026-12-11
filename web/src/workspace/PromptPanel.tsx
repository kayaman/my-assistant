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
      embed: (name) => `(attached file: ${name})`,
    });

  const attachHint = ready.length
    ? ` Attach ${ready.length === 1 ? 'its file' : `its ${ready.length} files`} yourself.`
    : '';

  async function copy(): Promise<boolean> {
    if (!d.clipboard) {
      notify({
        text: 'This browser can’t copy. Select the text in the note instead.',
        severity: 'error',
      });
      return false;
    }
    try {
      await d.clipboard.writeText(output());
      return true;
    } catch {
      notify({ text: 'Couldn’t copy the prompt.', severity: 'error' });
      return false;
    }
  }

  async function onCopy() {
    if (await copy()) notify({ text: `Prompt copied.${attachHint}`, severity: 'success' });
  }

  async function onOpen() {
    const out = output();
    if (out.length > MAX_CLAUDE_URL_TEXT) {
      if (await copy()) {
        notify({
          text: `Too long to open directly: prompt copied, paste it in Claude.${attachHint}`,
        });
      }
      d.open('https://claude.ai/new');
      return;
    }
    d.open(claudeUrl(out));
    if (ready.length) notify({ text: `Opened in Claude.${attachHint}` });
  }

  async function onShare() {
    if (!d.share) return;
    setBusy(true);
    let data: ShareData = { title, text: output() };
    try {
      if (ready.length) {
        const withFiles = { ...data, files: await Promise.all(ready.map(asFile)) };
        if (d.canShare?.(withFiles)) data = withFiles;
        else notify({ text: `This device can’t share files: sharing the text only.${attachHint}` });
      }
      await d.share(data);
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return;
      if (e instanceof DOMException && e.name === 'NotAllowedError') {
        notify({ text: 'Files are ready.', action: { label: 'Share', run: () => void onShare() } });
        return;
      }
      notify({ text: 'Couldn’t share the prompt.', severity: 'error' });
    } finally {
      setBusy(false);
    }
  }

  const summary = [
    args.length ? `${filled} of ${args.length} filled` : 'no fields',
    attached.length ? `${attached.length} ${attached.length === 1 ? 'file' : 'files'}` : '',
  ]
    .filter(Boolean)
    .join(', ');

  return (
    <details className="prompt-panel" open>
      <summary>
        <span className="prompt-panel-title">Use this prompt</span>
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
            Empty fields stay as {'{{name}}'} in the prompt.
          </p>
        </div>
      )}
      {attached.length > 0 && (
        <ul className="prompt-files" aria-label="Attached files">
          {attached.map((a) => (
            <li key={a.name} className={a.file ? undefined : 'missing'}>
              {a.name}
              {!a.file && <span className="sr-only"> (not in this library)</span>}
            </li>
          ))}
        </ul>
      )}
      <div className="prompt-actions">
        <button type="button" className="btn btn-primary" onClick={() => void onCopy()}>
          Copy prompt
        </button>
        <button type="button" className="btn" onClick={() => void onOpen()}>
          Open in Claude
        </button>
        {d.share && (
          <button type="button" className="btn" disabled={busy} onClick={() => void onShare()}>
            {busy ? 'Preparing…' : 'Share…'}
          </button>
        )}
      </div>
    </details>
  );
}

/**
 * M9 share out (Web Share API, clipboard fallback) and share in (the PWA share target:
 * GET /share?title=&text=&url= saves an Inbox note).
 */
import { roleAtLeast, type VaultSummary } from '@notes/core';

export type ShareDeps = {
  share?: (data: ShareData) => Promise<void>;
  clipboard?: { writeText: (text: string) => Promise<void> };
};
export type ShareOutcome = 'shared' | 'cancelled' | 'copied-link' | 'copied-text' | 'failed';

/** The public URL when the note is published, else its Markdown. */
export async function shareNote(
  note: { title: string; body: string; url?: string },
  deps: ShareDeps,
): Promise<ShareOutcome> {
  if (deps.share) {
    try {
      await deps.share(
        note.url ? { title: note.title, url: note.url } : { title: note.title, text: note.body },
      );
      return 'shared';
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return 'cancelled';
      // NotAllowedError, TypeError (data too long), …: fall back to copying.
    }
  }
  if (!deps.clipboard) return 'failed';
  try {
    await deps.clipboard.writeText(note.url ?? note.body);
    return note.url ? 'copied-link' : 'copied-text';
  } catch {
    return 'failed';
  }
}

/** The browser's share and clipboard, when present. */
export function browserShareDeps(): ShareDeps {
  const nav = globalThis.navigator;
  return {
    share: typeof nav?.share === 'function' ? (d) => nav.share(d) : undefined,
    clipboard: nav?.clipboard,
  };
}

export type SharedContent = { title: string; text: string; url: string };

export function parseShareParams(search: string): SharedContent {
  const q = new URLSearchParams(search);
  return { title: q.get('title') ?? '', text: q.get('text') ?? '', url: q.get('url') ?? '' };
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters can't be in a name
const UNSAFE = /[/\\:*?"<>|#^[\]\u0000-\u001f\u007f]/g;

/** A note name that is a valid path segment and a valid [[wikilink]] target. */
export function safeTitle(raw: string): string {
  return raw
    .replace(UNSAFE, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+/, '')
    .slice(0, 100)
    .trim();
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

/** Title and body of the note saved from shared content. */
export function sharedNote(c: SharedContent): { title: string; body: string } {
  const text = c.text.trim();
  const url = c.url.trim();
  const firstLine = text.split('\n')[0]?.slice(0, 60) ?? '';
  const title = safeTitle(c.title) || safeTitle(firstLine) || hostOf(url) || 'Shared note';
  const parts = [text, url && !text.includes(url) ? url : ''].filter(Boolean);
  return { title, body: parts.length ? `${parts.join('\n\n')}\n` : '' };
}

/** The vault to save into: the last one used if the user can edit it, else the first editable. */
export function defaultShareVault(
  vaults: readonly VaultSummary[],
  lastVaultId: string | undefined,
): string | undefined {
  const editable = vaults.filter((v) => roleAtLeast(v.role, 'editor'));
  return (editable.find((v) => v.id === lastVaultId) ?? editable[0])?.id;
}

export const LAST_VAULT_KEY = 'notes.lastVault';

type KV = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const RETURN_KEY = 'notes.shareReturn';
const isShareTarget = (p: string) => /^\/share(?:\/)?(?:\?|$)/.test(p);

/** Signing in goes through /callback; remember a pending share so it isn't lost. */
export function rememberShareReturn(session: KV, pathname: string, search: string): void {
  if (!isShareTarget(pathname)) return;
  try {
    session.setItem(RETURN_KEY, pathname + search);
  } catch {
    // the shared text is lost; nothing else breaks
  }
}

/** The /share URL to go back to after sign-in, once; only ever a same-origin /share path. */
export function takeShareReturn(session: KV): string | undefined {
  try {
    const v = session.getItem(RETURN_KEY);
    session.removeItem(RETURN_KEY);
    return v && isShareTarget(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

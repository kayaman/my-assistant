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

export type FileShareDeps = {
  share?: (data: ShareData) => Promise<void>;
  canShare?: (data: ShareData) => boolean;
};
/** 'needs-tap': the browser wants a fresh tap (fetching the file took too long). */
export type FileShareOutcome = 'shared' | 'cancelled' | 'needs-tap' | 'unsupported' | 'failed';

const probe = () => new File([''], 'x.txt', { type: 'text/plain' });

/** The browser can share files (Android Chrome, Safari; not most desktop browsers). */
export function canShareFiles(deps: FileShareDeps): boolean {
  try {
    return !!deps.share && !!deps.canShare?.({ files: [probe()] });
  } catch {
    return false;
  }
}

/** Share an attachment itself, through the system share sheet. */
export async function shareFile(file: File, deps: FileShareDeps): Promise<FileShareOutcome> {
  const data: ShareData = { files: [file], title: file.name };
  if (!deps.share || !deps.canShare?.(data)) return 'unsupported';
  try {
    await deps.share(data);
    return 'shared';
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') return 'cancelled';
    if (e instanceof DOMException && e.name === 'NotAllowedError') return 'needs-tap';
    return 'failed';
  }
}

export function browserFileShareDeps(): FileShareDeps {
  const nav = globalThis.navigator;
  return {
    share: typeof nav?.share === 'function' ? (d) => nav.share(d) : undefined,
    canShare: typeof nav?.canShare === 'function' ? (d) => nav.canShare(d) : undefined,
  };
}

export type SharedContent = {
  title: string;
  text: string;
  url: string;
  /** The id the service worker kept shared files under (src/sharedFiles.ts). */
  files?: string;
  /** The service worker couldn't take the share in. */
  error?: boolean;
};

export function parseShareParams(search: string): SharedContent {
  const q = new URLSearchParams(search);
  const files = q.get('files');
  return {
    title: q.get('title') ?? '',
    text: q.get('text') ?? '',
    url: q.get('url') ?? '',
    ...(files ? { files } : {}),
    ...(q.get('error') ? { error: true } : {}),
  };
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
export function sharedNote(
  c: SharedContent,
  fileNames: readonly string[] = [],
): { title: string; body: string } {
  const text = c.text.trim();
  const url = c.url.trim();
  const firstLine = text.split('\n')[0]?.slice(0, 60) ?? '';
  const firstFile = (fileNames[0] ?? '').replace(/\.[^.]+$/, '');
  const title =
    safeTitle(c.title) ||
    safeTitle(firstLine) ||
    hostOf(url) ||
    safeTitle(firstFile) ||
    'Shared note';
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

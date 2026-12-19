/**
 * M13: link hover previews (mouse) and peeks (touch) for the editor, as one hook: the editor
 * extension, the React overlay (card or sheet) and the rules between them (the 150 ms grace
 * to move into the card, Esc, loading the text local-first).
 */
import type { Extension } from '@codemirror/state';
import type { NoteMeta } from '@notes/core';
import { previewExcerpt } from '@notes/core';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  type LinkPreviewHost,
  type LinkPreviewHostRef,
  linkPreview,
  type PreviewRequest,
} from '../editor/linkPreview';
import { t } from '../i18n';
import { parseWikilink } from '../links';
import { LinkPreviewCard, PREVIEW_CHARS, type PreviewContent } from './LinkPreviewCard';
import { PeekSheet } from './PeekSheet';

/** How long the card waits for the mouse to move from the link into it. */
export const LEAVE_GRACE = 150;
/** Read at use time, so it follows the language. */
export const notOfflineText = (): string => t('workspace.preview.notOffline');

/**
 * A note's text for a preview: the copy on this device first (works offline), else the API.
 * `readLocal` resolves undefined when the note isn't kept locally.
 */
export async function loadPreviewBody(
  id: string,
  src: {
    readLocal?: (id: string) => Promise<string | undefined>;
    fetchRemote?: (id: string) => Promise<string>;
    offline?: boolean;
  },
): Promise<string> {
  const local = await src.readLocal?.(id).catch(() => undefined);
  if (local !== undefined) return local;
  if (src.offline || !src.fetchRemote) throw new Error(notOfflineText());
  return src.fetchRemote(id);
}

export type LinkInteractionOptions = {
  resolve: (raw: string) => NoteMeta | undefined;
  /** The note's text, local first (see `loadPreviewBody`). */
  loadBody: (id: string) => Promise<string>;
  /** The column number following a link from the active column opens as. */
  nextColumn?: () => number | undefined;
  /** Follow the link (the peek's "Open as N"); creates a missing note, like a click. */
  follow: (raw: string) => void;
  /** "Open beside": the note as a new last column. Without it, the button is hidden. */
  openBeside?: (raw: string) => void;
};

type Shown = { via: 'card' | 'peek'; req: PreviewRequest; content: PreviewContent };

export function useLinkInteractions(opts: LinkInteractionOptions): {
  extensions: Extension[];
  overlay: ReactNode;
  host: LinkPreviewHostRef;
} {
  const latest = useRef(opts);
  latest.current = opts;
  const [shown, setShown] = useState<Shown>();
  const leaveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const cache = useRef(new Map<string, string>());
  const seq = useRef(0);

  const hide = useCallback(() => {
    clearTimeout(leaveTimer.current);
    seq.current++;
    setShown(undefined);
  }, []);

  const open = useCallback((via: Shown['via'], req: PreviewRequest) => {
    clearTimeout(leaveTimer.current);
    const n = ++seq.current;
    const meta = latest.current.resolve(req.raw);
    if (!meta) {
      const { target } = parseWikilink(req.raw);
      setShown({ via, req, content: { kind: 'missing', name: target } });
      return;
    }
    const key = `${meta.id}@${meta.version}`;
    const cached = cache.current.get(key);
    setShown({ via, req, content: { kind: 'note', title: meta.title, excerpt: cached } });
    if (cached !== undefined) return;
    latest.current
      .loadBody(meta.id)
      .then((body) => {
        const excerpt = previewExcerpt(body, PREVIEW_CHARS);
        cache.current.set(key, excerpt);
        if (seq.current === n) {
          setShown({ via, req, content: { kind: 'note', title: meta.title, excerpt } });
        }
      })
      .catch((e: unknown) => {
        if (seq.current !== n) return;
        const error = e instanceof Error && e.message ? e.message : notOfflineText();
        setShown({ via, req, content: { kind: 'note', title: meta.title, error } });
      });
  }, []);

  const host = useRef<LinkPreviewHost | undefined>(undefined);
  host.current = {
    show: (req) => open('card', req),
    peek: (req) => open('peek', req),
    hide: () => {
      // The peek sheet is modal: it closes itself (Esc, backdrop, its buttons).
      setShown((s) => (s?.via === 'peek' ? s : undefined));
    },
    leave: () => {
      clearTimeout(leaveTimer.current);
      leaveTimer.current = setTimeout(() => {
        setShown((s) => (s?.via === 'card' ? undefined : s));
      }, LEAVE_GRACE);
    },
  };
  const extensions = useMemo(() => [linkPreview(host)], []);

  // Esc closes the card wherever the focus is.
  const cardOpen = shown?.via === 'card';
  useEffect(() => {
    if (!cardOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') hide();
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [cardOpen, hide]);
  useEffect(() => () => clearTimeout(leaveTimer.current), []);

  let overlay: ReactNode = null;
  if (shown) {
    const raw = shown.req.raw;
    const column = opts.nextColumn?.();
    overlay =
      shown.via === 'card' ? (
        <LinkPreviewCard
          anchor={shown.req.anchor}
          content={shown.content}
          column={column}
          onOpenBeside={
            opts.openBeside
              ? () => {
                  hide();
                  latest.current.openBeside?.(raw);
                }
              : undefined
          }
          onPointerEnter={() => clearTimeout(leaveTimer.current)}
          onPointerLeave={() => host.current?.leave()}
        />
      ) : (
        <PeekSheet
          content={shown.content}
          column={column}
          onClose={hide}
          onFollow={() => latest.current.follow(raw)}
        />
      );
  }
  return { extensions, overlay, host };
}

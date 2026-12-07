import type { NoteMeta, SearchHit } from '@notes/core';
import { fuzzyFilter } from '../fuzzy';

/** 'title': Ctrl/⌘-K, title matches then "In notes". 'fulltext': Ctrl/⌘-Shift-F, text only. */
export type PaletteMode = 'title' | 'fulltext';

export const SEARCH_DEBOUNCE_MS = 250;
/** Title matches shown above "In notes" once a query is typed. */
export const TITLE_LIMIT = 10;

/**
 * What the palette lists: instant fuzzy title matches from the tree, then the server's
 * full-text hits minus the notes already listed. Hits use the tree's metadata when it has the
 * note, since the index can lag behind a rename.
 */
export function mergeResults(
  mode: PaletteMode,
  query: string,
  notes: readonly NoteMeta[],
  serverHits: readonly SearchHit[],
): { titles: NoteMeta[]; hits: SearchHit[] } {
  const q = query.trim();
  const titles = mode === 'fulltext' ? [] : fuzzyFilter(q, notes).slice(0, q ? TITLE_LIMIT : 50);
  const shown = new Set(titles.map((n) => n.id));
  const byId = new Map(notes.map((n) => [n.id, n]));
  const hits = q
    ? serverHits
        .filter((h) => !shown.has(h.note.id))
        .map((h) => {
          const fresh = byId.get(h.note.id);
          return fresh ? { ...h, note: fresh } : h;
        })
    : [];
  return { titles, hits };
}

export type SearchState<T> =
  | { status: 'idle' }
  | { status: 'loading'; q: string }
  | { status: 'done'; q: string; result: T }
  | { status: 'error'; q: string; error: unknown };

/**
 * Debounced, cancel-on-supersede search: `set(q)` restarts a `delay` timer; when it fires, the
 * previous request is aborted and `run` starts. Only the latest query's outcome is reported.
 */
export function createDebouncedSearch<T>(opts: {
  delay?: number;
  run: (q: string, signal: AbortSignal) => Promise<T>;
  onState: (s: SearchState<T>) => void;
}) {
  const delay = opts.delay ?? SEARCH_DEBOUNCE_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inflight: AbortController | undefined;
  let current = '';

  const cancel = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    inflight?.abort();
    inflight = undefined;
  };

  return {
    set(raw: string) {
      const q = raw.trim();
      if (q === current && timer !== undefined) return;
      current = q;
      cancel();
      if (!q) {
        opts.onState({ status: 'idle' });
        return;
      }
      opts.onState({ status: 'loading', q });
      timer = setTimeout(() => {
        timer = undefined;
        const ctl = new AbortController();
        inflight = ctl;
        opts.run(q, ctl.signal).then(
          (result) => {
            if (!ctl.signal.aborted && q === current) opts.onState({ status: 'done', q, result });
          },
          (error) => {
            if (!ctl.signal.aborted && q === current) opts.onState({ status: 'error', q, error });
          },
        );
      }, delay);
    },
    dispose() {
      current = '';
      cancel();
    },
  };
}

/**
 * GET /api/vaults/{vaultId}/search. The vault's index is cached while the Lambda is warm and
 * revalidated against S3 (conditional GET on the ETag) at most every `searchCache.ttlMs`.
 *
 * Snippets come from the top hits' bodies, fetched at query time at each note's pinned S3
 * version, rather than from a body copy stored in the index: the index stays small (it is
 * downloaded on every cold start and after every change), and snippets show the note's current
 * text even when the index lags behind it.
 */
import type { SearchHit, SearchRes } from '@notes/core';
import { batchGet } from '../db/batch';
import { keys, noteObjectKey } from '../db/keys';
import { getBody } from '../db/s3';
import { HttpError } from '../http';
import { toMeta } from '../repo/notes';
import { mapLimit } from './build';
import { loadIndex, type SearchIndex } from './index';
import { enqueueRebuild } from './queue';
import { makeSnippet, plainText } from './text';

export const MAX_LIMIT = 50;
export const DEFAULT_LIMIT = 20;
const MAX_QUERY_CHARS = 500;

/** Tunables; tests swap `now`. */
export const searchCache = { ttlMs: 5_000, maxVaults: 32, now: () => Date.now() };

type Entry = { index: SearchIndex | null; etag?: string; checkedAt: number };
const cache = new Map<string, Entry>();

export function clearSearchCache(): void {
  cache.clear();
}

function remember(v: string, e: Entry) {
  cache.delete(v); // re-insert as most recent
  cache.set(v, e);
  while (cache.size > searchCache.maxVaults) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

/** The vault's index, or null when it has none (yet); a rebuild is requested in that case. */
async function indexFor(v: string): Promise<SearchIndex | null> {
  const now = searchCache.now();
  const hit = cache.get(v);
  if (hit && now - hit.checkedAt < searchCache.ttlMs) return hit.index;

  const res = await loadIndex(v, hit?.etag);
  if (res.kind === 'not_modified' && hit) {
    remember(v, { ...hit, checkedAt: now });
    return hit.index;
  }
  if (res.kind === 'ok') {
    remember(v, { index: res.index, etag: res.etag, checkedAt: now });
    return res.index;
  }
  if (res.kind === 'corrupt') console.error(`search index of ${v} unreadable`, res.error);
  await enqueueRebuild(v);
  remember(v, { index: null, checkedAt: now });
  return null;
}

export function parseSearchParams(qs: Record<string, string | undefined> | undefined): {
  q: string;
  limit: number;
} {
  const q = (qs?.q ?? '').trim();
  if (!q || q.length > MAX_QUERY_CHARS) throw new HttpError(400, 'invalid_query');
  const n = Number.parseInt(qs?.limit ?? '', 10);
  const limit = Number.isNaN(n) ? DEFAULT_LIMIT : Math.min(MAX_LIMIT, Math.max(1, n));
  return { q, limit };
}

export async function searchVault(
  v: string,
  q: string,
  limit: number,
  allowed?: ReadonlySet<string>,
): Promise<SearchRes> {
  const index = await indexFor(v);
  if (!index) return { hits: [] };
  const results = index.search(q, {
    boost: { title: 3, tags: 2 },
    prefix: true,
    fuzzy: (term) => (term.length >= 4 ? 0.2 : false),
    combineWith: 'AND',
  });
  // A few spares, in case some hits were deleted since they were indexed. A share-only
  // caller (allowed set) never sees hits outside it — filtered before any snippet read.
  const scoped = allowed ? results.filter((r) => allowed.has(String(r.id))) : results;
  const candidates = scoped.slice(0, limit + 10);
  if (!candidates.length) return { hits: [] };

  const items = await batchGet(candidates.map((r) => keys.note(v, String(r.id))));
  const byId = new Map(items.map((i) => [String(i.id), i]));
  const live = candidates
    .filter((r) => byId.has(String(r.id)))
    .slice(0, limit)
    .map((r) => ({ r, item: byId.get(String(r.id)) as Record<string, unknown> }));

  const hits = await mapLimit(live, 8, async ({ r, item }): Promise<SearchHit> => {
    let text = '';
    try {
      text = plainText(await getBody(noteObjectKey(v, String(item.id)), String(item.s3VersionId)));
    } catch (err) {
      console.warn(`search: no body for ${v}/${String(item.id)}`, err);
    }
    // The query's own terms first, highlighted as prefixes. r.terms (every document term a
    // prefix or fuzzy match expanded to; thousands for a one-letter query) only fill up the
    // remaining slots of findTerms' cap, so a fuzzy match ('maintenence') is still marked.
    const terms = [...r.queryTerms, ...r.terms];
    return { note: toMeta(item), ...makeSnippet(text, terms), score: r.score };
  });
  return { hits };
}

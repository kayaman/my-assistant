/**
 * One MiniSearch index per vault, stored as JSON in DATA_BUCKET at
 * vaults/{v}/search/index.json. Only the indexer (handlers/indexer.ts) writes it; the search
 * route reads it through a warm cache (search/query.ts).
 *
 * Stored fields are id, title, path and tags. Bodies are indexed but not stored: snippets are
 * built at query time from the top hits' bodies, so the index (re-read on every cold start and
 * after every change) stays small.
 */
import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import MiniSearch, { type Options } from 'minisearch';
import { BUCKET, s3 } from '../db/s3';
import { fold, plainText } from './text';

/** Bump when the fields or tokenization change: an index of another schema gets rebuilt. */
export const INDEX_SCHEMA = 1;

export const indexKey = (v: string) => `vaults/${v}/search/index.json`;

/** S3 object tag on index objects; a lifecycle rule expires their noncurrent versions. */
export const INDEX_TAG = 'kind=search-index';

export type IndexDoc = { id: string; title: string; path: string; tags: string[]; body: string };
export type SearchIndex = MiniSearch<IndexDoc>;

export const indexOptions: Options<IndexDoc> = {
  fields: ['title', 'tags', 'path', 'body'],
  storeFields: ['id', 'title', 'path', 'tags'],
  stringifyField: (value, field) =>
    field === 'tags' && Array.isArray(value) ? value.join(' ') : String(value ?? ''),
  // Same folding as snippets: 'Café' and 'cafe' are one term.
  processTerm: (term) => fold(term) || null,
  // The indexer vacuums explicitly before saving; a background vacuum would race the upload.
  autoVacuum: false,
};

export const newIndex = (): SearchIndex => new MiniSearch(indexOptions);

export function serializeIndex(ms: SearchIndex): string {
  return JSON.stringify({ schema: INDEX_SCHEMA, index: ms });
}

/** Throws when `json` is not an index of the current schema. */
export function parseIndex(json: string): SearchIndex {
  const parsed = JSON.parse(json) as { schema?: unknown; index?: unknown };
  if (parsed?.schema !== INDEX_SCHEMA || !parsed.index || typeof parsed.index !== 'object') {
    throw new Error(`search index schema ${String(parsed?.schema)} != ${INDEX_SCHEMA}`);
  }
  return MiniSearch.loadJS(parsed.index as never, indexOptions);
}

export function toDoc(
  item: { id: unknown; title: unknown; path: unknown; tags?: unknown },
  body: string,
): IndexDoc {
  return {
    id: String(item.id),
    title: String(item.title ?? ''),
    path: String(item.path ?? ''),
    tags: Array.isArray(item.tags) ? item.tags.map(String) : [],
    body: plainText(body),
  };
}

/** Insert or replace a document. */
export function upsertDoc(ms: SearchIndex, doc: IndexDoc): void {
  if (ms.has(doc.id)) ms.discard(doc.id);
  ms.add(doc);
}

export function discardDoc(ms: SearchIndex, id: string): void {
  if (ms.has(id)) ms.discard(id);
}

export type LoadedIndex =
  | { kind: 'ok'; index: SearchIndex; etag?: string }
  | { kind: 'not_modified' }
  | { kind: 'missing' }
  | { kind: 'corrupt'; error: unknown };

const status = (err: unknown) =>
  (err as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;

/**
 * Reads a vault's index. With `ifNoneMatch` (an ETag), an unchanged object answers
 * `not_modified` without a download. Errors other than missing/unparseable are thrown.
 */
export async function loadIndex(v: string, ifNoneMatch?: string): Promise<LoadedIndex> {
  let text: string;
  let etag: string | undefined;
  try {
    const res = await s3.send(
      new GetObjectCommand({ Bucket: BUCKET, Key: indexKey(v), IfNoneMatch: ifNoneMatch }),
    );
    text = res.Body ? await res.Body.transformToString('utf-8') : '';
    etag = res.ETag;
  } catch (err) {
    const name = (err as { name?: string })?.name;
    if (name === 'NotModified' || status(err) === 304) return { kind: 'not_modified' };
    if (name === 'NoSuchKey' || status(err) === 404) return { kind: 'missing' };
    throw err;
  }
  try {
    return { kind: 'ok', index: parseIndex(text), etag };
  } catch (error) {
    return { kind: 'corrupt', error };
  }
}

/** Vacuums discarded documents when worthwhile, then uploads the index. */
export async function saveIndex(v: string, ms: SearchIndex): Promise<void> {
  if (ms.dirtCount > 0 && (ms.dirtCount >= 20 || ms.dirtFactor >= 0.1)) {
    await ms.vacuum({ batchSize: 5000, batchWait: 0 });
  }
  await s3.send(
    new PutObjectCommand({
      Bucket: BUCKET,
      Key: indexKey(v),
      Body: serializeIndex(ms),
      ContentType: 'application/json; charset=utf-8',
      Tagging: INDEX_TAG,
    }),
  );
}

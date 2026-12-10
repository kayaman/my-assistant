/**
 * Share target, the page side: the files public/share-target-sw.js kept in Cache Storage for
 * a share, read back as File objects, and dropped once saved or cancelled.
 */
export const SHARE_CACHE = 'notes-share-inbox';
const prefix = (id: string) => `/__shared/${id}/`;

export async function readSharedFiles(
  id: string,
  store: CacheStorage | undefined = globalThis.caches,
): Promise<File[]> {
  if (!id || !store) return [];
  const cache = await store.open(SHARE_CACHE);
  const mine = (await cache.keys())
    .map((r) => ({ r, path: new URL(r.url).pathname }))
    .filter((k) => k.path.startsWith(prefix(id)))
    .sort(
      (a, b) => Number(a.path.slice(prefix(id).length)) - Number(b.path.slice(prefix(id).length)),
    );
  const files: File[] = [];
  for (const { r } of mine) {
    const res = await cache.match(r);
    if (!res) continue;
    const name = decodeURIComponent(res.headers.get('x-name') ?? 'file');
    const type = res.headers.get('content-type') ?? '';
    files.push(new File([await res.blob()], name, { type }));
  }
  return files;
}

export async function dropSharedFiles(
  id: string,
  store: CacheStorage | undefined = globalThis.caches,
): Promise<void> {
  if (!id || !store) return;
  const cache = await store.open(SHARE_CACHE);
  for (const r of await cache.keys()) {
    if (new URL(r.url).pathname.startsWith(prefix(id))) await cache.delete(r);
  }
}

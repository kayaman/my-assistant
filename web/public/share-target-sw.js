/*
 * Share target, the service worker side. Android hands what was shared to Notes as a POST
 * of multipart/form-data to /share. The site is static, so only the service worker can take
 * that POST in: it keeps any files in Cache Storage and sends the page on to
 * /share?title=&text=&url=&files=<id>, where src/sharedFiles.ts reads them back.
 *
 * Loaded by the generated worker through workbox importScripts (vite.config.ts), so its fetch
 * listener runs before Workbox's routes. Plain JS: it is served as is.
 */
const SHARE_CACHE = 'notes-share-inbox';
const DAY = 24 * 60 * 60 * 1000;

async function receiveShare(request) {
  const now = Date.now();
  const form = await request.formData();
  const q = new URLSearchParams();
  for (const key of ['title', 'text', 'url']) {
    const v = form.get(key);
    if (typeof v === 'string' && v) q.set(key, v);
  }
  const files = form.getAll('files').filter((f) => typeof f !== 'string' && f.size > 0);
  if (files.length) {
    const cache = await caches.open(SHARE_CACHE);
    // Shares that were never saved or cancelled (the tab was closed): gone after a day.
    for (const req of await cache.keys()) {
      const res = await cache.match(req);
      const at = Number(res?.headers.get('x-shared-at'));
      if (!at || now - at > DAY) await cache.delete(req);
    }
    const id = now.toString(36) + Math.random().toString(36).slice(2, 8);
    await Promise.all(
      files.map((f, i) =>
        cache.put(
          `/__shared/${id}/${i}`,
          new Response(f, {
            headers: {
              'content-type': f.type || 'application/octet-stream',
              'x-name': encodeURIComponent(f.name || `file ${i + 1}`),
              'x-shared-at': String(now),
            },
          }),
        ),
      ),
    );
    q.set('files', id);
  }
  const query = q.toString();
  return Response.redirect(
    new URL(`/share${query ? `?${query}` : ''}`, self.location.origin).href,
    303,
  );
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'POST') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname !== '/share') return;
  event.respondWith(
    receiveShare(request).catch(() =>
      Response.redirect(new URL('/share?error=1', self.location.origin).href, 303),
    ),
  );
});

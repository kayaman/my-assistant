import type { FileUrlRes } from '@notes/core';

type Entry = { url: string; until: number } | { pending: Promise<string> };

/**
 * Presigned GET URLs per file id, reused until `expiresAt` minus a safety margin so an <img>
 * never gets a URL that expires while it loads. Concurrent callers share one request; a
 * failed request is not cached.
 */
export class UrlCache {
  private entries = new Map<string, Entry>();
  private readonly now: () => number;
  private readonly marginMs: number;

  constructor(
    private readonly fetchUrl: (fileId: string) => Promise<FileUrlRes>,
    opts: { now?: () => number; marginMs?: number } = {},
  ) {
    this.now = opts.now ?? Date.now;
    this.marginMs = opts.marginMs ?? 30_000;
  }

  get(fileId: string): Promise<string> {
    const e = this.entries.get(fileId);
    if (e && 'pending' in e) return e.pending;
    if (e && e.until > this.now()) return Promise.resolve(e.url);
    const pending = this.fetchUrl(fileId).then(
      (res) => {
        this.entries.set(fileId, {
          url: res.url,
          until: Date.parse(res.expiresAt) - this.marginMs,
        });
        return res.url;
      },
      (err) => {
        this.entries.delete(fileId);
        throw err;
      },
    );
    this.entries.set(fileId, { pending });
    return pending;
  }

  invalidate(fileId: string): void {
    this.entries.delete(fileId);
  }
}

/**
 * Attachments embedded in a public note (`![[name]]`). There is no file list without signing
 * in, so every embed is assumed to exist; its kind comes from the extension, and the image
 * source is GET /api/public/{token}/files/{name}, which redirects to a presigned URL (404 when
 * the note doesn't embed that name, which shows as a broken image).
 */
import type { FileMeta } from '@notes/core';
import type { FileContext } from '../editor/embeds';

/** Turns (token, name) into a URL an <img> can load. The dev mock swaps this. */
export type PublicFileResolver = (token: string, name: string) => Promise<string>;

const TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  pdf: 'application/pdf',
};

function contentTypeFor(name: string): string {
  const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  return TYPES[ext] ?? 'application/octet-stream';
}

let resolver: PublicFileResolver = async (token, name) =>
  `/api/public/${encodeURIComponent(token)}/files/${encodeURIComponent(name)}`;
export function setPublicFileResolver(r: PublicFileResolver): void {
  resolver = r;
}

export function publicFileContext(
  token: string,
  resolve: PublicFileResolver = (t, n) => resolver(t, n),
): FileContext {
  const fileFor = (name: string): FileMeta => ({
    // The name is the id: url() receives it back.
    id: name,
    name,
    folder: '',
    size: 0,
    contentType: contentTypeFor(name),
    status: 'ready',
    createdAt: '',
    createdBy: '',
  });
  return {
    resolve: (name) => (name ? fileFor(name) : undefined),
    url: (id) => resolve(token, id),
    invalidate: () => {},
    open: (file) => {
      void resolve(token, file.name).then((u) => window.open(u, '_blank', 'noopener,noreferrer'));
    },
  };
}

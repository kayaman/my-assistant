/** Pure naming helpers for vault import (jobs/import.ts). */

/** Splits 'a/b/c.tar.gz' into stem 'a/b/c.tar' and ext '.gz'; a dotfile-like base has no ext. */
function splitExt(name: string): { stem: string; ext: string } {
  const slash = name.lastIndexOf('/');
  const dot = name.lastIndexOf('.');
  if (dot <= slash + 1) return { stem: name, ext: '' };
  return { stem: name.slice(0, dot), ext: name.slice(dot) };
}

/**
 * Names to try, in order, for an imported note path or attachment name:
 * 'x.png', 'x (imported).png', 'x (imported) 2.png', ... (`max` candidates in all).
 */
export function* importedNames(name: string, max = 100): Generator<string> {
  yield name;
  const { stem, ext } = splitExt(name);
  yield `${stem} (imported)${ext}`;
  for (let n = 2; n < max; n++) yield `${stem} (imported) ${n}${ext}`;
}

/** Basename of a '/'-separated path. */
export const baseName = (p: string) => p.slice(p.lastIndexOf('/') + 1);

const EMBED = /!\[\[([^\]|#\n]+)((?:[|#][^\]\n]*)?)\]\]/g;

/**
 * Rewrites `![[old]]`, `![[old|…]]` and `![[old#…]]` embeds whose target (or the target's
 * basename, for path-style embeds) matches a renamed attachment, case-insensitively.
 * `renames` maps lowercased old names to new names.
 */
export function rewriteEmbeds(body: string, renames: Map<string, string>): string {
  if (!renames.size) return body;
  return body.replace(EMBED, (whole, target: string, rest: string) => {
    const t = target.trim().replaceAll('\\', '/');
    const next = renames.get(t.toLowerCase()) ?? renames.get(baseName(t).toLowerCase());
    return next === undefined ? whole : `![[${next}${rest}]]`;
  });
}

const TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  heic: 'image/heic',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
  ico: 'image/x-icon',
  pdf: 'application/pdf',
  txt: 'text/plain',
  csv: 'text/csv',
  json: 'application/json',
  canvas: 'application/json',
  html: 'text/html',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  flac: 'audio/flac',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  zip: 'application/zip',
};

/** Content type from the file extension; application/octet-stream when unknown. */
export function contentTypeOf(name: string): string {
  const dot = name.lastIndexOf('.');
  const ext = dot < 0 ? '' : name.slice(dot + 1).toLowerCase();
  return TYPES[ext] ?? 'application/octet-stream';
}

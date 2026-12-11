export type NoteLink = { target: string; alias?: string; heading?: string };
export type ParsedNote = { links: NoteLink[]; tags: string[] };

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const WIKILINK = /!?\[\[([^\][\n]*)\]\]/g;
const INLINE_TAG = /(?<![^\s])#([\p{L}\p{N}_/-]+)/gu;
const TAG_BODY = /^[\p{L}\p{N}_/-]+$/u;
const ALL_DIGITS = /^\p{Nd}+$/u;

/** Normalize a raw tag (no '#') or return undefined when it is not a valid tag. */
function cleanTag(raw: string): string | undefined {
  const t = raw.replace(/\/+$/, '').toLowerCase();
  if (!TAG_BODY.test(t) || ALL_DIGITS.test(t)) return undefined;
  return t;
}

/** Split off a leading `---` ... `---` block. Returns its lines and the remaining lines. */
function splitFrontmatter(lines: string[]): { front: string[]; body: string[] } {
  if (lines[0]?.trimEnd() !== '---') return { front: [], body: lines };
  for (let i = 1; i < lines.length; i++) {
    const l = lines[i]?.trimEnd();
    if (l === '---' || l === '...') return { front: lines.slice(1, i), body: lines.slice(i + 1) };
  }
  return { front: [], body: lines }; // unterminated: not frontmatter
}

/** A YAML scalar's quotes off; in single quotes, '' stands for one '. */
function unquote(s: string): string {
  const t = s.trim();
  const q = t[0];
  if (!((q === '"' || q === "'") && t.length >= 2 && t.endsWith(q))) return t;
  const inner = t.slice(1, -1).trim();
  return q === "'" ? inner.replace(/''/g, "'") : inner;
}

/** A note's leading frontmatter lines (empty when it has none) and the text after them. */
export function splitNoteFrontmatter(text: string): { front: string[]; body: string } {
  const { front, body } = splitFrontmatter(text.split('\n'));
  return front.length || body.length !== text.split('\n').length
    ? { front, body: body.join('\n') }
    : { front: [], body: text };
}

/** The scalar value of `key: value` in frontmatter lines (key any case), or undefined. */
export function frontmatterField(front: string[], key: string): string | undefined {
  const re = new RegExp(`^${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*:\\s*(.*)$`, 'i');
  for (const line of front) {
    const m = re.exec(line);
    if (m) return unquote(m[1] ?? '') || undefined;
  }
  return undefined;
}

function frontmatterTags(front: string[]): string[] {
  const raw: string[] = [];
  for (let i = 0; i < front.length; i++) {
    const m = /^tags\s*:\s*(.*)$/i.exec(front[i] ?? '');
    if (!m) continue;
    const value = (m[1] ?? '').trim();
    if (value === '') {
      for (let j = i + 1; j < front.length; j++) {
        const item = /^\s*-\s+(.*)$/.exec(front[j] ?? '');
        if (!item) break;
        raw.push(unquote(item[1] ?? ''));
      }
    } else {
      const inner = value.startsWith('[') ? value.replace(/^\[/, '').replace(/\]\s*$/, '') : value;
      for (const part of inner.split(/[,\s]+/)) raw.push(unquote(part));
    }
    break;
  }
  const out: string[] = [];
  for (const r of raw) {
    const t = cleanTag(r.replace(/^#/, ''));
    if (t) out.push(t);
  }
  return out;
}

/**
 * For each line, whether it belongs to a fenced code block (fence lines included). An unclosed
 * fence runs to the end of the note. Same rules as stripFences, but keeps line positions.
 */
export function fenceMask(lines: string[]): boolean[] {
  const mask: boolean[] = [];
  let fence: { ch: string; len: number } | undefined;
  for (const line of lines) {
    if (fence) {
      mask.push(true);
      const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
      const run = close?.[1] ?? '';
      if (run[0] === fence.ch && run.length >= fence.len) fence = undefined;
      continue;
    }
    const open = FENCE_OPEN.exec(line);
    const run = open?.[1];
    if (run && !(run[0] === '`' && (open?.[2] ?? '').includes('`'))) {
      fence = { ch: run[0] ?? '`', len: run.length };
      mask.push(true);
      continue;
    }
    mask.push(false);
  }
  return mask;
}

/** Drop fenced code blocks (an unclosed fence runs to the end of the note). */
function stripFences(lines: string[]): string[] {
  const out: string[] = [];
  let fence: { ch: string; len: number } | undefined;
  for (const line of lines) {
    if (fence) {
      const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
      const run = close?.[1] ?? '';
      if (run[0] === fence.ch && run.length >= fence.len) fence = undefined;
      continue;
    }
    const open = FENCE_OPEN.exec(line);
    const run = open?.[1];
    if (run && !(run[0] === '`' && (open?.[2] ?? '').includes('`'))) {
      fence = { ch: run[0] ?? '`', len: run.length };
      continue;
    }
    out.push(line);
  }
  return out;
}

/**
 * Blank out inline code spans (a backtick run closed by a run of equal length) with spaces,
 * keeping the line's length so match offsets still index the original line.
 */
export function maskInlineCode(line: string): string {
  let out = '';
  let i = 0;
  while (i < line.length) {
    if (line[i] !== '`') {
      out += line[i++];
      continue;
    }
    let j = i;
    while (line[j] === '`') j++;
    const run = line.slice(i, j);
    let k = j;
    let end = -1;
    while (k < line.length) {
      const next = line.indexOf('`', k);
      if (next < 0) break;
      let e = next;
      while (line[e] === '`') e++;
      if (e - next === run.length) {
        end = e;
        break;
      }
      k = e;
    }
    if (end < 0) {
      out += run; // no closer: literal backticks
      i = j;
    } else {
      out += ' '.repeat(end - i);
      i = end;
    }
  }
  return out;
}

/** Extract wikilinks, embeds and tags from a markdown note. */
export function parseNote(md: string): ParsedNote {
  const all = md.replace(/^﻿/, '').split(/\r?\n/);
  const { front, body } = splitFrontmatter(all);

  const tags: string[] = [];
  const seenTags = new Set<string>();
  const addTag = (t: string) => {
    if (!seenTags.has(t)) {
      seenTags.add(t);
      tags.push(t);
    }
  };
  for (const t of frontmatterTags(front)) addTag(t);

  const links: NoteLink[] = [];
  const seenLinks = new Set<string>();

  for (const line of stripFences(body).map(maskInlineCode)) {
    for (const m of line.matchAll(WIKILINK)) {
      const [targetPart = '', ...aliasParts] = (m[1] ?? '').split('|');
      const alias = aliasParts.join('|').trim();
      const [targetRaw = '', ...headingParts] = targetPart.split('#');
      const target = targetRaw.trim().replace(/\.md$/i, '').trim();
      if (target === '') continue;
      const heading = headingParts.join('#').trim();
      const key = `${target.toLowerCase()}#${heading.toLowerCase()}`;
      if (seenLinks.has(key)) continue;
      seenLinks.add(key);
      const link: NoteLink = { target };
      if (alias !== '') link.alias = alias;
      if (heading !== '') link.heading = heading;
      links.push(link);
    }
    for (const m of line.replace(WIKILINK, ' ').matchAll(INLINE_TAG)) {
      const t = cleanTag(m[1] ?? '');
      if (t) addTag(t);
    }
  }

  return { links, tags };
}

const EMBED = /!\[\[([^\][\n]*)\]\]/g;

/**
 * Attachment names a note embeds (`![[name]]` outside fenced and inline code), alias ('|…')
 * and heading/page ('#…') dropped, deduplicated case-insensitively in order of first use.
 * Names keep the note's spelling; resolve them against files case-insensitively.
 */
export function embedNames(body: string): string[] {
  const lines = body.split('\n').map((l) => l.replace(/\r$/, ''));
  const inFence = fenceMask(lines);
  const seen = new Set<string>();
  const out: string[] = [];
  lines.forEach((line, i) => {
    if (inFence[i]) return;
    for (const m of maskInlineCode(line).matchAll(EMBED)) {
      const name = (m[1] ?? '').split('|')[0]?.split('#')[0]?.trim() ?? '';
      if (!name || seen.has(name.toLowerCase())) continue;
      seen.add(name.toLowerCase());
      out.push(name);
    }
  });
  return out;
}

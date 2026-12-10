/**
 * Pure text operations on note bodies shared by backend, web and (ported) Flutter:
 * tasks (M9 tasks view), wikilink rewriting (M9 rename relinks) and templates / daily notes.
 */
import type { VaultSettings } from './api';
import { fenceMask, maskInlineCode, splitNoteFrontmatter } from './markdown';
import { titleFromPath } from './paths';

/* ─────────────────────────────── tasks ─────────────────────────────── */

export type TaskLine = {
  /** 1-based line number in the body. */
  line: number;
  text: string;
  done: boolean;
};

/** `- [ ] text`, `* [x] text`, `1. [X] text` (also `+` and `1)`), any indentation. */
const TASK = /^(\s*(?:[-*+]|\d+[.)])\s+\[)( |x|X)(\]\s*)(.*?)\s*$/;

function lines(body: string): string[] {
  return body.split('\n');
}

/** Every task line outside fenced code, in document order. */
export function extractTasks(body: string): TaskLine[] {
  const ls = lines(body);
  const inFence = fenceMask(ls.map((l) => l.replace(/\r$/, '')));
  const out: TaskLine[] = [];
  ls.forEach((raw, i) => {
    if (inFence[i]) return;
    const m = TASK.exec(raw.replace(/\r$/, ''));
    if (!m) return;
    out.push({ line: i + 1, text: m[4] ?? '', done: m[2] !== ' ' });
  });
  return out;
}

/**
 * Flip the checkbox on 1-based `line`. Returns undefined when that line is not a task outside
 * code (or, with `expectedText`, when its text no longer matches: the note changed since the
 * task list was built). Line endings and everything else are preserved.
 */
export function toggleTaskLine(
  body: string,
  line: number,
  expectedText?: string,
): { body: string; done: boolean } | undefined {
  const ls = lines(body);
  const i = line - 1;
  const raw = ls[i];
  if (raw === undefined) return undefined;
  if (fenceMask(ls.map((l) => l.replace(/\r$/, '')))[i]) return undefined;
  const cr = raw.endsWith('\r') ? '\r' : '';
  const text = cr ? raw.slice(0, -1) : raw;
  const m = TASK.exec(text);
  if (!m) return undefined;
  if (expectedText !== undefined && (m[4] ?? '') !== expectedText.trim()) return undefined;
  const done = m[2] === ' ';
  const prefixLen = (m[1] ?? '').length;
  ls[i] = `${text.slice(0, prefixLen)}${done ? 'x' : ' '}${text.slice(prefixLen + 1)}${cr}`;
  return { body: ls.join('\n'), done };
}

/* ───────────────────────────── relinking ───────────────────────────── */

const WIKILINK = /(!?)\[\[([^\][\n]*)\]\]/g;

function pathKeyNoMd(p: string): string {
  return p.replace(/^\/+/, '').replace(/\.md$/i, '').toLowerCase();
}

/**
 * Rewrite wikilinks that point at the note formerly at `fromPath` so they point at `toPath`.
 * - Path links (`[[a/b]]`, `[[a/b.md]]`) matching the old path get the new path (keeping `.md`
 *   if it was written).
 * - Bare title links (`[[b]]`) matching the old title get the new title, but only when the
 *   title changed; a pure move leaves them alone because they still resolve.
 * - With `bareAs: 'path'` (the caller found that another note wins the new title, so a bare
 *   `[[New]]` would resolve to it), bare title links get the new path instead, even on a pure
 *   move. `toPath` must then be in a folder: a root path has no path-link form.
 * Alias (`|x`), heading (`#h`) and embeds (`![[…]]`) are kept; code is never touched.
 */
export function rewriteWikilinks(
  body: string,
  fromPath: string,
  toPath: string,
  opts: { bareAs?: 'title' | 'path' } = {},
): { body: string; count: number } {
  const bareAsPath = opts.bareAs === 'path';
  const oldKey = pathKeyNoMd(fromPath);
  const newPathNoMd = toPath.replace(/^\/+/, '').replace(/\.md$/i, '');
  const oldTitle = titleFromPath(fromPath).toLowerCase();
  const newTitle = titleFromPath(toPath);
  const titleChanged = titleFromPath(fromPath) !== newTitle;

  const ls = lines(body);
  const inFence = fenceMask(ls.map((l) => l.replace(/\r$/, '')));
  let count = 0;

  const out = ls.map((line, i) => {
    if (inFence[i]) return line;
    const masked = maskInlineCode(line);
    let result = '';
    let last = 0;
    for (const m of masked.matchAll(WIKILINK)) {
      const start = m.index ?? 0;
      const end = start + m[0].length;
      // Read the link from the original line (the mask only blanks code spans).
      const inner = line.slice(start + (m[1] ?? '').length + 2, end - 2);
      const pipe = inner.indexOf('|');
      const targetPart = pipe < 0 ? inner : inner.slice(0, pipe);
      const aliasPart = pipe < 0 ? '' : inner.slice(pipe);
      const hash = targetPart.indexOf('#');
      const targetRaw = hash < 0 ? targetPart : targetPart.slice(0, hash);
      const headingPart = hash < 0 ? '' : targetPart.slice(hash);
      const target = targetRaw.trim();
      const hadMd = /\.md$/i.test(target);

      let replacement: string | undefined;
      if (target.includes('/')) {
        if (pathKeyNoMd(target) === oldKey) replacement = newPathNoMd + (hadMd ? '.md' : '');
      } else if (
        (titleChanged || bareAsPath) &&
        target.replace(/\.md$/i, '').toLowerCase() === oldTitle
      ) {
        replacement = (bareAsPath ? newPathNoMd : newTitle) + (hadMd ? '.md' : '');
      }
      if (replacement === undefined) continue;
      count++;
      result += `${line.slice(last, start)}${m[1] ?? ''}[[${replacement}${headingPart}${aliasPart}]]`;
      last = end;
    }
    return last === 0 ? line : result + line.slice(last);
  });
  return { body: out.join('\n'), count };
}

/* ───────────────────────── templates / daily ───────────────────────── */

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
const pad = (n: number, w = 2) => String(n).padStart(w, '0');

/**
 * Local-time date formatting with moment-style tokens: YYYY YY MMMM MMM MM M DD D dddd ddd
 * HH mm ss. Text in `[brackets]` is literal.
 */
export function formatDate(d: Date, fmt: string): string {
  const tokens: Record<string, () => string> = {
    YYYY: () => String(d.getFullYear()),
    YY: () => pad(d.getFullYear() % 100),
    MMMM: () => MONTHS[d.getMonth()] ?? '',
    MMM: () => (MONTHS[d.getMonth()] ?? '').slice(0, 3),
    MM: () => pad(d.getMonth() + 1),
    M: () => String(d.getMonth() + 1),
    dddd: () => DAYS[d.getDay()] ?? '',
    ddd: () => (DAYS[d.getDay()] ?? '').slice(0, 3),
    DD: () => pad(d.getDate()),
    D: () => String(d.getDate()),
    HH: () => pad(d.getHours()),
    mm: () => pad(d.getMinutes()),
    ss: () => pad(d.getSeconds()),
  };
  return fmt.replace(
    /\[([^\]]*)\]|YYYY|YY|MMMM|MMM|MM|M|dddd|ddd|DD|D|HH|mm|ss/g,
    (tok, literal: string | undefined) =>
      literal !== undefined ? literal : (tokens[tok]?.() ?? tok),
  );
}

/** `{{date}}` (YYYY-MM-DD), `{{date:FORMAT}}`, `{{time}}` (HH:mm), `{{title}}`; others kept. */
export function applyTemplate(tpl: string, vars: { now: Date; title: string }): string {
  return tpl.replace(
    /\{\{\s*(date|time|title)(?::([^}]*))?\s*\}\}/g,
    (_m, name: string, fmt?: string) => {
      if (name === 'title') return vars.title;
      if (name === 'time') return formatDate(vars.now, fmt?.trim() || 'HH:mm');
      return formatDate(vars.now, fmt?.trim() || 'YYYY-MM-DD');
    },
  );
}

/** Vault-relative path of the daily note for `now`. */
export function dailyNotePath(settings: VaultSettings, now: Date): string {
  const name = `${formatDate(now, settings.dailyFormat)}.md`;
  const folder = settings.dailyFolder.replace(/^\/+|\/+$/g, '');
  return folder ? `${folder}/${name}` : name;
}

/* ─────────────────────────── preview excerpt ─────────────────────────── */

/**
 * M13 link previews: the start of a note as plain text, at most `max` characters (plus an
 * ellipsis when cut, on a word boundary). Frontmatter, fenced code, embeds and Markdown
 * markup (headings, lists, tasks, quotes, emphasis, links) are dropped; whitespace collapses.
 */
export function previewExcerpt(markdown: string, max: number): string {
  const ls = splitNoteFrontmatter(markdown)
    .body.split('\n')
    .map((l) => l.replace(/\r$/, ''));
  const inFence = fenceMask(ls);
  const kept: string[] = [];
  ls.forEach((line, i) => {
    if (inFence[i]) return;
    // Headings and list items are separate thoughts: end them with a full stop so they do not
    // run into the next line once newlines collapse.
    const block = /^\s{0,3}#{1,6}\s|^\s*(?:[-*+]|\d+[.)])\s/.test(line);
    const plain = line
      .replace(/^\s{0,3}#{1,6}\s+/, '') // heading marks
      .replace(/\s#+\s*$/, '') // closing heading marks
      .replace(/^(\s*>)+\s?/, '') // quotes
      .replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, '') // bullets and task markers
      .replace(/^\s*([-*_])(\s*\1){2,}\s*$/, ''); // horizontal rules
    kept.push(block && plain.trim() && !/[.!?:;…]\s*$/.test(plain) ? `${plain.trimEnd()}.` : plain);
  });
  const text = kept
    .join(' ')
    .replace(/!\[\[[^\]\n]*\]\]/g, '') // embeds
    .replace(/!\[[^\]\n]*\]\([^)\n]*\)/g, '') // images
    .replace(/\[\[([^\][\n]*)\]\]/g, (_m, inner: string) => {
      const [target = '', alias] = inner.split('|');
      if (alias?.trim()) return alias.trim();
      const [name = '', heading] = target.split('#');
      return heading ? `${name.trim()} › ${heading.trim()}` : name.trim();
    })
    .replace(/\[([^\]\n]*)\]\([^)\n]*\)/g, '$1') // links
    .replace(/\*\*|__|~~|`/g, '')
    .replace(/(^|[\s(])[*_]([^*_\s][^*_]*?)[*_](?=[\s).,;:!?]|$)/g, '$1$2') // single emphasis
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max + 1);
  const space = cut.lastIndexOf(' ');
  const head = space > 0 ? cut.slice(0, space) : text.slice(0, max);
  return `${head.replace(/[\s.,;:!?-]+$/, '')}…`;
}

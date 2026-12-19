/**
 * Note downloads from the note menu: Markdown, Markdown with attachments (.zip) and PDF.
 *
 * - .md: the body as the editor holds it (the local copy offline), named '<title>.md'.
 * - .zip: the note at the root and the files it embeds under 'attachments/<name>', the layout
 *   of a vault export (ATTACHMENTS_DIR). Embeds resolve with resolveEmbed from the note's
 *   folder (M11b), as in the editor. Obsidian resolves `![[name]]` by file name anywhere in
 *   the vault, so most embeds work unchanged; an embed spelled in another case than the stored
 *   file name, or by a vault path, is rewritten to the exact name, in the downloaded copy
 *   only, so it also resolves on case-sensitive file systems and tools. Files come through the
 *   signed-URL API (or the copy kept offline).
 * - Skill for Claude (.zip): `<dir>/SKILL.md` and the skill's other notes and files at their
 *   paths in the skill folder, the layout Claude takes as an uploaded skill (skillZip).
 * - PDF: the body rendered with marked, sanitized with DOMPurify, printed from a hidden iframe
 *   (the user picks "Save as PDF"). `[[wikilinks]]` become plain text (the alias if any),
 *   image embeds use signed URLs, any other embed is a filename line.
 */
import {
  ATTACHMENTS_DIR,
  embedNames,
  type FileMeta,
  fenceMask,
  maskInlineCode,
  resolveEmbed,
  SKILL_FILE,
  type SkillFile,
} from '@notes/core';
import DOMPurify from 'dompurify';
import { strToU8, type Zippable, zipSync } from 'fflate';
import { Marked, type TokenizerAndRendererExtension, type Tokens } from 'marked';
import { getLocale, t } from './i18n';
import { onlineOnly } from './offline/ui';
import type { MenuItem } from './ui/Menu';

// ---- file names ----

// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are the point
const ILLEGAL = /[/\\:*?"<>|\u0000-\u001f\u007f]/g;
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const MAX_NAME = 180;

/** A file name (no extension) for `title`, safe on Windows, macOS and Linux. */
export function safeFileName(title: string): string {
  let name = title.replace(ILLEGAL, '_').trim().slice(0, MAX_NAME);
  name = name.replace(/[. ]+$/, '');
  if (!name) return t('common.untitled');
  return RESERVED.test(name) ? `_${name}` : name;
}

// ---- embeds ----

export type EmbedKind = { kind: 'image' | 'file'; file: FileMeta } | { kind: 'missing' };

/** The file `![[target]]` in a note of `noteFolder` embeds (packages/core resolveEmbed). */
const lookup = (files: FileMeta[], noteFolder: string) => (target: string) =>
  resolveEmbed(target, noteFolder, files);

/** SVG is served as an attachment (it can carry script): never an <img>, as in the editor. */
const isImage = (f: FileMeta) => {
  const t = f.contentType.toLowerCase();
  return f.status === 'ready' && t.startsWith('image/') && t !== 'image/svg+xml';
};

/** What each embed of the body is, keyed by its lowercased name. */
export function embedKinds(
  body: string,
  files: FileMeta[],
  noteFolder = '',
): Map<string, EmbedKind> {
  const find = lookup(files, noteFolder);
  const out = new Map<string, EmbedKind>();
  for (const name of embedNames(body)) {
    const file = find(name);
    out.set(
      name.toLowerCase(),
      file ? { kind: isImage(file) ? 'image' : 'file', file } : { kind: 'missing' },
    );
  }
  return out;
}

/** The ready files the body embeds, once each, in order of first embed. */
export function noteAttachments(body: string, files: FileMeta[], noteFolder = ''): FileMeta[] {
  const find = lookup(files, noteFolder);
  const out = embedNames(body)
    .map(find)
    .filter((f): f is FileMeta => !!f && f.status === 'ready');
  return out.filter((f, i) => out.indexOf(f) === i);
}

const EMBED = /!\[\[([^\][\n]*)\]\]/g;

/**
 * The body for the zip: an embed (outside code) of one of `files` spelled in another case, or
 * by its vault path, is rewritten to the stored name; alias and '#…' are kept. Everything else
 * is left as is.
 */
export function zipBody(body: string, files: FileMeta[], noteFolder = ''): string {
  const find = lookup(files, noteFolder);
  const lines = body.split('\n');
  const inFence = fenceMask(lines.map((l) => l.replace(/\r$/, '')));
  return lines
    .map((line, i) => {
      if (inFence[i]) return line;
      let out = '';
      let last = 0;
      for (const m of maskInlineCode(line).matchAll(EMBED)) {
        const inner = line.slice(m.index + 3, m.index + m[0].length - 2);
        const cut = inner.search(/[|#]/);
        const target = (cut < 0 ? inner : inner.slice(0, cut)).trim();
        const file = target ? find(target) : undefined;
        if (!file || file.name === target) continue;
        const rest = cut < 0 ? '' : inner.slice(cut);
        out += `${line.slice(last, m.index)}![[${file.name}${rest}]]`;
        last = m.index + m[0].length;
      }
      return out + line.slice(last);
    })
    .join('\n');
}

/**
 * The zip: '<title>.md' at the root, each attachment under 'attachments/<name>'. A name already
 * taken (case-insensitively, as on most file systems) is skipped, as in the vault export.
 */
export function noteZip(
  title: string,
  body: string,
  attachments: { name: string; data: Uint8Array }[],
): Uint8Array {
  const entries: Zippable = { [`${safeFileName(title)}.md`]: strToU8(body) };
  const used = new Set<string>();
  for (const a of attachments) {
    const key = a.name.toLowerCase();
    if (used.has(key)) continue;
    used.add(key);
    // Most attachments (images, PDFs, media) are compressed already.
    entries[`${ATTACHMENTS_DIR}/${a.name}`] = [a.data, { level: 0 }];
  }
  return zipSync(entries, { level: 6 });
}

// ---- skills ----

/**
 * A skill as Claude takes it: its folder `<dir>/` holding SKILL.md (from the note `skillId`,
 * whatever its stored case) and every other note and file of the skill at its path in the
 * skill folder. A path used twice (case-insensitively, SKILL.md included) is kept once, the
 * first one winning.
 */
export async function skillZip(o: {
  dir: string;
  skillId: string;
  files: readonly SkillFile[];
  readNote: (noteId: string) => Promise<string>;
  readFile: (fileId: string) => Promise<Uint8Array>;
}): Promise<Uint8Array> {
  const root = safeFileName(o.dir);
  const entries: Zippable = { [`${root}/${SKILL_FILE}`]: strToU8(await o.readNote(o.skillId)) };
  const used = new Set([SKILL_FILE.toLowerCase()]);
  for (const f of o.files) {
    const key = f.path.toLowerCase();
    if (used.has(key)) continue;
    used.add(key);
    entries[`${root}/${f.path}`] =
      f.kind === 'note' ? strToU8(await o.readNote(f.id)) : [await o.readFile(f.id), { level: 0 }];
  }
  return zipSync(entries, { level: 6 });
}

/** Builds the skill's zip (files through `fileUrl`) and saves it as '<dir>.zip'. */
export async function downloadSkillZip(o: {
  dir: string;
  skillId: string;
  files: readonly SkillFile[];
  readNote: (noteId: string) => Promise<string>;
  fileUrl: (fileId: string) => Promise<string>;
}): Promise<void> {
  const zip = await skillZip({
    ...o,
    readFile: async (id) => {
      const res = await fetch(await o.fileUrl(id));
      const name = o.files.find((f) => f.id === id)?.path ?? id;
      if (!res.ok) {
        throw new Error(t('dialogs.download.fetchFailed', { name, status: res.status }));
      }
      return new Uint8Array(await res.arrayBuffer());
    },
  });
  saveBlob(
    new Blob([zip as Uint8Array<ArrayBuffer>], { type: 'application/zip' }),
    `${safeFileName(o.dir)}.zip`,
  );
}

// ---- PDF ----

const escapeHtml = (s: string) =>
  s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

/** Leading YAML frontmatter ('---' … '---' or '...'), or ''. */
function stripFrontmatter(body: string): string {
  const m = /^﻿?---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(body);
  return m ? body.slice(m[0].length) : body;
}

/** `[[target#heading|alias]]` as text: the alias, else 'target › heading'. */
function wikilinkText(inner: string): string {
  const bar = inner.indexOf('|');
  if (bar >= 0 && inner.slice(bar + 1).trim()) return inner.slice(bar + 1).trim();
  const link = bar >= 0 ? inner.slice(0, bar) : inner;
  const [target = '', ...heading] = link.split('#');
  const parts = [target.trim().replace(/\.md$/i, ''), heading.join('#').trim()].filter(Boolean);
  return parts.join(' › ');
}

type EmbedToken = Tokens.Generic & { name: string };

/** Renders the body (and the title as h1 unless the body starts with one), sanitized. */
export function noteHtml(o: {
  title: string;
  body: string;
  kinds: Map<string, EmbedKind>;
  /** Signed URL per image file id. */
  urls: Record<string, string>;
}): string {
  const embed: TokenizerAndRendererExtension = {
    name: 'embed',
    level: 'inline',
    start: (src) => {
      const i = src.indexOf('![[');
      return i < 0 ? undefined : i;
    },
    tokenizer(src) {
      const m = /^!\[\[([^\][\n]*)\]\]/.exec(src);
      if (!m) return undefined;
      const name = (m[1] ?? '').split('|')[0]?.split('#')[0]?.trim() ?? '';
      return { type: 'embed', raw: m[0], name };
    },
    renderer(token) {
      const { name } = token as EmbedToken;
      const k = o.kinds.get(name.toLowerCase());
      const url = k?.kind === 'image' ? o.urls[k.file.id] : undefined;
      if (url) return `<img src="${escapeHtml(url)}" alt="${escapeHtml(name)}">`;
      return `<span class="embed-file">${escapeHtml(name)}</span>`;
    },
  };
  const wikilink: TokenizerAndRendererExtension = {
    name: 'wikilink',
    level: 'inline',
    start: (src) => {
      const i = src.indexOf('[[');
      return i < 0 ? undefined : i;
    },
    tokenizer(src) {
      const m = /^\[\[([^\][\n]*)\]\]/.exec(src);
      if (!m) return undefined;
      return { type: 'wikilink', raw: m[0], text: wikilinkText(m[1] ?? '') };
    },
    renderer: (token) => escapeHtml(String(token.text ?? '')),
  };
  const md = new Marked({ gfm: true, breaks: true, async: false });
  md.use({ extensions: [embed, wikilink] });

  const body = stripFrontmatter(o.body);
  const first = md.lexer(body).find((t) => t.type !== 'space');
  const ownTitle = first?.type === 'heading' && (first as Tokens.Heading).depth === 1;
  const html = md.parse(body) as string;
  const full = ownTitle ? html : `<h1>${escapeHtml(o.title)}</h1>\n${html}`;
  return DOMPurify.sanitize(full);
}

/** The two faces a printed note embeds: the reading face for text, the title face for headings. */
export interface PrintFonts {
  text: string;
  display: string;
}

/** A CSS string literal (single-quoted) holding `s`. */
const cssString = (s: string) => `'${s.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;

/**
 * The page printed to PDF: the sanitized note in the reading style, A4/Letter margins. The
 * page's language is the interface's; the note's own text is left as written.
 */
export function printDocument(bodyHtml: string, title: string, fonts: PrintFonts): string {
  return `<!doctype html>
<html lang="${getLocale()}">
<head>
<meta charset="utf-8">
<title>${escapeHtml(title)}</title>
<style>
@font-face {
  font-family: 'Source Serif 4 Variable';
  font-style: normal;
  font-weight: 200 900;
  src: url('${fonts.text}') format('woff2-variations');
}
@font-face {
  font-family: 'Fraunces Variable';
  font-style: normal;
  font-weight: 100 900;
  src: url('${fonts.display}') format('woff2-variations');
}
@page { margin: 20mm 18mm; }
html { color: #1b1b1b; background: #fff; }
body {
  margin: 0;
  font-family: 'Source Serif 4 Variable', Georgia, serif;
  font-size: 11pt;
  line-height: 1.5;
  font-optical-sizing: auto;
  font-variant-numeric: oldstyle-nums proportional-nums;
  hanging-punctuation: first;
  orphans: 3;
  widows: 3;
  -webkit-print-color-adjust: exact;
  print-color-adjust: exact;
}
h1, h2, h3, h4, h5, h6 { line-height: 1.2; margin: 1.2em 0 0.4em; break-after: avoid;
  font-variant-numeric: lining-nums; text-wrap: balance; }
h1, h2 { font-family: 'Fraunces Variable', Georgia, serif; font-weight: 600; letter-spacing: -0.01em; }
h3, h4, h5, h6 { font-weight: 650; }
h1 { font-size: 24pt; margin-top: 0; }
h2 { font-size: 16pt; }
h3 { font-size: 12.5pt; }
p, ul, ol, blockquote, pre, table { margin: 0 0 0.8em; }
p { text-wrap: pretty; }
th, td { font-variant-numeric: lining-nums tabular-nums; }
img { max-width: 100%; height: auto; display: block; margin: 0.6em 0; break-inside: avoid; }
a { color: inherit; }
blockquote { border-left: 3px solid #ccc; padding-left: 0.9em; color: #444; font-style: italic; }
code, pre { font-family: ui-monospace, 'SF Mono', Menlo, Consolas, monospace; font-size: 9.5pt; }
code { background: #f2f2f0; padding: 0.05em 0.3em; border-radius: 3px; }
pre { background: #f6f6f4; padding: 0.7em 0.9em; border-radius: 4px; white-space: pre-wrap;
  word-break: break-word; break-inside: avoid; }
pre code { background: none; padding: 0; }
table { border-collapse: collapse; }
th, td { border: 1px solid #ccc; padding: 0.3em 0.6em; text-align: left; }
hr { border: 0; border-top: 1px solid #ccc; margin: 1.2em 0; }
li > input[type='checkbox'] { margin-right: 0.4em; }
.embed-file { display: block; font-style: italic; color: #555; }
.embed-file::before { content: ${cssString(t('dialogs.download.attachment'))}; }
</style>
</head>
<body>
${bodyHtml}
</body>
</html>`;
}

let printFrame: HTMLIFrameElement | undefined;

/**
 * Prints `doc` from a hidden iframe once its images (and font) have loaded, or after
 * `timeoutMs` at most. The iframe goes after printing, or when the next print starts.
 */
export async function printHtml(doc: string, timeoutMs = 15_000): Promise<void> {
  printFrame?.remove();
  const frame = document.createElement('iframe');
  printFrame = frame;
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  Object.assign(frame.style, {
    position: 'fixed',
    right: '0',
    bottom: '0',
    width: '0',
    height: '0',
    border: '0',
  });
  const loaded = new Promise<void>((resolve) => {
    frame.addEventListener('load', () => resolve(), { once: true });
  });
  frame.srcdoc = doc;
  document.body.append(frame);
  await loaded;
  const win = frame.contentWindow;
  const d = frame.contentDocument;
  if (!win || !d) throw new Error(t('dialogs.download.printFailed'));
  const ready = Promise.all([
    ...[...d.images].map((img) => img.decode().catch(() => {})),
    d.fonts?.ready.catch(() => {}),
  ]);
  await Promise.race([ready, new Promise((r) => setTimeout(r, timeoutMs))]);
  win.addEventListener(
    'afterprint',
    () => {
      if (printFrame === frame) printFrame = undefined;
      // Firefox prints asynchronously: let it finish with the document first.
      setTimeout(() => frame.remove(), 1000);
    },
    { once: true },
  );
  win.focus();
  win.print();
}

// ---- saving ----

/** Saves `blob` as `name` through a temporary <a download>. */
export function saveBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.rel = 'noopener';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function downloadMarkdown(title: string, body: string): void {
  saveBlob(new Blob([body], { type: 'text/markdown;charset=utf-8' }), `${safeFileName(title)}.md`);
}

/** Fetches what the note embeds (signed URLs) and saves '<title>.zip'. */
export async function downloadZip(
  title: string,
  body: string,
  files: FileMeta[],
  noteFolder: string,
  fileUrl: (fileId: string) => Promise<string>,
): Promise<void> {
  const attachments = noteAttachments(body, files, noteFolder);
  const data = await Promise.all(
    attachments.map(async (f) => {
      const res = await fetch(await fileUrl(f.id));
      if (!res.ok) {
        throw new Error(t('dialogs.download.fetchFailed', { name: f.name, status: res.status }));
      }
      return { name: f.name, data: new Uint8Array(await res.arrayBuffer()) };
    }),
  );
  const zip = noteZip(title, zipBody(body, attachments, noteFolder), data);
  saveBlob(
    new Blob([zip as Uint8Array<ArrayBuffer>], { type: 'application/zip' }),
    `${safeFileName(title)}.zip`,
  );
}

/** Renders the note and opens the print dialog; image embeds get fresh signed URLs. */
export async function printNote(
  title: string,
  body: string,
  files: FileMeta[],
  noteFolder: string,
  fileUrl: (fileId: string) => Promise<string>,
  fonts: PrintFonts,
): Promise<void> {
  const kinds = embedKinds(body, files, noteFolder);
  const urls: Record<string, string> = {};
  await Promise.all(
    [...kinds.values()].map(async (k) => {
      if (k.kind !== 'image') return;
      try {
        urls[k.file.id] = await fileUrl(k.file.id);
      } catch {
        // No URL: the embed prints as its filename instead.
      }
    }),
  );
  await printHtml(printDocument(noteHtml({ title, body, kinds, urls }), title, fonts));
}

// ---- menu ----

/**
 * The note menu's Download group. '.md' works offline (the local copy); the zip needs the
 * server; the PDF needs it only for images (unknown files offline: assume it does). M11b:
 * files kept offline on this device (`held`) don't need the server.
 */
export function downloadItems(o: {
  body: string;
  files: FileMeta[] | undefined;
  noteFolder?: string;
  offline: boolean;
  held?: ReadonlySet<string>;
  onMarkdown: () => void;
  onZip: () => void;
  onPdf: () => void;
}): MenuItem[] {
  const embeds = embedNames(o.body);
  const folder = o.noteFolder ?? '';
  const attachments = o.files ? noteAttachments(o.body, o.files, folder) : undefined;
  const hasFiles = attachments ? attachments.length > 0 : embeds.length > 0;
  const images = o.files
    ? [...embedKinds(o.body, o.files, folder).values()].flatMap((k) =>
        k.kind === 'image' ? [k.file] : [],
      )
    : undefined;
  const hasImages = images ? images.length > 0 : embeds.length > 0;
  const local = (list: FileMeta[] | undefined) =>
    !!list && list.every((f) => o.held?.has(f.id) ?? false);
  return [
    { heading: t('dialogs.download.heading') },
    { label: t('dialogs.download.markdown'), onSelect: o.onMarkdown },
    ...(hasFiles
      ? [
          onlineOnly(
            { label: t('dialogs.download.zip'), onSelect: o.onZip },
            o.offline && !local(attachments),
          ),
        ]
      : []),
    onlineOnly(
      { label: t('dialogs.download.pdf'), onSelect: o.onPdf },
      o.offline && hasImages && !local(images),
    ),
  ];
}

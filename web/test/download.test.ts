// @vitest-environment jsdom
import type { FileMeta } from '@notes/core';
import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import {
  embedKinds,
  noteAttachments,
  noteHtml,
  noteZip,
  printDocument,
  safeFileName,
  skillZip,
  zipBody,
} from '../src/download';

const f = (id: string, name: string, contentType = 'image/png', status = 'ready'): FileMeta =>
  ({ id, name, contentType, status, size: 1, createdAt: '', createdBy: '' }) as FileMeta;

describe('safeFileName', () => {
  it('replaces characters that are illegal in file names', () => {
    expect(safeFileName('a/b\\c:d*e?f"g<h>i|j')).toBe('a_b_c_d_e_f_g_h_i_j');
    expect(safeFileName('tab\there\u0000')).toBe('tab_here_');
  });

  it('trims spaces and trailing dots, and falls back to Untitled', () => {
    expect(safeFileName('  Plan.  ')).toBe('Plan');
    expect(safeFileName('...')).toBe('Untitled');
    expect(safeFileName('')).toBe('Untitled');
  });

  it('keeps unicode, avoids reserved Windows names and caps the length', () => {
    expect(safeFileName('Café ☕ notes')).toBe('Café ☕ notes');
    expect(safeFileName('CON')).toBe('_CON');
    expect(safeFileName('lpt1')).toBe('_lpt1');
    expect(safeFileName('x'.repeat(300))).toHaveLength(180);
  });
});

describe('noteAttachments', () => {
  const files = [
    f('1', 'Pic.png'),
    f('2', 'doc.pdf', 'application/pdf'),
    f('3', 'late.png', 'image/png', 'pending'),
    f('4', 'unused.png'),
  ];

  it('resolves embeds to ready files, case-insensitively, once each, in order', () => {
    const body =
      '![[doc.pdf#page=2]] ![[pic.PNG|200]]\n![[Pic.png]] ![[missing.png]] ![[late.png]]';
    expect(noteAttachments(body, files).map((x) => x.id)).toEqual(['2', '1']);
  });

  it('ignores embeds in code and plain wikilinks', () => {
    expect(noteAttachments('`![[Pic.png]]` [[doc.pdf]]', files)).toEqual([]);
  });

  it('classifies embeds for the PDF: images (not SVG), other files, missing', () => {
    const k = embedKinds('![[pic.png]] ![[doc.pdf]] ![[x.svg]] ![[nope.png]]', [
      ...files,
      f('5', 'x.svg', 'image/svg+xml'),
    ]);
    expect(k.get('pic.png')).toMatchObject({ kind: 'image', file: { id: '1' } });
    expect(k.get('doc.pdf')).toMatchObject({ kind: 'file' });
    expect(k.get('x.svg')).toMatchObject({ kind: 'file' });
    expect(k.get('nope.png')).toEqual({ kind: 'missing' });
  });
});

describe('embeds in folders (M11b)', () => {
  const inFolder = (id: string, name: string, folder: string) => ({ ...f(id, name), folder });
  const files = [
    inFolder('r', 'photo.png', ''),
    inFolder('t', 'photo.png', 'Trip'),
    inFolder('w', 'Photo.png', 'Work'),
  ];

  it('resolves like the editor: the note’s folder first, then up to the root', () => {
    expect(noteAttachments('![[photo.png]]', files, 'Trip/Day 1').map((x) => x.id)).toEqual(['t']);
    expect(noteAttachments('![[photo.png]]', files, 'Other').map((x) => x.id)).toEqual(['r']);
    expect(noteAttachments('![[photo.png]]', files).map((x) => x.id)).toEqual(['r']);
    expect(embedKinds('![[Work/photo.png]]', files, 'Trip').get('work/photo.png')).toMatchObject({
      file: { id: 'w' },
    });
  });

  it('the zip names a path embed by the file name, as it lies under attachments/', () => {
    expect(zipBody('![[Work/photo.png|300]] ![[photo.png]]', files, 'Trip')).toBe(
      '![[Photo.png|300]] ![[photo.png]]',
    );
  });
});

describe('note zip', () => {
  it('rewrites only embeds whose case differs from the stored name, keeping alias and page', () => {
    const atts = [f('1', 'Pic.png'), f('2', 'doc.pdf')];
    expect(
      zipBody('![[pic.png|200]] ![[doc.pdf#page=2]] ![[other.png]] `![[pic.png]]`', atts),
    ).toBe('![[Pic.png|200]] ![[doc.pdf#page=2]] ![[other.png]] `![[pic.png]]`');
  });

  it('puts the note at the root and the files under attachments/, skipping duplicate names', () => {
    const zip = noteZip('My: note', 'body ![[a.png]]', [
      { name: 'a.png', data: new Uint8Array([1, 2]) },
      { name: 'A.PNG', data: new Uint8Array([3]) },
      { name: 'b.pdf', data: new Uint8Array([4]) },
    ]);
    const files = unzipSync(zip);
    expect(Object.keys(files).sort()).toEqual([
      'My_ note.md',
      'attachments/a.png',
      'attachments/b.pdf',
    ]);
    expect(strFromU8(files['My_ note.md']!)).toBe('body ![[a.png]]');
    expect([...files['attachments/a.png']!]).toEqual([1, 2]);
  });
});

describe('skill zip (Download for Claude)', () => {
  it('is <dir>/SKILL.md plus the skill files under <dir>/, notes as text, files as bytes', async () => {
    const notes: Record<string, string> = { s: '---\nname: pdf\n---\nGo.', r: 'Ref.' };
    const zip = await skillZip({
      dir: 'pdf: forms',
      skillId: 's',
      files: [
        { path: 'forms/ref.md', kind: 'note', id: 'r' },
        { path: 'logo.png', kind: 'file', id: 'f1', size: 2, contentType: 'image/png' },
        { path: 'LOGO.png', kind: 'file', id: 'f2', size: 1, contentType: 'image/png' },
        { path: 'skill.md', kind: 'file', id: 'f3', size: 1, contentType: 'text/markdown' },
      ],
      readNote: async (id) => notes[id] ?? '',
      readFile: async (id) => new Uint8Array(id === 'f1' ? [1, 2] : [9]),
    });
    const files = unzipSync(zip);
    // A path used twice (any case, SKILL.md included) is kept once, the first one winning.
    expect(Object.keys(files).sort()).toEqual([
      'pdf_ forms/SKILL.md',
      'pdf_ forms/forms/ref.md',
      'pdf_ forms/logo.png',
    ]);
    expect(strFromU8(files['pdf_ forms/SKILL.md']!)).toBe('---\nname: pdf\n---\nGo.');
    expect(strFromU8(files['pdf_ forms/forms/ref.md']!)).toBe('Ref.');
    expect([...files['pdf_ forms/logo.png']!]).toEqual([1, 2]);
  });
});

describe('noteHtml (PDF)', () => {
  const kinds = (body: string) =>
    embedKinds(body, [f('1', 'pic.png'), f('2', 'doc.pdf', 'application/pdf')]);
  const html = (body: string, urls: Record<string, string> = {}) =>
    noteHtml({ title: 'Plan', body, kinds: kinds(body), urls });

  it('adds the title as h1 unless the body starts with one', () => {
    expect(html('Hello')).toMatch(/^<h1>Plan<\/h1>\s*<p>Hello<\/p>/);
    expect(html('# Own title\n\nHi')).toMatch(/^<h1>Own title<\/h1>/);
    expect(html('## Sub\n\nHi')).toMatch(/^<h1>Plan<\/h1>/);
  });

  it('drops YAML frontmatter', () => {
    const out = html('---\ntags: [a]\n---\n# T\n');
    expect(out).not.toContain('tags');
    expect(out).toMatch(/^<h1>T<\/h1>/);
  });

  it('renders wikilinks as plain text, alias if present', () => {
    const out = html('See [[Other note]], [[Target|the alias]] and [[Doc#Part]].');
    expect(out).toContain('See Other note, the alias and Doc › Part.');
    expect(out).not.toContain('[[');
    expect(out).not.toContain('<a');
  });

  it('leaves wikilinks in code alone', () => {
    expect(html('`[[x]]`')).toContain('<code>[[x]]</code>');
  });

  it('embeds images with their signed URL; other embeds become a filename line', () => {
    const out = html('![[pic.png|200]]\n\n![[doc.pdf]]\n\n![[gone.png]]', {
      '1': 'https://s3.example/pic?sig=1&x=2',
    });
    expect(out).toContain('<img src="https://s3.example/pic?sig=1&amp;x=2" alt="pic.png">');
    expect(out).toContain('<span class="embed-file">doc.pdf</span>');
    expect(out).toContain('<span class="embed-file">gone.png</span>');
  });

  it('an image without a URL falls back to the filename line', () => {
    expect(html('![[pic.png]]')).toContain('<span class="embed-file">pic.png</span>');
  });

  it('sanitizes script, event handlers and javascript: links', () => {
    const out = html(
      '<script>alert(1)</script>\n\n<img src="x" onerror="alert(2)">\n\n[click](javascript:alert(3)) <a href="javascript:alert(4)">a</a>',
    );
    expect(out).not.toMatch(/<script/i);
    expect(out).not.toMatch(/onerror/i);
    expect(out).not.toMatch(/javascript:/i);
  });

  it('escapes HTML in titles and embed names', () => {
    const out = noteHtml({
      title: '<b>x</b>',
      body: '![[<img src=x onerror=alert(1)>.png]]',
      kinds: new Map(),
      urls: {},
    });
    expect(out).toContain('<h1>&lt;b&gt;x&lt;/b&gt;</h1>');
    expect(out).toContain('<span class="embed-file">&lt;img src=x onerror=alert(1)&gt;.png</span>');
    expect(out).not.toMatch(/<img/);
  });
});

describe('printDocument', () => {
  it('is a full page in the reading style with page margins, no script', () => {
    const doc = printDocument('<h1>T</h1>', 'T & co', {
      text: 'text.woff2',
      display: 'display.woff2',
    });
    expect(doc).toMatch(/^<!doctype html>/i);
    expect(doc).toContain('<title>T &amp; co</title>');
    expect(doc).toContain('@page');
    expect(doc).toContain('Source Serif 4');
    expect(doc).toContain('Fraunces');
    expect(doc).toContain("url('text.woff2')");
    expect(doc).toContain("url('display.woff2')");
    expect(doc).not.toMatch(/<script/i);
  });
});

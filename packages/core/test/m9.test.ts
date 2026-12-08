import { describe, expect, it } from 'vitest';
import {
  applyTemplate,
  DEFAULT_VAULT_SETTINGS,
  dailyNotePath,
  extractTasks,
  formatDate,
  rewriteWikilinks,
  toggleTaskLine,
} from '../src/index';

describe('extractTasks', () => {
  it('finds open and done tasks with 1-based lines, skipping fenced code', () => {
    const body = [
      '# List', //            1
      '- [ ] buy milk', //    2
      '  * [x] call mom', //  3
      '1. [X] numbered', //   4
      '```', //               5
      '- [ ] not a task', //  6
      '```', //               7
      '- [] nope', //         8
      '+ [ ]   spaced  ', //  9
    ].join('\n');
    expect(extractTasks(body)).toEqual([
      { line: 2, text: 'buy milk', done: false },
      { line: 3, text: 'call mom', done: true },
      { line: 4, text: 'numbered', done: true },
      { line: 9, text: 'spaced', done: false },
    ]);
  });

  it('handles CRLF and an unclosed fence', () => {
    expect(extractTasks('- [ ] a\r\n```\r\n- [ ] b')).toEqual([
      { line: 1, text: 'a', done: false },
    ]);
  });
});

describe('toggleTaskLine', () => {
  it('flips the box on that line only and preserves line endings', () => {
    const body = '- [ ] a\r\n- [x] b\r\n';
    expect(toggleTaskLine(body, 1)).toEqual({ body: '- [x] a\r\n- [x] b\r\n', done: true });
    expect(toggleTaskLine(body, 2)).toEqual({ body: '- [ ] a\r\n- [ ] b\r\n', done: false });
  });

  it('returns undefined when the line is not a task or its text changed', () => {
    expect(toggleTaskLine('# x\n- [ ] a', 1)).toBeUndefined();
    expect(toggleTaskLine('- [ ] a', 5)).toBeUndefined();
    expect(toggleTaskLine('- [ ] renamed', 1, 'a')).toBeUndefined();
    expect(toggleTaskLine('- [ ] a', 1, 'a')?.done).toBe(true);
  });

  it('refuses a task-looking line inside a code fence', () => {
    expect(toggleTaskLine('```\n- [ ] a\n```', 2)).toBeUndefined();
  });
});

describe('rewriteWikilinks', () => {
  const from = 'Projects/Old Name.md';
  const to = 'Archive/New Name.md';

  it('rewrites title and path links, keeping alias, heading, embed and .md style', () => {
    const body = [
      'see [[Old Name]] and [[old name|alias]]',
      'path [[Projects/Old Name#Goals]] and [[projects/old name.md]]',
      'embed ![[Old Name]] other [[Other]]',
    ].join('\n');
    const r = rewriteWikilinks(body, from, to);
    expect(r.body).toBe(
      [
        'see [[New Name]] and [[New Name|alias]]',
        'path [[Archive/New Name#Goals]] and [[Archive/New Name.md]]',
        'embed ![[New Name]] other [[Other]]',
      ].join('\n'),
    );
    expect(r.count).toBe(5);
  });

  it('leaves code fences and inline code alone', () => {
    const body = '`[[Old Name]]`\n```\n[[Old Name]]\n```\n[[Old Name]]';
    expect(rewriteWikilinks(body, from, to).body).toBe(
      '`[[Old Name]]`\n```\n[[Old Name]]\n```\n[[New Name]]',
    );
  });

  it('only rewrites path links when moving without a title change', () => {
    const body = '[[Old Name]] [[Projects/Old Name]]';
    const r = rewriteWikilinks(body, from, 'Elsewhere/Old Name.md');
    expect(r.body).toBe('[[Old Name]] [[Elsewhere/Old Name]]');
    expect(r.count).toBe(1);
  });

  it('is a no-op with count 0 when nothing matches', () => {
    expect(rewriteWikilinks('[[A]] text', from, to)).toEqual({ body: '[[A]] text', count: 0 });
  });

  it("bareAs 'path': bare title links get the new path (another note owns the new title)", () => {
    const body = '[[Old Name]] [[old name.md#H|alias]] ![[Old Name]] [[Projects/Old Name]] [[X]]';
    const r = rewriteWikilinks(body, from, to, { bareAs: 'path' });
    expect(r.body).toBe(
      '[[Archive/New Name]] [[Archive/New Name.md#H|alias]] ![[Archive/New Name]] [[Archive/New Name]] [[X]]',
    );
    expect(r.count).toBe(4);
  });

  it("bareAs 'path' also rewrites bare links on a pure move (the title no longer resolves here)", () => {
    const r = rewriteWikilinks('[[Old Name]]', from, 'Elsewhere/Old Name.md', { bareAs: 'path' });
    expect(r.body).toBe('[[Elsewhere/Old Name]]');
  });

  it("bareAs 'title' is the default", () => {
    expect(rewriteWikilinks('[[Old Name]]', from, to, { bareAs: 'title' })).toEqual(
      rewriteWikilinks('[[Old Name]]', from, to),
    );
  });
});

describe('formatDate / applyTemplate / dailyNotePath', () => {
  const d = new Date(2026, 0, 5, 9, 7, 3); // Mon 5 Jan 2026 09:07:03 local

  it('formats tokens', () => {
    expect(formatDate(d, 'YYYY-MM-DD')).toBe('2026-01-05');
    expect(formatDate(d, 'D/M/YY HH:mm:ss')).toBe('5/1/26 09:07:03');
    expect(formatDate(d, 'dddd, MMMM D')).toBe('Monday, January 5');
    expect(formatDate(d, 'ddd MMM')).toBe('Mon Jan');
    expect(formatDate(d, '[week] YYYY')).toBe('week 2026');
  });

  it('substitutes template variables and keeps unknown ones', () => {
    const tpl = '# {{title}}\nCreated {{date}} {{time}}\n{{date:dddd}} {{unknown}}';
    expect(applyTemplate(tpl, { now: d, title: 'Plan' })).toBe(
      '# Plan\nCreated 2026-01-05 09:07\nMonday {{unknown}}',
    );
  });

  it('builds the daily note path from vault settings', () => {
    expect(dailyNotePath(DEFAULT_VAULT_SETTINGS, d)).toBe('Journal/2026-01-05.md');
    expect(
      dailyNotePath({ ...DEFAULT_VAULT_SETTINGS, dailyFolder: '', dailyFormat: 'YYYY/MM/DD' }, d),
    ).toBe('2026/01/05.md');
  });
});

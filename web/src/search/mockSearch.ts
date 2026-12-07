/**
 * Full-text search for the dev-only mock API (mock/server.ts): every query term must occur, as
 * a case-insensitive substring, in the title, path, tags or body. Title matches weigh 3, tags
 * 2, path and body 1, like the real index. Imported only by the mock, so never bundled.
 */
import type { NoteMeta, SearchHit, SearchRes } from '@notes/core';

const SNIPPET = 160;

const plain = (md: string) =>
  md
    .replace(/!?\[\[([^\]|\n]+)\|([^\]\n]+)\]\]/g, '$2')
    .replace(/!?\[\[([^\]\n]+)\]\]/g, '$1')
    .replace(/\[([^\]\n]*)\]\([^)\n]*\)/g, '$1')
    .replace(/^[ \t]*(?:#{1,6}|>|[-*+]( \[[ x]\])?|\d+\.)[ \t]+/gm, '')
    .replace(/[*_`]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();

function occurrences(text: string, terms: string[]): [number, number][] {
  const lower = text.toLowerCase();
  const out: [number, number][] = [];
  for (const t of terms) {
    for (let i = lower.indexOf(t); i >= 0; i = lower.indexOf(t, i + t.length)) {
      out.push([i, i + t.length]);
    }
  }
  return out.sort((a, b) => a[0] - b[0]);
}

function snippetOf(text: string, terms: string[]) {
  const all = occurrences(text, terms);
  const first = all[0]?.[0] ?? 0;
  const start = Math.max(0, Math.min(first - 40, text.length - SNIPPET));
  const end = Math.min(text.length, start + SNIPPET);
  const pre = start > 0 ? '…' : '';
  const snippet = `${pre}${text.slice(start, end)}${end < text.length ? '…' : ''}`;
  const highlights = all
    .filter(([a, b]) => a >= start && b <= end)
    .map(([a, b]) => [a - start + pre.length, b - start + pre.length] as [number, number]);
  return { snippet, highlights };
}

export function mockSearch(
  notes: readonly { meta: NoteMeta; body: string }[],
  q: string,
  limit: number,
): SearchRes {
  const terms = [...new Set(q.toLowerCase().split(/\s+/).filter(Boolean))];
  const hits: SearchHit[] = [];
  for (const { meta, body } of notes) {
    const text = plain(body);
    const fields: [string, number][] = [
      [meta.title.toLowerCase(), 3],
      [meta.tags.join(' ').toLowerCase(), 2],
      [meta.path.toLowerCase(), 1],
      [text.toLowerCase(), 1],
    ];
    let score = 0;
    let all = true;
    for (const t of terms) {
      const s = fields.reduce((acc, [f, w]) => acc + (f.includes(t) ? w : 0), 0);
      if (!s) all = false;
      score += s;
    }
    if (all) hits.push({ note: meta, ...snippetOf(text, terms), score });
  }
  hits.sort((a, b) => b.score - a.score || a.note.path.localeCompare(b.note.path));
  const n = Number.isFinite(limit) ? Math.min(50, Math.max(1, Math.floor(limit))) : 20;
  return { hits: hits.slice(0, n) };
}

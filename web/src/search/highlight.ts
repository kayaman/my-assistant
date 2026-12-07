export type Segment = { text: string; hit: boolean };

/**
 * Slices `text` into plain and highlighted runs from [start, end) offsets. Ranges may arrive
 * unsorted, overlapping or out of bounds (they come from the server); the result never
 * contains empty runs. Render each run as a text node: never as HTML.
 */
export function highlightSegments(
  text: string,
  highlights: readonly (readonly [number, number])[],
): Segment[] {
  if (!text) return [];
  const ranges = highlights
    .map(([a, b]) => [Math.max(0, a), Math.min(text.length, b)] as [number, number])
    .filter(([a, b]) => b > a)
    .sort((x, y) => x[0] - y[0]);
  const merged: [number, number][] = [];
  for (const r of ranges) {
    const last = merged.at(-1);
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([r[0], r[1]]);
  }
  const out: Segment[] = [];
  let at = 0;
  for (const [a, b] of merged) {
    if (a > at) out.push({ text: text.slice(at, a), hit: false });
    out.push({ text: text.slice(a, b), hit: true });
    at = b;
  }
  if (at < text.length) out.push({ text: text.slice(at), hit: false });
  return out;
}

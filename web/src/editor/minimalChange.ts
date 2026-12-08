/**
 * The single change that turns `a` into `b`, trimmed to what differs (common prefix and
 * suffix kept), so replacing the editor's text with another device's version leaves the
 * cursor and scroll alone wherever the text didn't change. Undefined when they're equal.
 */
export function minimalChange(
  a: string,
  b: string,
): { from: number; to: number; insert: string } | undefined {
  if (a === b) return undefined;
  let start = 0;
  const max = Math.min(a.length, b.length);
  while (start < max && a.charCodeAt(start) === b.charCodeAt(start)) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a.charCodeAt(endA - 1) === b.charCodeAt(endB - 1)) {
    endA--;
    endB--;
  }
  return { from: start, to: endA, insert: b.slice(start, endB) };
}

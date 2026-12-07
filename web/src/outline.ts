export type Heading = { level: number; text: string; line: number };

/** ATX headings (`# Title`) of a markdown body, ignoring fenced code blocks. Lines are 1-based. */
export function outline(body: string): Heading[] {
  const out: Heading[] = [];
  let fence: string | undefined;
  const lines = body.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const f = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (f?.[1]) {
      if (!fence) fence = f[1];
      else if (f[1][0] === fence[0] && f[1].length >= fence.length) fence = undefined;
      continue;
    }
    if (fence) continue;
    const h = line.match(/^\s{0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/);
    if (h?.[1] && h[2]) out.push({ level: h[1].length, text: h[2], line: i + 1 });
  }
  return out;
}

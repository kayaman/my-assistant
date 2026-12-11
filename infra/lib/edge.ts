import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SOURCE = fileURLToPath(new URL('./spa-rewrite.js', import.meta.url));
const HOSTNAME = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

/**
 * The SPA's CloudFront Function (lib/spa-rewrite.js) with this stage's addresses filled in:
 * `home` is where the app is served, `legacy` the old addresses that redirect there.
 */
export function spaRewriteCode(home: string, legacy: readonly string[]): string {
  for (const h of [home, ...legacy]) {
    if (!HOSTNAME.test(h))
      throw new Error(`${JSON.stringify(h)} is not a plain lowercase hostname`);
  }
  if (legacy.includes(home)) throw new Error(`${home} cannot redirect to itself`);
  const src = readFileSync(SOURCE, 'utf8');
  const fill = (s: string, line: string, value: string) => {
    if (!s.includes(line)) throw new Error(`lib/spa-rewrite.js lost its line ${line}`);
    return s.replace(line, value);
  };
  return fill(
    fill(src, "var HOME = '';", `var HOME = ${JSON.stringify(home)};`),
    'var LEGACY = [];',
    `var LEGACY = ${JSON.stringify(legacy)};`,
  );
}

const ALLOWED = new Set(['http:', 'https:', 'mailto:']);

/**
 * The URL a markdown link may open, or undefined when it must not be clickable.
 *
 * Only http:, https: and mailto: pass. Anything with whitespace or control characters at the
 * edges, or control characters inside, is rejected outright rather than normalised: the URL
 * parser would quietly strip them, which is how `java\tscript:` becomes `javascript:`.
 * Relative links resolve against `base` (the page origin by default).
 */
export function safeHref(
  raw: string,
  base: string = globalThis.location?.origin,
): string | undefined {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point
  if (!raw || raw.trim() !== raw || /[\x00-\x1f\x7f]/.test(raw)) return undefined;
  let url: URL;
  try {
    url = new URL(raw, base);
  } catch {
    return undefined;
  }
  return ALLOWED.has(url.protocol) ? url.href : undefined;
}

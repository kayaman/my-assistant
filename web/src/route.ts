/** M9: a vault-wide view instead of a note, or the PWA share target (no vault yet). */
export type View = 'prompts' | 'skills' | 'trash' | 'tasks' | 'share';
/** The views of one vault (rail, sidebar). */
export type VaultView = Exclude<View, 'share'>;
export type Route = { vaultId?: string; noteId?: string; view?: View };

/**
 * `/v/<vaultId>`, `/v/<vaultId>/n/<noteId>`, `/v/<vaultId>/prompts|skills|trash|tasks` or
 * `/share`; anything else is the home route.
 */
export function parseRoute(pathname: string): Route {
  if (/^\/share\/?$/.test(pathname)) return { view: 'share' };
  const m = pathname.match(/^\/v\/([^/]+)(?:\/n\/([^/]+)|\/(prompts|skills|trash|tasks))?\/?$/);
  if (!m?.[1]) return {};
  const route: Route = { vaultId: decodeURIComponent(m[1]) };
  if (m[2]) route.noteId = decodeURIComponent(m[2]);
  if (m[3]) route.view = m[3] as View;
  return route;
}

export function formatRoute(route: Route): string {
  if (route.view === 'share') return '/share';
  if (!route.vaultId) return '/';
  const v = `/v/${encodeURIComponent(route.vaultId)}`;
  if (route.noteId) return `${v}/n/${encodeURIComponent(route.noteId)}`;
  return route.view ? `${v}/${route.view}` : v;
}

/** `/landing`: the public usage instructions, served without signing in (like `/`). */
export function isLandingPath(pathname: string): boolean {
  return /^\/landing\/?$/.test(pathname);
}

/** `/p/<token>`: a public note page, served without signing in. */
export function publicTokenOf(pathname: string): string | undefined {
  const m = pathname.match(/^\/p\/([^/]+)\/?$/);
  if (!m?.[1]) return undefined;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return undefined;
  }
}

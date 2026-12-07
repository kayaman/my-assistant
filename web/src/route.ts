export type Route = { vaultId?: string; noteId?: string };

/** `/v/<vaultId>` or `/v/<vaultId>/n/<noteId>`; anything else is the home route. */
export function parseRoute(pathname: string): Route {
  const m = pathname.match(/^\/v\/([^/]+)(?:\/n\/([^/]+))?\/?$/);
  if (!m?.[1]) return {};
  const route: Route = { vaultId: decodeURIComponent(m[1]) };
  if (m[2]) route.noteId = decodeURIComponent(m[2]);
  return route;
}

export function formatRoute(route: Route): string {
  if (!route.vaultId) return '/';
  const v = `/v/${encodeURIComponent(route.vaultId)}`;
  return route.noteId ? `${v}/n/${encodeURIComponent(route.noteId)}` : v;
}

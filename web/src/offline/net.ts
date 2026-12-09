/** fetch rejects with a TypeError when the request never reached a server (offline, DNS…). */
export const isNetworkError = (e: unknown): boolean => e instanceof TypeError;

/** The browser says it has no connection at all. */
export const browserOffline = (): boolean => globalThis.navigator?.onLine === false;

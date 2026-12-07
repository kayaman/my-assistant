import { useCallback, useEffect, useState } from 'react';
import { formatRoute, parseRoute, type Route } from '../route';

/** The URL is the source of truth for the open vault and note; back/forward just work. */
export function useRoute() {
  const [route, setRoute] = useState<Route>(() => parseRoute(location.pathname));

  useEffect(() => {
    const onPop = () => setRoute(parseRoute(location.pathname));
    addEventListener('popstate', onPop);
    return () => removeEventListener('popstate', onPop);
  }, []);

  const navigate = useCallback((next: Route, opts: { replace?: boolean } = {}) => {
    const url = formatRoute(next);
    if (url !== location.pathname) {
      if (opts.replace) history.replaceState(null, '', url);
      else history.pushState(null, '', url);
    }
    setRoute(next);
  }, []);

  return [route, navigate] as const;
}

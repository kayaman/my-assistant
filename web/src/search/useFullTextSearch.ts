import type { SearchHit } from '@notes/core';
import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { createDebouncedSearch, type SearchState } from './fullText';

export type FullTextResult = {
  status: SearchState<SearchHit[]>['status'];
  /** The latest completed hits; kept while a newer query loads so the list doesn't flicker. */
  hits: SearchHit[];
};

/** Server full-text hits for `query` in a vault, debounced 250 ms; stale responses dropped. */
export function useFullTextSearch(vaultId: string, query: string, limit = 20): FullTextResult {
  const [state, setState] = useState<FullTextResult>({ status: 'idle', hits: [] });
  const search = useRef<ReturnType<typeof createDebouncedSearch<SearchHit[]>> | null>(null);

  useEffect(() => {
    const s = createDebouncedSearch<SearchHit[]>({
      run: async (q, signal) => (await api.search(vaultId, q, { limit, signal })).hits,
      onState: (st) =>
        setState((prev) =>
          st.status === 'done'
            ? { status: 'done', hits: st.result }
            : st.status === 'idle'
              ? { status: 'idle', hits: [] }
              : { status: st.status, hits: prev.hits },
        ),
    });
    search.current = s;
    return () => s.dispose();
  }, [vaultId, limit]);

  useEffect(() => {
    search.current?.set(query);
  }, [query]);

  return state;
}

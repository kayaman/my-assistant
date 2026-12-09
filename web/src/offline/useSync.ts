/** M10: the sync engine's React side: one engine per signed-in user, and its status. */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { api } from '../api';
import { openLocalStore } from './store';
import { SyncEngine, type SyncStatus } from './sync';

/**
 * Creates and starts the engine for `userId` (null until mounted). `vaultIds` are kept in
 * sync, `active` first. Disposed and its database closed on unmount or a user change.
 */
export function useSyncEngine(
  userId: string,
  vaultIds: string[],
  active: string | undefined,
): SyncEngine | null {
  const [engine, setEngine] = useState<SyncEngine | null>(null);
  const vaults = useRef({ vaultIds, active });
  vaults.current = { vaultIds, active };

  useEffect(() => {
    const store = openLocalStore(userId);
    const e = new SyncEngine({ api, store, userId });
    e.setVaults(vaults.current.vaultIds, vaults.current.active);
    setEngine(e);
    e.start({ win: window, doc: document });
    return () => {
      e.dispose();
      store.close();
      setEngine(null);
    };
  }, [userId]);

  const key = vaultIds.join('\n');
  // biome-ignore lint/correctness/useExhaustiveDependencies: key stands for vaultIds
  useEffect(() => {
    engine?.setVaults(vaultIds, active);
  }, [engine, key, active]);

  return engine;
}

const initial = (): SyncStatus => ({
  online: globalThis.navigator?.onLine !== false,
  syncing: false,
  pending: 0,
});
let fallback: SyncStatus | undefined;

export function useSyncStatus(engine: SyncEngine | null): SyncStatus {
  return useSyncExternalStore(
    (onChange) => engine?.subscribe(onChange) ?? (() => {}),
    () => {
      if (engine) return engine.status;
      fallback ??= initial();
      return fallback;
    },
  );
}

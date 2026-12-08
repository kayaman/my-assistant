import { DEFAULT_VAULT_SETTINGS, type Role, type VaultSummary } from '@notes/core';

/** A VaultSummary with default M9 settings and no pins. */
export const vs = <R extends Role>(
  id: string,
  name: string,
  role: R,
  extra: Partial<Omit<VaultSummary, 'role'>> = {},
): VaultSummary & { role: R } => ({
  id,
  name,
  settings: { ...DEFAULT_VAULT_SETTINGS },
  pins: [],
  ...extra,
  role,
});

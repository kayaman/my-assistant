import type { VaultSummary } from '@notes/core';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { useT } from '../i18n';
import { isSharedVault, membersKey, ROLE_LABEL, roleWord } from './model';
import './sharing.css';

/** Two heads: the "shared with others" mark. */
export function PeopleIcon({ size = 14 }: { size?: number }) {
  return (
    <svg
      className="icon"
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M6 7.5a2.25 2.25 0 100-4.5 2.25 2.25 0 000 4.5zM1.75 13c.4-2.2 2.1-3.5 4.25-3.5s3.85 1.3 4.25 3.5M10.75 3.2a2.1 2.1 0 010 4.1M12 9.7c1.2.5 2 1.6 2.25 3.3" />
    </svg>
  );
}

/**
 * Shown next to the vault name when others can open the vault: it belongs to someone else,
 * or the owner has shared it. Owners need the member list to know, so it is fetched (and
 * shared with the Share dialog's cache).
 */
export function SharedBadge({ vault }: { vault: VaultSummary }) {
  const { t } = useT();
  const owner = vault.role === 'owner';
  const q = useQuery({
    queryKey: membersKey(vault.id),
    queryFn: () => api.members(vault.id),
    enabled: owner,
    staleTime: 60_000,
  });
  if (!isSharedVault(vault.role, q.data?.members.length)) return null;
  return (
    <span
      className="shared-badge"
      title={t('dialogs.sharing.badgeTitle', { role: ROLE_LABEL[vault.role] })}
    >
      <PeopleIcon size={13} />
      <span className="sr-only">{t('dialogs.sharing.badgeSr')}</span>
      {roleWord(vault.role)}
    </span>
  );
}

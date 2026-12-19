/**
 * M13 rail (56 px, left edge): brand (goes Home), Folders, Prompts, Skills, Search (the palette),
 * Tasks, Trash; at the bottom the sync status, the sun/moon theme button, Settings, the vault switcher and the account menu. On a phone the same
 * controls sit in a row at the bottom of the folder drawer (`row`).
 */
import { BRAND, type Me, type VaultSummary } from '@notes/core';
import { useT } from '../../i18n';
import type { SyncStatus } from '../../offline/sync';
import { offlineHint, onlineOnly } from '../../offline/ui';
import type { VaultView, View } from '../../route';
import type { ThemePrefs } from '../../theme';
import { BrandMark } from '../../ui/BrandMark';
import { Icon } from '../../ui/Icon';
import { LocaleToggle } from '../../ui/LocaleToggle';
import { Menu, type MenuItem } from '../../ui/Menu';
import { ThemeToggle } from '../../ui/ThemeToggle';
import { SyncChip } from './Status';

export const isMac =
  typeof navigator !== 'undefined' && /Mac|iP(hone|ad)/.test(navigator.platform ?? '');

type Props = {
  user: Me['user'];
  vault: VaultSummary | undefined;
  vaultItems: MenuItem[];
  view: View | undefined;
  /** The library's home (no note, no view) is on screen. */
  atHome?: boolean;
  onHome: () => void;
  foldersOpen: boolean;
  sync: SyncStatus;
  movingFolder?: boolean;
  onFailedFolders?: () => void;
  onToggleFolders: () => void;
  onSearch: () => void;
  onView: (view: VaultView) => void;
  onSettings: () => void;
  /** Appearance, for the sun/moon button; Workspace owns it so Settings stays in step. */
  theme?: ThemePrefs;
  onTheme?: (next: ThemePrefs) => void;
  /** Shown only when the app can be installed here (see src/pwa.ts). */
  onInstall?: () => void;
  onSignOut: () => void;
  onDeleteAccount: () => void;
  /** In the phone drawer: a row, without the brand and the Folders toggle. */
  row?: boolean;
};

export function initialsOf(name: string): string {
  return (
    name
      .split(/\s+/)
      .map((w) => w[0])
      .join('')
      .slice(0, 2)
      .toUpperCase() || '?'
  );
}

export function Rail(props: Props) {
  const offline = !props.sync.online;
  const { t } = useT();
  const offlineAttrs = offline ? { disabled: true, title: offlineHint() } : {};
  const account: MenuItem[] = [
    { heading: props.user.email },
    { label: t('note.rail.settingsMenu'), onSelect: props.onSettings },
    ...(props.onInstall ? [{ label: t('note.rail.install'), onSelect: props.onInstall }] : []),
    { label: t('note.rail.signOut'), onSelect: props.onSignOut },
    { separator: true },
    onlineOnly(
      { label: t('note.rail.deleteAccount'), onSelect: props.onDeleteAccount, danger: true },
      offline,
    ),
  ];
  const vaultLetter = (props.vault?.name ?? '?').trim().charAt(0).toUpperCase() || '?';
  return (
    <nav className={props.row ? 'rail rail-row' : 'rail'} aria-label={t('note.rail.app')}>
      <div className="rail-top">
        {!props.row && (
          <button
            type="button"
            className="rail-brand"
            aria-label={t('note.rail.brandHome', { brand: BRAND })}
            aria-current={props.atHome ? 'page' : undefined}
            title={t('note.rail.home')}
            onClick={props.onHome}
          >
            <BrandMark size={18} />
          </button>
        )}
        {!props.row && (
          <button
            type="button"
            className="rail-btn"
            aria-label={t('note.rail.folders')}
            aria-expanded={props.foldersOpen}
            title={props.foldersOpen ? t('note.rail.hideFolders') : t('note.rail.showFolders')}
            onClick={props.onToggleFolders}
          >
            <Icon name="sidebar" size={18} />
          </button>
        )}
        <button
          type="button"
          className="rail-btn"
          aria-label={t('note.rail.prompts')}
          aria-current={props.view === 'prompts' ? 'page' : undefined}
          title={t('note.rail.prompts')}
          onClick={() => props.onView('prompts')}
        >
          <Icon name="prompt" size={18} />
        </button>
        <button
          type="button"
          className="rail-btn"
          aria-label={t('note.rail.skills')}
          aria-current={props.view === 'skills' ? 'page' : undefined}
          title={t('note.rail.skills')}
          onClick={() => props.onView('skills')}
        >
          <Icon name="skill" size={18} />
        </button>
        <button
          type="button"
          className="rail-btn"
          aria-label={t('note.rail.anything')}
          aria-keyshortcuts={isMac ? 'Meta+K' : 'Control+K'}
          title={t('note.rail.anythingKey', { key: isMac ? '⌘K' : 'Ctrl K' })}
          onClick={props.onSearch}
        >
          <Icon name="search" size={18} />
        </button>
        <button
          type="button"
          className="rail-btn"
          aria-label={t('note.rail.tasks')}
          aria-current={props.view === 'tasks' ? 'page' : undefined}
          title={t('note.rail.tasks')}
          {...offlineAttrs}
          onClick={() => props.onView('tasks')}
        >
          <Icon name="check" size={18} />
        </button>
        <button
          type="button"
          className="rail-btn"
          aria-label={t('note.rail.trash')}
          aria-current={props.view === 'trash' ? 'page' : undefined}
          title={t('note.rail.trash')}
          {...offlineAttrs}
          onClick={() => props.onView('trash')}
        >
          <Icon name="trash" size={18} />
        </button>
      </div>
      <div className="rail-bottom">
        <SyncChip
          compact
          status={props.sync}
          movingFolder={props.movingFolder}
          onFailedFolders={props.onFailedFolders}
        />
        <LocaleToggle />
        {props.theme && props.onTheme && (
          <ThemeToggle prefs={props.theme} onChange={props.onTheme} />
        )}
        <button
          type="button"
          className="rail-btn"
          aria-label={t('note.rail.settings')}
          title={t('note.rail.settings')}
          onClick={props.onSettings}
        >
          <Icon name="gear" size={18} />
        </button>
        <Menu
          label={t('note.rail.library', { name: props.vault?.name ?? t('note.rail.libraryNone') })}
          buttonClassName="rail-vault"
          button={<span aria-hidden="true">{vaultLetter}</span>}
          items={props.vaultItems}
          align={props.row ? 'end' : 'start'}
        />
        <Menu
          label={t('note.rail.account', { name: props.user.name })}
          buttonClassName="avatar"
          button={<span aria-hidden="true">{initialsOf(props.user.name)}</span>}
          align={props.row ? 'end' : 'start'}
          items={account}
        />
      </div>
    </nav>
  );
}

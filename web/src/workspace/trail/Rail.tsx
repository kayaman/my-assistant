/**
 * M13 rail (56 px, left edge): brand (goes Home), Folders, Prompts, Skills, Search (the palette),
 * Tasks, Trash; at the bottom the sync status, the sun/moon theme button, Settings, the vault switcher and the account menu. On a phone the same
 * controls sit in a row at the bottom of the folder drawer (`row`).
 */
import { BRAND, type Me, type VaultSummary } from '@notes/core';
import type { SyncStatus } from '../../offline/sync';
import { OFFLINE_HINT, onlineOnly } from '../../offline/ui';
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
  const offlineAttrs = offline ? { disabled: true, title: OFFLINE_HINT } : {};
  const account: MenuItem[] = [
    { heading: props.user.email },
    { label: 'Settings…', onSelect: props.onSettings },
    ...(props.onInstall ? [{ label: 'Install app', onSelect: props.onInstall }] : []),
    { label: 'Sign out', onSelect: props.onSignOut },
    { separator: true },
    onlineOnly(
      { label: 'Delete account…', onSelect: props.onDeleteAccount, danger: true },
      offline,
    ),
  ];
  const vaultLetter = (props.vault?.name ?? '?').trim().charAt(0).toUpperCase() || '?';
  return (
    <nav className={props.row ? 'rail rail-row' : 'rail'} aria-label="App">
      <div className="rail-top">
        {!props.row && (
          <button
            type="button"
            className="rail-brand"
            aria-label={`${BRAND}: Home`}
            aria-current={props.atHome ? 'page' : undefined}
            title="Home"
            onClick={props.onHome}
          >
            <BrandMark size={18} />
          </button>
        )}
        {!props.row && (
          <button
            type="button"
            className="rail-btn"
            aria-label="Folders"
            aria-expanded={props.foldersOpen}
            title={props.foldersOpen ? 'Hide folders' : 'Show folders'}
            onClick={props.onToggleFolders}
          >
            <Icon name="sidebar" size={18} />
          </button>
        )}
        <button
          type="button"
          className="rail-btn"
          aria-label="Prompts"
          aria-current={props.view === 'prompts' ? 'page' : undefined}
          title="Prompts"
          onClick={() => props.onView('prompts')}
        >
          <Icon name="prompt" size={18} />
        </button>
        <button
          type="button"
          className="rail-btn"
          aria-label="Skills"
          aria-current={props.view === 'skills' ? 'page' : undefined}
          title="Skills"
          onClick={() => props.onView('skills')}
        >
          <Icon name="skill" size={18} />
        </button>
        <button
          type="button"
          className="rail-btn"
          aria-label="Go to or do anything"
          aria-keyshortcuts={isMac ? 'Meta+K' : 'Control+K'}
          title={`Go to or do anything (${isMac ? '⌘K' : 'Ctrl K'})`}
          onClick={props.onSearch}
        >
          <Icon name="search" size={18} />
        </button>
        <button
          type="button"
          className="rail-btn"
          aria-label="Tasks"
          aria-current={props.view === 'tasks' ? 'page' : undefined}
          title="Tasks"
          {...offlineAttrs}
          onClick={() => props.onView('tasks')}
        >
          <Icon name="check" size={18} />
        </button>
        <button
          type="button"
          className="rail-btn"
          aria-label="Trash"
          aria-current={props.view === 'trash' ? 'page' : undefined}
          title="Trash"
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
          aria-label="Settings"
          title="Settings"
          onClick={props.onSettings}
        >
          <Icon name="gear" size={18} />
        </button>
        <Menu
          label={`Library: ${props.vault?.name ?? 'none'}`}
          buttonClassName="rail-vault"
          button={<span aria-hidden="true">{vaultLetter}</span>}
          items={props.vaultItems}
          align={props.row ? 'end' : 'start'}
        />
        <Menu
          label={`Account: ${props.user.name}`}
          buttonClassName="avatar"
          button={<span aria-hidden="true">{initialsOf(props.user.name)}</span>}
          align={props.row ? 'end' : 'start'}
          items={account}
        />
      </div>
    </nav>
  );
}

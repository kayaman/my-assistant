import type { Note, NoteMeta } from '@notes/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  needsServerFor,
  OFFLINE_HINT,
  onlineOnly,
  remoteUpdate,
  shareAction,
  syncLabel,
  treeQueryFn,
} from '../src/offline/ui';
import type { MenuItem } from '../src/ui/Menu';
import { failureText } from '../src/workspace/NotePane';
import { QuickSwitcher } from '../src/workspace/QuickSwitcher';
import { VaultSettingsForm } from '../src/workspace/SettingsDialog';
import { newMenuItems, Sidebar } from '../src/workspace/Sidebar';
import { Rail } from '../src/workspace/trail/Rail';
import { SaveStatus } from '../src/workspace/trail/Status';
import { vs } from './fixtures';

const noop = () => {};

describe('sync status chip', () => {
  it('says offline, with the number of changes waiting', () => {
    expect(syncLabel({ online: false, syncing: false, pending: 0 })).toEqual({
      text: 'Offline',
      tone: 'offline',
    });
    expect(syncLabel({ online: false, syncing: false, pending: 1 }).text).toBe(
      'Offline · 1 change waiting',
    );
    expect(syncLabel({ online: false, syncing: true, pending: 3 }).text).toBe(
      'Offline · 3 changes waiting',
    );
  });

  it('says syncing while changes are on their way, and synced once there are none', () => {
    expect(syncLabel({ online: true, syncing: true, pending: 2 })).toEqual({
      text: 'Syncing…',
      tone: 'busy',
    });
    expect(syncLabel({ online: true, syncing: false, pending: 2 }).text).toBe('Syncing…');
    expect(syncLabel({ online: true, syncing: false, pending: 0, lastSyncedAt: 1 })).toEqual({
      text: 'Synced',
      tone: 'ok',
    });
    // The background poll every 30 s doesn't flash "Syncing…".
    expect(syncLabel({ online: true, syncing: true, pending: 0, lastSyncedAt: 1 }).text).toBe(
      'Synced',
    );
  });

  it('counts writes the server refused instead of saying Syncing… forever', () => {
    expect(
      syncLabel({ online: true, syncing: false, pending: 0, failed: 2, lastSyncedAt: 1 }),
    ).toEqual({ text: '2 couldn’t sync', tone: 'error' });
    expect(syncLabel({ online: true, syncing: true, pending: 0, failed: 1 }).text).toBe(
      '1 couldn’t sync',
    );
    expect(syncLabel({ online: true, syncing: false, pending: 1, failed: 1 }).text).toBe(
      'Syncing…',
    );
    expect(syncLabel({ online: false, syncing: false, pending: 0, failed: 1 }).text).toBe(
      'Offline · 1 couldn’t sync',
    );
  });

  it('says how many attachments are still downloading for offline use (M11b)', () => {
    const base = { online: true, syncing: false, pending: 0, lastSyncedAt: 1 };
    expect(syncLabel({ ...base, downloading: 3 })).toEqual({
      text: 'Downloading 3 attachments…',
      tone: 'busy',
    });
    expect(syncLabel({ ...base, downloading: 1 }).text).toBe('Downloading 1 attachment…');
    expect(syncLabel({ ...base, downloading: 0 }).text).toBe('Synced');
    // Sending changes comes first; offline nothing downloads.
    expect(syncLabel({ ...base, pending: 1, downloading: 3 }).text).toBe('Syncing…');
    expect(syncLabel({ ...base, online: false, downloading: 3 }).text).toBe('Offline');
  });

  it('explains a refused note in its bar', () => {
    expect(failureText({ status: 403, code: 'forbidden', message: '' })).toMatch(
      /no longer edit this library/,
    );
    expect(failureText({ status: 413, code: 'too_large', message: '' })).toMatch(/too large/);
    expect(failureText({ status: 400, code: 'invalid_path', message: '' })).toMatch(/invalid_path/);
  });

  it('is the rail’s status dot (text as tooltip), and a queued save reads as saved on this device', () => {
    const html = renderToStaticMarkup(
      <>
        <Rail
          user={{ id: 'u', email: 'a@b.c', name: 'A B' }}
          vault={vs('v', 'V', 'owner')}
          vaultItems={[]}
          view={undefined}
          foldersOpen
          sync={{ online: false, syncing: false, pending: 2 }}
          onToggleFolders={noop}
          onSearch={noop}
          onView={noop}
          onSignOut={noop}
          onDeleteAccount={noop}
          onSettings={noop}
          onHome={noop}
        />
        <SaveStatus status="queued" online={false} onRetry={noop} />
      </>,
    );
    expect(html).toContain('Offline · 2 changes waiting');
    expect(html).toContain('title="Offline · 2 changes waiting. Changes made offline');
    expect(html).toContain('Saved on this device');
  });

  it('a failed save offers Try again (never “Retry”)', () => {
    const html = renderToStaticMarkup(<SaveStatus status="error" online onRetry={noop} />);
    expect(html).toContain('Couldn’t save');
    expect(html).toContain('Try again');
    expect(html).not.toContain('Retry');
  });

  it('the rail’s Tasks and Trash are disabled offline', () => {
    const html = renderToStaticMarkup(
      <Rail
        user={{ id: 'u', email: 'a@b.c', name: 'A B' }}
        vault={vs('v', 'V', 'owner')}
        vaultItems={[]}
        view={undefined}
        foldersOpen={false}
        sync={{ online: false, syncing: false, pending: 0 }}
        onToggleFolders={noop}
        onSearch={noop}
        onView={noop}
        onSignOut={noop}
        onDeleteAccount={noop}
        onSettings={noop}
        onHome={noop}
      />,
    );
    expect(html).toMatch(/aria-label="Tasks"[^>]*disabled/);
    expect(html).toMatch(/aria-label="Trash"[^>]*disabled/);
    expect(html).toContain('aria-label="Folders" aria-expanded="false"');
  });
});

describe('online-only actions', () => {
  it('Share… is disabled offline and for a note that only exists on this device', () => {
    expect(needsServerFor(false, 'n1')).toBe(false);
    expect(needsServerFor(true, 'n1')).toBe(true);
    expect(needsServerFor(false, 'tmp-1')).toBe(true);
    expect(shareAction(noop, needsServerFor(false, 'n1'))).toEqual({
      label: 'Share…',
      onSelect: noop,
    });
    for (const [offline, id] of [
      [true, 'n1'],
      [false, 'tmp-1'],
    ] as const) {
      expect(shareAction(noop, needsServerFor(offline, id))).toMatchObject({
        label: 'Share…',
        disabled: true,
        hint: OFFLINE_HINT,
      });
    }
  });

  it('are disabled offline with a tooltip, and untouched online', () => {
    const item = { label: 'Move to trash', onSelect: noop };
    expect(onlineOnly(item, false)).toBe(item);
    expect(onlineOnly(item, true)).toEqual({ ...item, disabled: true, hint: OFFLINE_HINT });
  });

  const n = (id: string, path: string): NoteMeta => ({
    id,
    path,
    title: path,
    tags: [],
    version: 1,
    updatedAt: '',
    updatedBy: '',
  });

  function sidebar(offline: boolean, role: 'owner' | 'viewer' = 'owner') {
    const vault = vs('v', 'Personal', role);
    return renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <Sidebar
          vaults={[vault]}
          vault={vault}
          tree={{ folders: ['Empty'], notes: [n('a', 'A.md')] }}
          treeError={null}
          tags={[]}
          tagFilter={undefined}
          currentNoteId={undefined}
          currentPath={undefined}
          canEdit={role !== 'viewer'}
          offline={offline}
          onDaily={noop}
          onView={noop}
          onSwitchVault={noop}
          onNewVault={noop}
          onRenameVault={noop}
          onNewNote={noop}
          onNewFolder={noop}
          onDeleteFolder={noop}
          onOpenNote={noop}
          onTag={noop}
          onClose={noop}
        />
      </QueryClientProvider>,
    );
  }
  const tag = (html: string, needle: string) =>
    [...html.matchAll(/<button[^>]*>/g)].map((m) => m[0]).find((b) => b.includes(needle)) ?? '';

  it('sidebar: tasks and trash are disabled offline; the New menu is not', () => {
    const off = sidebar(true);
    expect(off).toMatch(/<button[^>]*disabled=""[^>]*title="Not available offline"[^>]*>.*?Tasks/);
    expect(off).toMatch(/<button[^>]*disabled=""[^>]*title="Not available offline"[^>]*>.*?Trash/);
    expect(tag(off, 'aria-label="Delete empty folder Empty"')).not.toContain('disabled');
    expect(tag(off, 'aria-label="New"')).not.toContain('disabled');

    const on = sidebar(false);
    expect(tag(on, 'aria-label="New"')).not.toContain('disabled');
  });

  it('the New menu: notes, prompts, folders and today’s note work offline; uploads do not', () => {
    const items = (offline: boolean) =>
      newMenuItems({
        folder: 'Jobs',
        offline,
        onNote: noop,
        onPrompt: noop,
        onSkill: noop,
        onFolder: noop,
        onDaily: noop,
        onUpload: noop,
      }).filter((i): i is Extract<MenuItem, { label: string }> => 'label' in i);
    const off = items(true);
    expect(off.map((i) => i.label)).toEqual([
      'Note',
      'Prompt',
      'Skill',
      'Today’s note',
      'Folder…',
      'Upload files…',
    ]);
    expect(off.filter((i) => i.disabled).map((i) => i.label)).toEqual(['Upload files…']);
    expect(off[0]?.hint).toBe('in “Jobs”');
    expect(items(false).some((i) => i.disabled)).toBe(false);
  });

  it('sidebar: viewers get no folder actions, online or offline', () => {
    for (const offline of [true, false]) {
      const html = sidebar(offline, 'viewer');
      expect(tag(html, 'aria-label="New folder"')).toBe('');
      expect(tag(html, 'aria-label="Delete empty folder Empty"')).toBe('');
    }
  });

  it('vault settings can’t be saved offline (appearance stays local)', () => {
    const html = renderToStaticMarkup(
      <VaultSettingsForm
        vault={vs('v', 'Personal', 'owner')}
        notes={[]}
        offline
        onSave={async () => undefined}
      />,
    );
    expect(tag(html, 'type="submit"')).toContain('disabled');
    expect(html).toContain(OFFLINE_HINT);
  });

  it('search falls back to titles only, without asking the server', () => {
    const html = renderToStaticMarkup(
      <QuickSwitcher
        vaultId="v"
        notes={[n('a', 'Alpha.md')]}
        canCreate
        offline
        onOpen={noop}
        onCreate={noop}
        onClose={noop}
      />,
    );
    expect(html).toContain('Offline: searching note titles only.');
    expect(html).not.toContain('searches note text only');
  });
});

describe('another device edits the open note', () => {
  const note = (version: number, body = 'theirs'): Note => ({
    id: 'n',
    path: 'n.md',
    title: 'n',
    tags: [],
    version,
    updatedAt: '',
    updatedBy: 'other',
    body,
  });

  it('updates the editor in place when it holds no local changes', () => {
    expect(remoteUpdate({ hasLocalChanges: false, version: 3, text: 'mine' }, note(4))).toBe(
      'replace',
    );
  });
  it('leaves unsaved local changes alone (the save will 409 into the conflict flow)', () => {
    expect(remoteUpdate({ hasLocalChanges: true, version: 3, text: 'mine' }, note(4))).toBe(
      'ignore',
    );
  });
  it('ignores versions the editor already has (its own saves, renames, restores)', () => {
    expect(remoteUpdate({ hasLocalChanges: false, version: 4, text: 'x' }, note(4))).toBe('ignore');
    expect(
      remoteUpdate({ hasLocalChanges: false, version: 3, text: 'same' }, note(4, 'same')),
    ).toBe('adopt');
  });
});

describe('vault tree, local first', () => {
  const tree = { folders: [], notes: [] };
  it('syncs when online, then reads the local copy', async () => {
    const calls: string[] = [];
    const engine = {
      online: true,
      sync: async () => void calls.push('sync'),
      readTree: async () => {
        calls.push('read');
        return tree;
      },
    };
    expect(await treeQueryFn(engine, 'v', async () => tree)()).toBe(tree);
    expect(calls).toEqual(['sync', 'read']);
  });
  it('offline: the local copy, or the network error when there is none', async () => {
    const engine = { online: false, sync: async () => {}, readTree: async () => undefined };
    await expect(
      treeQueryFn(engine, 'v', async () => {
        throw new TypeError('Failed to fetch');
      })(),
    ).rejects.toBeInstanceOf(TypeError);
  });
});

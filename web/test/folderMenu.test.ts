import { describe, expect, it, vi } from 'vitest';
import { OFFLINE_HINT } from '../src/offline/ui';
import type { MenuItem } from '../src/ui/Menu';
import { folderMenuItems } from '../src/workspace/Sidebar';

const noop = () => {};
const labels = (items: MenuItem[]) =>
  items.map((i) => ('label' in i ? i.label : 'separator' in i ? '—' : i.heading));

describe('folder menu: new note and delete', () => {
  it('an editor gets New note here first and Delete folder… last, in red', () => {
    const onNewNote = vi.fn();
    const onDelete = vi.fn();
    const items = folderMenuItems('Work', false, noop, undefined, {
      onMove: noop,
      onRename: noop,
      onNewNote,
      onDelete,
    });
    expect(labels(items)).toEqual([
      'New note here',
      'Rename folder…',
      'Move to folder…',
      '—',
      'Download folder (.zip)',
      '—',
      'Delete folder…',
    ]);
    const del = items[items.length - 1];
    expect(del && 'danger' in del && del.danger).toBe(true);
    for (const i of items) if ('onSelect' in i) i.onSelect();
    expect(onNewNote).toHaveBeenCalledWith('Work');
    expect(onDelete).toHaveBeenCalledWith('Work');
  });

  it('offline, Delete folder… waits for the connection; a new note does not', () => {
    const items = folderMenuItems('Work', true, noop, undefined, {
      onMove: noop,
      onRename: noop,
      onNewNote: noop,
      onDelete: noop,
    });
    const byLabel = (l: string) => items.find((i) => 'label' in i && i.label === l);
    expect(byLabel('Delete folder…')).toMatchObject({ disabled: true, hint: OFFLINE_HINT });
    expect(byLabel('New note here')).not.toHaveProperty('disabled');
    // An empty folder is deleted offline too (the sync engine queues it).
    const empty = folderMenuItems('Work', true, noop, undefined, {
      onMove: noop,
      onRename: noop,
      onDelete: noop,
      empty: true,
    });
    expect(empty.find((i) => 'label' in i && i.label === 'Delete folder…')).not.toHaveProperty(
      'disabled',
    );
  });
});

describe('folder menu: a skill', () => {
  it('a skill folder can be downloaded for Claude, online only', () => {
    const onSkillZip = vi.fn();
    const items = folderMenuItems('Skills/pdf', false, noop, undefined, undefined, onSkillZip);
    expect(labels(items)).toEqual(['Download folder (.zip)', 'Download for Claude (.zip)']);
    const item = items[1];
    if (item && 'onSelect' in item) item.onSelect();
    expect(onSkillZip).toHaveBeenCalledWith('Skills/pdf');
    const off = folderMenuItems('Skills/pdf', true, noop, undefined, undefined, onSkillZip);
    expect(off[1]).toMatchObject({ disabled: true, hint: OFFLINE_HINT });
  });
});

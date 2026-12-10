import type { TreeFile } from '@notes/core';
import { describe, expect, it, vi } from 'vitest';
import { fileMenuItems } from '../src/files/fileMenu';
import { OFFLINE_HINT } from '../src/offline/ui';

const file: TreeFile = {
  id: 'f1',
  name: 'photo.png',
  folder: 'Trips',
  size: 10,
  contentType: 'image/png',
};
const acts = () => ({
  open: vi.fn(),
  download: vi.fn(),
  share: vi.fn(),
  move: vi.fn(),
  trash: vi.fn(),
});
const labels = (items: ReturnType<typeof fileMenuItems>) =>
  items.map((i) => ('label' in i ? i.label : 'separator' in i ? '—' : i.heading));

describe('attachment menu in the tree', () => {
  it('an editor can open, download, share, move and trash it', () => {
    const a = acts();
    const items = fileMenuItems(
      file,
      { canEdit: true, offline: false, held: false, canShare: true },
      a,
    );
    expect(labels(items)).toEqual([
      'Open',
      'Download',
      'Share…',
      '—',
      'Move to folder…',
      'Move to trash',
    ]);
    const trash = items.find((i) => 'label' in i && i.label === 'Move to trash');
    expect(trash && 'danger' in trash && trash.danger).toBe(true);
    for (const i of items) if ('onSelect' in i) i.onSelect();
    expect(a.open).toHaveBeenCalledWith(file);
    expect(a.download).toHaveBeenCalledWith(file);
    expect(a.share).toHaveBeenCalledWith(file);
    expect(a.move).toHaveBeenCalledWith(file);
    expect(a.trash).toHaveBeenCalledWith(file);
  });

  it('a viewer only opens, downloads and shares; no Share where the browser can’t share files', () => {
    const items = fileMenuItems(
      file,
      { canEdit: false, offline: false, held: false, canShare: false },
      acts(),
    );
    expect(labels(items)).toEqual(['Open', 'Download']);
  });

  it('offline, only a file kept on the device opens or shares; changes need the server', () => {
    const off = fileMenuItems(
      file,
      { canEdit: true, offline: true, held: false, canShare: true },
      acts(),
    );
    for (const i of off)
      if ('label' in i)
        expect([i.label, i.disabled, i.hint]).toEqual([i.label, true, OFFLINE_HINT]);
    const kept = fileMenuItems(
      file,
      { canEdit: true, offline: true, held: true, canShare: true },
      acts(),
    );
    const state = Object.fromEntries(
      kept
        .filter((i) => 'label' in i)
        .map((i) => ['label' in i ? i.label : '', 'disabled' in i && !!i.disabled]),
    );
    expect(state).toEqual({
      Open: false,
      Download: false,
      'Share…': false,
      'Move to folder…': true,
      'Move to trash': true,
    });
  });
});

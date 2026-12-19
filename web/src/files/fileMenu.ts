/**
 * The actions on an attachment in the sidebar tree (the tree replaced the separate
 * Attachments list). Offline, a file kept on this device still opens and shares; moving and
 * trashing need the server.
 */
import type { TreeFile } from '@notes/core';
import { t } from '../i18n';
import { onlineOnly } from '../offline/ui';
import type { MenuItem } from '../ui/Menu';

type Acts = Record<'open' | 'download' | 'share' | 'move' | 'trash', (file: TreeFile) => void>;

export function fileMenuItems(
  file: TreeFile,
  s: { canEdit: boolean; offline: boolean; held: boolean; canShare: boolean },
  a: Acts,
): MenuItem[] {
  const away = s.offline && !s.held;
  const items: MenuItem[] = [
    onlineOnly({ label: t('common.open'), onSelect: () => a.open(file) }, away),
    onlineOnly({ label: t('note.file.download'), onSelect: () => a.download(file) }, away),
  ];
  if (s.canShare)
    items.push(onlineOnly({ label: t('note.share'), onSelect: () => a.share(file) }, away));
  if (s.canEdit) {
    items.push(
      { separator: true },
      onlineOnly({ label: t('note.file.moveToFolder'), onSelect: () => a.move(file) }, s.offline),
      onlineOnly(
        { label: t('note.file.moveToTrash'), danger: true, onSelect: () => a.trash(file) },
        s.offline,
      ),
    );
  }
  return items;
}

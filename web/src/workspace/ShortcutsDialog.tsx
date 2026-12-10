import { COMMANDS, OTHER_SHORTCUTS, type Platform, shortcutLabel } from '../commands';
import { Modal } from '../ui/Modal';

/** Every shortcut of the command registry, plus the ones that aren't palette actions. */
export function shortcutRows(): { label: string; shortcut: string }[] {
  const fromRegistry = COMMANDS.filter((c) => c.shortcut).map((c) => ({
    label: typeof c.label === 'string' ? c.label : c.id,
    shortcut: c.shortcut as string,
  }));
  return [...OTHER_SHORTCUTS, ...fromRegistry];
}

/** M13: the keyboard shortcuts list (`?`, or the palette's "Show keyboard shortcuts"). */
export function ShortcutsDialog({
  platform,
  onClose,
}: {
  platform: Platform;
  onClose: () => void;
}) {
  return (
    <Modal title="Keyboard shortcuts" onClose={onClose} className="shortcuts-dialog">
      <table className="shortcuts-table">
        <tbody>
          {shortcutRows().map((r) => (
            <tr key={r.shortcut}>
              <th scope="row">{r.label}</th>
              <td>
                <kbd>{shortcutLabel(r.shortcut, platform)}</kbd>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="modal-text shortcuts-note">
        Type <kbd>&gt;</kbd> in the palette to find every action.
      </p>
    </Modal>
  );
}

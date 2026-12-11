/**
 * iPhone and iPad have no install prompt for web apps: Safari adds them to the Home Screen from
 * its Share menu. This says how, in the words Safari itself uses.
 */
import { BRAND } from '@notes/core';
import { Modal } from '../ui/Modal';

export function InstallIosDialog({ onClose }: { onClose: () => void }) {
  return (
    <Modal title={`Install ${BRAND} on this device`} onClose={onClose}>
      <ol className="install-steps">
        <li>
          Tap <strong>Share</strong> in Safari’s toolbar (the square with an arrow pointing up).
        </li>
        <li>
          Scroll down and tap <strong>Add to Home Screen</strong>.
        </li>
        <li>
          Tap <strong>Add</strong>. {BRAND} then opens from its icon, full screen, and works
          offline.
        </li>
      </ol>
      <div className="modal-actions">
        <button type="button" className="btn btn-primary" onClick={onClose}>
          Done
        </button>
      </div>
    </Modal>
  );
}

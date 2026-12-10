/** "Go to heading": the outline of the active note (was the right panel's outline). */
import type { Heading } from '../../outline';
import { Modal } from '../../ui/Modal';

export function OutlineDialog({
  headings,
  onGo,
  onClose,
}: {
  headings: Heading[];
  onGo: (line: number) => void;
  onClose: () => void;
}) {
  return (
    <Modal title="Go to heading" onClose={onClose}>
      {headings.length === 0 ? (
        <p className="modal-text">This note has no headings yet. Start a line with # to add one.</p>
      ) : (
        <ul className="outline">
          {headings.map((h) => (
            <li key={`${h.line}`} style={{ '--level': h.level - 1 } as React.CSSProperties}>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  // After the dialog has handed focus back, so the editor keeps it.
                  setTimeout(() => onGo(h.line), 0);
                }}
              >
                {h.text}
              </button>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

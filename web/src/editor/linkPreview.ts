/**
 * M13 link previews in the editor. With a mouse, resting on a `[[wikilink]]` chip for 350 ms
 * asks the host to show a preview card anchored to the chip; leaving the chip, scrolling or
 * typing closes it. On touch, a long-press (500 ms, cancelled by moving more than 8 px) asks
 * for a peek sheet instead, and the tap that ends the long-press doesn't follow the link.
 *
 * The extension owns only the timing and the pointer rules; the card and the sheet are React
 * (LinkPreviewCard, PeekSheet), reached through `host`, which the caller keeps current.
 */
import { type Extension, Prec } from '@codemirror/state';
import { type EditorView, ViewPlugin } from '@codemirror/view';

export type PreviewRequest = {
  /** The text inside the brackets: `Target`, `Target|alias`, `Target#heading`. */
  raw: string;
  /** The chip, to anchor the card to. */
  anchor: HTMLElement;
};

export type LinkPreviewHost = {
  /** The pointer rested on a chip: show its card. */
  show: (req: PreviewRequest) => void;
  /** The pointer left the chip: close after a grace period unless it moved into the card. */
  leave: () => void;
  /** Close now (scroll, typing, a click on the link). */
  hide: () => void;
  /** Touch long-press on a chip: open the peek sheet. */
  peek: (req: PreviewRequest) => void;
};
export type LinkPreviewHostRef = { current: LinkPreviewHost | undefined };

export const HOVER_DELAY = 350;
export const LONG_PRESS = 500;
export const MOVE_TOLERANCE = 8;
/** After a long-press, the mouse events the browser sends for the same touch are ignored. */
const SUPPRESS_MS = 800;

const chipOf = (t: EventTarget | null): HTMLElement | null =>
  t instanceof Element ? t.closest<HTMLElement>('.cm-wikilink') : null;

const pointerType = (e: Event) => (e as PointerEvent).pointerType || 'mouse';

/** Mouse and pen only, on a device whose main pointer is fine (no hover cards on touch). */
function finePointer(e: Event): boolean {
  if (pointerType(e) === 'touch') return false;
  if (typeof matchMedia !== 'function') return true;
  return !matchMedia('(pointer: coarse)').matches || matchMedia('(any-pointer: fine)').matches;
}

export function linkPreview(host: LinkPreviewHostRef): Extension {
  const plugin = ViewPlugin.fromClass(
    class {
      hoverTimer: ReturnType<typeof setTimeout> | undefined;
      hoverChip: HTMLElement | null = null;
      shown = false;
      pressTimer: ReturnType<typeof setTimeout> | undefined;
      pressAt: { x: number; y: number } | undefined;
      suppressUntil = 0;
      onScroll = () => this.close();

      constructor(readonly view: EditorView) {
        view.scrollDOM.addEventListener('scroll', this.onScroll, { passive: true });
        addEventListener('scroll', this.onScroll, { passive: true, capture: true });
      }

      clearHover() {
        clearTimeout(this.hoverTimer);
        this.hoverTimer = undefined;
        this.hoverChip = null;
      }
      close() {
        this.clearHover();
        if (this.shown) {
          this.shown = false;
          host.current?.hide();
        }
      }
      cancelPress() {
        clearTimeout(this.pressTimer);
        this.pressTimer = undefined;
        this.pressAt = undefined;
      }

      over(e: PointerEvent) {
        const chip = chipOf(e.target);
        if (!chip?.dataset.target || !finePointer(e)) return;
        if (chip === this.hoverChip) return;
        this.clearHover();
        this.hoverChip = chip;
        const raw = chip.dataset.target;
        this.hoverTimer = setTimeout(() => {
          this.hoverTimer = undefined;
          if (!chip.isConnected) return;
          this.shown = true;
          host.current?.show({ raw, anchor: chip });
        }, HOVER_DELAY);
      }
      out(e: PointerEvent) {
        const chip = chipOf(e.target);
        if (!chip || chip.contains(e.relatedTarget as Node | null)) return;
        const wasShown = this.shown;
        this.clearHover();
        if (wasShown) host.current?.leave();
      }

      down(e: PointerEvent) {
        const chip = chipOf(e.target);
        if (pointerType(e) !== 'touch') {
          if (chip) this.close(); // the click follows the link
          return;
        }
        this.cancelPress();
        if (!chip?.dataset.target) return;
        const raw = chip.dataset.target;
        this.pressAt = { x: e.clientX, y: e.clientY };
        this.pressTimer = setTimeout(() => {
          this.pressTimer = undefined;
          this.pressAt = undefined;
          this.suppressUntil = Date.now() + SUPPRESS_MS;
          host.current?.peek({ raw, anchor: chip });
        }, LONG_PRESS);
      }
      move(e: PointerEvent) {
        if (!this.pressAt) return;
        const dx = e.clientX - this.pressAt.x;
        const dy = e.clientY - this.pressAt.y;
        if (Math.hypot(dx, dy) > MOVE_TOLERANCE) this.cancelPress();
      }
      up() {
        // Released before the long-press fired: a tap, which follows the link as usual.
        this.cancelPress();
        // Ending a long-press: the mouse events for this touch come after the release.
        if (this.suppressed()) this.suppressUntil = Date.now() + SUPPRESS_MS;
      }
      suppressed(): boolean {
        return Date.now() < this.suppressUntil;
      }

      destroy() {
        this.clearHover();
        this.cancelPress();
        this.view.scrollDOM.removeEventListener('scroll', this.onScroll);
        removeEventListener('scroll', this.onScroll, { capture: true });
      }
    },
    {
      eventHandlers: {
        pointerover(e) {
          this.over(e);
        },
        pointerout(e) {
          this.out(e);
        },
        pointerdown(e) {
          this.down(e);
        },
        pointermove(e) {
          this.move(e);
        },
        pointerup() {
          this.up();
        },
        pointercancel() {
          this.cancelPress();
        },
        // The tap that ends a long-press must not also follow the link.
        mousedown(e) {
          if (this.suppressed() && chipOf(e.target)) {
            e.preventDefault();
            return true;
          }
          return false;
        },
        click(e) {
          if (this.suppressed() && chipOf(e.target)) {
            e.preventDefault();
            return true;
          }
          return false;
        },
        contextmenu(e) {
          // No system menu over a link being long-pressed.
          if (chipOf(e.target) && (this.pressTimer !== undefined || this.suppressed())) {
            e.preventDefault();
            return true;
          }
          return false;
        },
        keydown(e) {
          if (e.key === 'Escape' && this.shown) {
            this.close();
            return true;
          }
          this.close(); // typing
          return false;
        },
      },
    },
  );
  // Before livePreview's mousedown, which follows the link.
  return Prec.high(plugin);
}

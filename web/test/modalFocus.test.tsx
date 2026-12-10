// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Modal } from '../src/ui/Modal';

// Like a browser: showModal() moves focus to the first focusable element in the dialog.
let realShow: HTMLDialogElement['showModal'];
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  realShow = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
    this.setAttribute('open', '');
    this.querySelector<HTMLElement>('button, input')?.focus();
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.removeAttribute('open');
  };
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  HTMLDialogElement.prototype.showModal = realShow;
});

describe('Modal focus', () => {
  it('keeps focus on an autofocused field and gives it back to the opener on close', () => {
    const opener = document.createElement('button');
    document.body.append(opener);
    opener.focus();
    act(() =>
      root.render(
        <Modal title="Go to note" onClose={() => {}} hideTitle>
          {/* biome-ignore lint/a11y/noAutofocus: under test */}
          <input aria-label="Search" autoFocus />
        </Modal>,
      ),
    );
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Search');
    act(() => root.render(<></>));
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });
});

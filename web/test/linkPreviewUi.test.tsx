// @vitest-environment jsdom
/** M13: the link preview card, the touch peek sheet and the hook that drives them. */
import type { NoteMeta } from '@notes/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LinkPreviewHostRef } from '../src/editor/linkPreview';
import { placeCard, previewHint } from '../src/workspace/LinkPreviewCard';
import { PeekSheet } from '../src/workspace/PeekSheet';
import {
  LEAVE_GRACE,
  type LinkInteractionOptions,
  loadPreviewBody,
  notOfflineText,
  useLinkInteractions,
} from '../src/workspace/useLinkInteractions';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const alpha: NoteMeta = {
  id: 'a',
  path: 'Work/Alpha.md',
  title: 'Alpha',
  tags: [],
  version: 3,
  updatedAt: '',
  updatedBy: '',
};

let root: Root | undefined;
let el: HTMLDivElement;
beforeEach(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.removeAttribute('open');
  };
  el = document.createElement('div');
  document.body.append(el);
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  document.body.innerHTML = '';
  vi.useRealTimers();
});
async function render(node: React.ReactElement) {
  root = createRoot(el);
  await act(async () => root?.render(node));
}
const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)));

describe('preview text source', () => {
  it('reads the local copy first, without the network', async () => {
    const fetchRemote = vi.fn(async () => 'remote');
    const body = await loadPreviewBody('a', { readLocal: async () => 'local', fetchRemote });
    expect(body).toBe('local');
    expect(fetchRemote).not.toHaveBeenCalled();
  });

  it('falls back to the API when the note is not on this device', async () => {
    const body = await loadPreviewBody('a', {
      readLocal: async () => undefined,
      fetchRemote: async () => 'remote',
    });
    expect(body).toBe('remote');
  });

  it('offline and not on this device: says so', async () => {
    await expect(
      loadPreviewBody('a', { readLocal: async () => undefined, offline: true }),
    ).rejects.toThrow(notOfflineText());
  });
});

describe('card text and placement', () => {
  it('hints at the column a click opens', () => {
    expect(previewHint({ kind: 'note', title: 'A' }, 3)).toBe(
      'Click to open as column 3. Shift-click to replace this one.',
    );
    expect(previewHint({ kind: 'missing', name: 'Ideas' }, 3)).toBe(
      'No note called Ideas yet. Click to create it.',
    );
  });

  it('sits below the link, above it near the bottom, inside the window', () => {
    const win = { width: 800, height: 600 };
    const card = { width: 320, height: 160 };
    expect(placeCard({ top: 100, bottom: 120, left: 50 }, card, win)).toEqual({
      top: 128,
      left: 50,
    });
    expect(placeCard({ top: 500, bottom: 520, left: 700 }, card, win)).toEqual({
      top: 332,
      left: 472,
    });
  });
});

function Harness(props: { opts: LinkInteractionOptions; hostOut: { ref?: LinkPreviewHostRef } }) {
  const { overlay, host } = useLinkInteractions(props.opts);
  props.hostOut.ref = host;
  return <>{overlay}</>;
}

function setup(over: Partial<LinkInteractionOptions> = {}) {
  const opts: LinkInteractionOptions = {
    resolve: (raw) => (raw.startsWith('Alpha') ? alpha : undefined),
    loadBody: vi.fn(async () => '---\ntags: x\n---\n# Alpha\nThe **first** note, see [[Beta]].'),
    nextColumn: () => 2,
    follow: vi.fn(),
    openBeside: vi.fn(),
    ...over,
  };
  const out: { ref?: LinkPreviewHostRef } = {};
  const anchor = document.createElement('span');
  document.body.append(anchor);
  return { opts, out, anchor };
}
const card = () => document.querySelector<HTMLElement>('.link-card');

describe('hover card', () => {
  it('shows the title, the excerpt and the hint, and opens beside', async () => {
    const { opts, out, anchor } = setup();
    await render(<Harness opts={opts} hostOut={out} />);
    await act(async () => out.ref?.current?.show({ raw: 'Alpha', anchor }));
    await flush();
    const c = card();
    expect(c?.getAttribute('aria-label')).toBe('Preview of Alpha');
    expect(c?.querySelector('.link-card-title')?.textContent).toBe('Alpha');
    expect(c?.textContent).toContain('Alpha. The first note, see Beta.');
    expect(c?.textContent).toContain('Click to open as column 2. Shift-click to replace this one.');
    const beside = [...(c?.querySelectorAll('button') ?? [])].find(
      (b) => b.textContent === 'Open beside',
    );
    await act(async () => beside?.click());
    expect(opts.openBeside).toHaveBeenCalledWith('Alpha');
    expect(card()).toBeNull();
  });

  it('a missing note offers to create it, without Open beside', async () => {
    const { opts, out, anchor } = setup();
    await render(<Harness opts={opts} hostOut={out} />);
    await act(async () => out.ref?.current?.show({ raw: 'Ideas|my ideas', anchor }));
    expect(card()?.textContent).toContain('No note called Ideas yet. Click to create it.');
    expect(card()?.querySelector('button')).toBeNull();
    expect(opts.loadBody).not.toHaveBeenCalled();
  });

  it('offline without a local copy: says so in the card', async () => {
    const { opts, out, anchor } = setup({
      loadBody: async () => {
        throw new Error(notOfflineText());
      },
    });
    await render(<Harness opts={opts} hostOut={out} />);
    await act(async () => out.ref?.current?.show({ raw: 'Alpha', anchor }));
    await flush();
    expect(card()?.textContent).toContain(notOfflineText());
  });

  it('Esc closes it', async () => {
    const { opts, out, anchor } = setup();
    await render(<Harness opts={opts} hostOut={out} />);
    await act(async () => out.ref?.current?.show({ raw: 'Alpha', anchor }));
    await act(async () => {
      dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(card()).toBeNull();
  });

  it('leaving waits 150 ms, and moving into the card keeps it', async () => {
    vi.useFakeTimers();
    const { opts, out, anchor } = setup();
    await render(<Harness opts={opts} hostOut={out} />);
    await act(async () => out.ref?.current?.show({ raw: 'Alpha', anchor }));
    await act(async () => out.ref?.current?.leave());
    await act(async () => vi.advanceTimersByTime(LEAVE_GRACE - 50));
    expect(card()).not.toBeNull();
    // React's onPointerEnter listens for pointerover at the root.
    await act(async () => {
      card()?.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }));
    });
    await act(async () => vi.advanceTimersByTime(500));
    expect(card()).not.toBeNull();

    await act(async () => out.ref?.current?.leave());
    await act(async () => vi.advanceTimersByTime(LEAVE_GRACE + 10));
    expect(card()).toBeNull();
  });

  it('hide (scroll, typing) closes it at once', async () => {
    const { opts, out, anchor } = setup();
    await render(<Harness opts={opts} hostOut={out} />);
    await act(async () => out.ref?.current?.show({ raw: 'Alpha', anchor }));
    await act(async () => out.ref?.current?.hide());
    expect(card()).toBeNull();
  });
});

describe('peek sheet', () => {
  const sheet = () => document.querySelector<HTMLDialogElement>('dialog.peek-sheet');
  const button = (label: string) =>
    [...(sheet()?.querySelectorAll('button') ?? [])].find((b) => b.textContent === label);

  it('the hook opens it on a long-press; "Open as N" follows', async () => {
    const { opts, out, anchor } = setup({ nextColumn: () => 3 });
    await render(<Harness opts={opts} hostOut={out} />);
    await act(async () => out.ref?.current?.peek({ raw: 'Alpha', anchor }));
    await flush();
    expect(sheet()?.open).toBe(true);
    expect(sheet()?.textContent).toContain('The first note');
    // Scroll or typing don't close a modal sheet.
    await act(async () => out.ref?.current?.hide());
    expect(sheet()).not.toBeNull();
    expect(document.activeElement).toBe(button('Open as 3'));
    await act(async () => button('Open as 3')?.click());
    expect(opts.follow).toHaveBeenCalledWith('Alpha');
    expect(sheet()).toBeNull();
  });

  it('closes on Esc, on Close and on a backdrop tap', async () => {
    const onClose = vi.fn();
    await render(
      <PeekSheet
        content={{ kind: 'note', title: 'Alpha', excerpt: 'Hi' }}
        column={2}
        onFollow={vi.fn()}
        onClose={onClose}
      />,
    );
    await act(async () => {
      sheet()?.dispatchEvent(new Event('cancel', { cancelable: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    await act(async () => button('Close')?.click());
    expect(onClose).toHaveBeenCalledTimes(2);
    // The click that ends the long-press (it started on the link) does not close it.
    await act(async () => {
      sheet()?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(2);
    await act(async () => {
      sheet()?.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
      sheet()?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it('a missing note: "Create as N"', async () => {
    await render(
      <PeekSheet
        content={{ kind: 'missing', name: 'Ideas' }}
        column={2}
        onFollow={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(sheet()?.textContent).toContain('No note called Ideas yet.');
    expect(button('Create as 2')).toBeDefined();
  });
});

// @vitest-environment jsdom
/** M13: hover previews, touch peek and Shift-click on wikilink chips in the editor. */
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { EditorView } from '@codemirror/view';
import type { NoteMeta } from '@notes/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type LinkPreviewHost, linkPreview } from '../src/editor/linkPreview';
import { type LinkContext, livePreview } from '../src/editor/livePreview';
import { wikilinkSyntax } from '../src/editor/wikilinkSyntax';

const meta: NoteMeta = {
  id: 'a',
  path: 'Alpha.md',
  title: 'Alpha',
  tags: [],
  version: 1,
  updatedAt: '',
  updatedBy: '',
};

let view: EditorView;
let host: LinkPreviewHost & { [k: string]: ReturnType<typeof vi.fn> };
let links: LinkContext & { open: ReturnType<typeof vi.fn> };

beforeEach(() => {
  vi.useFakeTimers();
  host = { show: vi.fn(), leave: vi.fn(), hide: vi.fn(), peek: vi.fn() };
  links = {
    notes: () => [meta],
    resolve: (raw) => (raw === 'Alpha' ? meta : undefined),
    open: vi.fn(),
    tag: vi.fn(),
  };
  const parent = document.createElement('div');
  document.body.append(parent);
  view = new EditorView({
    parent,
    doc: 'See [[Alpha]] here.\n\nSecond line.',
    extensions: [
      markdown({ base: markdownLanguage, extensions: [wikilinkSyntax] }),
      livePreview({ current: links }),
      linkPreview({ current: host }),
    ],
  });
});
afterEach(() => {
  view.destroy();
  document.body.innerHTML = '';
  vi.useRealTimers();
});

const chip = () => view.dom.querySelector<HTMLElement>('.cm-wikilink') as HTMLElement;
function pointer(type: string, target: Element, o: Record<string, unknown> = {}) {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, ...o });
  for (const [k, v] of Object.entries(o)) {
    if (!(k in MouseEvent.prototype)) Object.defineProperty(e, k, { value: v });
  }
  target.dispatchEvent(e);
  return e;
}

describe('hover preview', () => {
  it('shows the card after 350 ms on a chip, with a mouse', () => {
    pointer('pointerover', chip(), { pointerType: 'mouse' });
    vi.advanceTimersByTime(300);
    expect(host.show).not.toHaveBeenCalled();
    vi.advanceTimersByTime(60);
    expect(host.show).toHaveBeenCalledWith({ raw: 'Alpha', anchor: chip() });
  });

  it('never shows for touch', () => {
    pointer('pointerover', chip(), { pointerType: 'touch' });
    vi.advanceTimersByTime(1000);
    expect(host.show).not.toHaveBeenCalled();
  });

  it('leaving before the delay cancels; leaving after asks the host to close', () => {
    pointer('pointerover', chip(), { pointerType: 'mouse' });
    pointer('pointerout', chip(), { pointerType: 'mouse', relatedTarget: view.contentDOM });
    vi.advanceTimersByTime(1000);
    expect(host.show).not.toHaveBeenCalled();
    expect(host.leave).not.toHaveBeenCalled();

    pointer('pointerover', chip(), { pointerType: 'mouse' });
    vi.advanceTimersByTime(400);
    pointer('pointerout', chip(), { pointerType: 'mouse', relatedTarget: document.body });
    expect(host.leave).toHaveBeenCalledOnce();
  });

  it('typing and scrolling close it', () => {
    pointer('pointerover', chip(), { pointerType: 'mouse' });
    vi.advanceTimersByTime(400);
    view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
    expect(host.hide).toHaveBeenCalledOnce();

    pointer('pointerover', document.body, { pointerType: 'mouse' });
    pointer('pointerover', chip(), { pointerType: 'mouse' });
    vi.advanceTimersByTime(400);
    view.scrollDOM.dispatchEvent(new Event('scroll'));
    expect(host.hide).toHaveBeenCalledTimes(2);
  });
});

describe('click modifiers', () => {
  it('a click follows; Shift-click says so', () => {
    pointer('mousedown', chip());
    expect(links.open).toHaveBeenLastCalledWith('Alpha', { shift: false });
    pointer('mousedown', chip(), { shiftKey: true });
    expect(links.open).toHaveBeenLastCalledWith('Alpha', { shift: true });
  });
});

describe('touch peek', () => {
  it('a long-press opens the peek, and its tap does not follow the link', () => {
    pointer('pointerdown', chip(), { pointerType: 'touch', clientX: 10, clientY: 10 });
    vi.advanceTimersByTime(520);
    expect(host.peek).toHaveBeenCalledWith({ raw: 'Alpha', anchor: chip() });
    pointer('pointerup', chip(), { pointerType: 'touch' });
    pointer('mousedown', chip());
    expect(links.open).not.toHaveBeenCalled();
  });

  it('a short tap follows the link as usual', () => {
    pointer('pointerdown', chip(), { pointerType: 'touch', clientX: 10, clientY: 10 });
    vi.advanceTimersByTime(150);
    pointer('pointerup', chip(), { pointerType: 'touch' });
    pointer('mousedown', chip());
    expect(host.peek).not.toHaveBeenCalled();
    expect(links.open).toHaveBeenCalledWith('Alpha', { shift: false });
  });

  it('moving more than 8 px cancels the long-press', () => {
    pointer('pointerdown', chip(), { pointerType: 'touch', clientX: 10, clientY: 10 });
    pointer('pointermove', chip(), { pointerType: 'touch', clientX: 10, clientY: 20 });
    vi.advanceTimersByTime(600);
    expect(host.peek).not.toHaveBeenCalled();
  });

  it('a small wobble does not', () => {
    pointer('pointerdown', chip(), { pointerType: 'touch', clientX: 10, clientY: 10 });
    pointer('pointermove', chip(), { pointerType: 'touch', clientX: 14, clientY: 14 });
    vi.advanceTimersByTime(600);
    expect(host.peek).toHaveBeenCalledOnce();
  });
});

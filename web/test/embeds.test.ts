// @vitest-environment jsdom
/** M11b: embeds read the copy kept on this device first, and say so when there is none offline. */
import { markdown } from '@codemirror/lang-markdown';
import { EditorView } from '@codemirror/view';
import type { FileMeta } from '@notes/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { embeds, type FileContext } from '../src/editor/embeds';

const file = (id: string, name: string, contentType = 'image/png'): FileMeta => ({
  id,
  name,
  folder: '',
  size: 10,
  contentType,
  status: 'ready',
  createdAt: '',
  createdBy: '',
});

const flush = () => new Promise((r) => setTimeout(r, 0));
let made: Blob[] = [];
const revoked: string[] = [];

beforeEach(() => {
  made = [];
  revoked.length = 0;
  vi.stubGlobal('URL', {
    ...URL,
    createObjectURL: (b: Blob) => {
      made.push(b);
      return `blob:local/${made.length}`;
    },
    revokeObjectURL: (u: string) => void revoked.push(u),
  });
});
afterEach(() => vi.unstubAllGlobals());

function mount(doc: string, ctx: Partial<FileContext>) {
  const full: FileContext = {
    resolve: () => undefined,
    url: async (id) => `https://s3.example/${id}`,
    invalidate: () => {},
    open: () => {},
    ...ctx,
  };
  const view = new EditorView({
    doc,
    extensions: [markdown(), embeds({ current: full })],
    parent: document.body,
  });
  return view;
}

describe('embeds kept offline', () => {
  it('an image held on this device shows from its local copy; the URL is revoked after', async () => {
    const pic = file('f1', 'pic.png');
    const url = vi.fn(async () => 'https://s3.example/f1');
    const view = mount('![[pic.png]]\n', {
      resolve: (n) => (n === 'pic.png' ? pic : undefined),
      held: (id) => id === 'f1',
      local: async () => new Blob(['png'], { type: 'image/png' }),
      url,
    });
    await flush();
    const img = view.dom.querySelector<HTMLImageElement>('.cm-embed-image img');
    expect(img?.getAttribute('src')).toBe('blob:local/1');
    expect(made[0]?.type).toBe('image/png');
    expect(url).not.toHaveBeenCalled();
    view.destroy();
    expect(revoked).toEqual(['blob:local/1']);
  });

  it('offline and not held: a placeholder says it isn’t available offline', async () => {
    const pic = file('f1', 'pic.png');
    const url = vi.fn(async () => 'x');
    const view = mount('![[pic.png]]\n', {
      resolve: () => pic,
      held: () => false,
      offline: () => true,
      url,
    });
    await flush();
    const chip = view.dom.querySelector('.cm-embed-offline');
    expect(chip?.textContent).toContain('pic.png');
    expect(chip?.textContent).toContain('Not available offline');
    expect(url).not.toHaveBeenCalled();
    view.destroy();
  });

  it('online and not held: the signed URL, as before', async () => {
    const pic = file('f1', 'pic.png');
    const view = mount('![[pic.png]]\n', { resolve: () => pic, held: () => false });
    await flush();
    expect(view.dom.querySelector('.cm-embed-image img')?.getAttribute('src')).toBe(
      'https://s3.example/f1',
    );
    view.destroy();
  });

  it('offline: a PDF that isn’t held has its buttons disabled', async () => {
    const pdf = file('f2', 'doc.pdf', 'application/pdf');
    const view = mount('![[doc.pdf]]\n', {
      resolve: () => pdf,
      held: () => false,
      offline: () => true,
    });
    await flush();
    const buttons = [...view.dom.querySelectorAll<HTMLButtonElement>('.cm-embed-card button')];
    expect(buttons.length).toBe(2);
    expect(buttons.every((b) => b.disabled)).toBe(true);
    view.destroy();
  });
});

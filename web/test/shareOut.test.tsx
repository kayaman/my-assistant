import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  defaultShareVault,
  parseShareParams,
  rememberShareReturn,
  sharedNote,
  shareNote,
  takeShareReturn,
} from '../src/share';
import { ShareTargetForm } from '../src/workspace/ShareTarget';
import { vs } from './fixtures';

describe('share out', () => {
  it('shares the public URL when the note is published', async () => {
    const share = vi.fn(async () => {});
    const r = await shareNote(
      { title: 'Plan', body: '# Plan', url: 'https://x/p/t' },
      { share, clipboard: { writeText: vi.fn() } },
    );
    expect(share).toHaveBeenCalledWith({ title: 'Plan', url: 'https://x/p/t' });
    expect(r).toBe('shared');
  });

  it('shares the Markdown when it is not', async () => {
    const share = vi.fn(async () => {});
    await shareNote(
      { title: 'Plan', body: '# Plan' },
      { share, clipboard: { writeText: vi.fn() } },
    );
    expect(share).toHaveBeenCalledWith({ title: 'Plan', text: '# Plan' });
  });

  it('does nothing more when the user cancels the share sheet', async () => {
    const share = vi.fn(async () => {
      throw new DOMException('cancelled', 'AbortError');
    });
    const writeText = vi.fn(async () => {});
    expect(await shareNote({ title: 'P', body: 'b' }, { share, clipboard: { writeText } })).toBe(
      'cancelled',
    );
    expect(writeText).not.toHaveBeenCalled();
  });

  it('falls back to the clipboard without Web Share', async () => {
    const writeText = vi.fn(async () => {});
    expect(await shareNote({ title: 'P', body: 'b', url: 'u' }, { clipboard: { writeText } })).toBe(
      'copied-link',
    );
    expect(writeText).toHaveBeenCalledWith('u');
    expect(await shareNote({ title: 'P', body: 'b' }, { clipboard: { writeText } })).toBe(
      'copied-text',
    );
    expect(await shareNote({ title: 'P', body: 'b' }, {})).toBe('failed');
  });
});

describe('share in', () => {
  it('reads title, text and url from the share target query', () => {
    expect(parseShareParams('?title=Hi&text=Some%20text&url=https%3A%2F%2Fa.b')).toEqual({
      title: 'Hi',
      text: 'Some text',
      url: 'https://a.b',
    });
    expect(parseShareParams('')).toEqual({ title: '', text: '', url: '' });
    expect(parseShareParams('?files=abc').files).toBe('abc');
    expect(parseShareParams('?error=1').error).toBe(true);
  });

  it('builds the note: a safe title and the text followed by the url', () => {
    expect(sharedNote({ title: 'A/B: c?', text: 'Look', url: 'https://a.b/x' })).toEqual({
      title: 'A-B- c-',
      body: 'Look\n\nhttps://a.b/x\n',
    });
    // Android puts the URL in text; don't repeat it.
    expect(sharedNote({ title: '', text: 'see https://a.b/x', url: 'https://a.b/x' })).toEqual({
      title: 'see https---a.b-x',
      body: 'see https://a.b/x\n',
    });
    expect(sharedNote({ title: '', text: '', url: 'https://example.com/page' }).title).toBe(
      'example.com',
    );
    expect(sharedNote({ title: '  .hidden ', text: 'x', url: '' }).title).toBe('hidden');
    expect(sharedNote({ title: '', text: '', url: '' }).title).toBe('Shared note');
    // Only files: the first one names the note.
    expect(sharedNote({ title: '', text: '', url: '' }, ['IMG_2041.jpg', 'b.png']).title).toBe(
      'IMG_2041',
    );
  });

  it('defaults to the last used vault the user can edit', () => {
    const vaults = [vs('a', 'A', 'viewer'), vs('b', 'B', 'editor'), vs('c', 'C', 'owner')];
    expect(defaultShareVault(vaults, 'c')).toBe('c');
    expect(defaultShareVault(vaults, 'a')).toBe('b');
    expect(defaultShareVault(vaults, undefined)).toBe('b');
    expect(defaultShareVault([vaults[0]!], 'a')).toBeUndefined();
  });

  it('the form offers only editable vaults and previews the content', () => {
    const html = renderToStaticMarkup(
      <ShareTargetForm
        vaults={[vs('a', 'Read only', 'viewer'), vs('b', 'Team', 'editor')]}
        lastVaultId="b"
        shared={{ title: 'Hi', text: 'Body text', url: '' }}
        onSave={async () => undefined}
        onCancel={() => {}}
      />,
    );
    expect(html).not.toContain('Read only');
    expect(html).toMatch(/<option value="b" selected="">Team<\/option>/);
    expect(html).toContain('value="Hi"');
    expect(html).toContain('Body text');
    expect(html).toContain('Inbox/');
  });
});

describe('share target across sign-in', () => {
  const store = () => {
    const m = new Map<string, string>();
    return {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
      removeItem: (k: string) => void m.delete(k),
    };
  };

  it('remembers /share with its query and hands it back once', () => {
    const s = store();
    rememberShareReturn(s, '/share', '?text=hi');
    expect(takeShareReturn(s)).toBe('/share?text=hi');
    expect(takeShareReturn(s)).toBeUndefined();
  });

  it('ignores any other path', () => {
    const s = store();
    rememberShareReturn(s, '/v/x', '?a=1');
    expect(takeShareReturn(s)).toBeUndefined();
    s.setItem('notes.shareReturn', 'https://evil.example/share');
    expect(takeShareReturn(s)).toBeUndefined();
  });
});

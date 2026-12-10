// @vitest-environment jsdom
/** The share target page with files: lists them, says which are too big, saves the rest. */
import { MAX_FILE_BYTES } from '@notes/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ShareTargetForm } from '../src/workspace/ShareTarget';
import { vs } from './fixtures';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement;
afterEach(async () => {
  await act(async () => root?.unmount());
  host.remove();
});

const big = { name: 'movie.mp4', size: MAX_FILE_BYTES + 1, type: 'video/mp4' } as File;
const photo = new File(['png'], 'IMG_2041.jpg', { type: 'image/jpeg' });

async function render(props: Partial<Parameters<typeof ShareTargetForm>[0]>) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root?.render(
      <ShareTargetForm
        vaults={[vs('v1', 'Personal', 'owner')]}
        lastVaultId={undefined}
        shared={{ title: '', text: '', url: '' }}
        onSave={async () => undefined}
        onCancel={() => {}}
        {...props}
      />,
    ),
  );
}

describe('share target with files', () => {
  it('lists the files, names the note after the first, and saves those that fit', async () => {
    const onSave = vi.fn(async () => undefined);
    await render({
      shared: { title: '', text: '', url: '', files: 'x' },
      files: [photo, big],
      onSave,
    });
    const text = host.textContent ?? '';
    expect(text).toContain('IMG_2041.jpg');
    expect(text).toContain('movie.mp4');
    expect(text).toMatch(/too big/i);
    expect(host.querySelector<HTMLInputElement>('input')?.value).toBe('IMG_2041');
    expect(text).toContain('Inbox/IMG_2041.md');
    await act(async () => host.querySelector('form')?.requestSubmit());
    expect(onSave).toHaveBeenCalledWith('v1', 'IMG_2041', '', [photo]);
  });

  it('waits for the files to load before it can save', async () => {
    await render({ shared: { title: 'T', text: '', url: '', files: 'x' }, files: undefined });
    expect(host.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);
    expect(host.textContent).toMatch(/Loading/);
  });

  it('says so when the share could not be received', async () => {
    await render({ shared: { title: '', text: '', url: '', error: true } });
    expect(host.textContent).toContain('Couldn’t receive what was shared');
  });
});

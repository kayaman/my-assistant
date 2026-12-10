// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { canShareFiles, shareFile } from '../src/share';

describe('shareFile (Web Share API with files)', () => {
  const file = new File(['x'], 'photo.png', { type: 'image/png' });

  it('shares the file itself when the browser can', async () => {
    const share = vi.fn(async () => {});
    expect(await shareFile(file, { share, canShare: () => true })).toBe('shared');
    expect(share).toHaveBeenCalledWith({ files: [file], title: 'photo.png' });
  });

  it('a cancelled share is not an error', async () => {
    const share = vi.fn(async () => {
      throw new DOMException('no', 'AbortError');
    });
    expect(await shareFile(file, { share, canShare: () => true })).toBe('cancelled');
  });

  it('asks for another tap when fetching it used up the tap', async () => {
    const share = vi.fn(async () => {
      throw new DOMException('no', 'NotAllowedError');
    });
    expect(await shareFile(file, { share, canShare: () => true })).toBe('needs-tap');
  });

  it('is unsupported without file sharing', async () => {
    expect(await shareFile(file, { share: async () => {}, canShare: () => false })).toBe(
      'unsupported',
    );
    expect(await shareFile(file, {})).toBe('unsupported');
    expect(canShareFiles({ share: async () => {}, canShare: () => true })).toBe(true);
    expect(canShareFiles({ share: async () => {} })).toBe(false);
  });
});

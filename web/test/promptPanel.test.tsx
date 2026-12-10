// @vitest-environment jsdom
/** "Use this prompt": fields per placeholder, attached files, Copy / Open in Claude / Share. */
import type { FileMeta } from '@notes/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  claudeUrl,
  MAX_CLAUDE_URL_TEXT,
  type PromptDeps,
  PromptPanel,
} from '../src/workspace/PromptPanel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement;
afterEach(async () => {
  await act(async () => root?.unmount());
  host.remove();
});

const meta = (id: string, name: string, folder = ''): FileMeta => ({
  id,
  name,
  folder,
  size: 3,
  contentType: name.endsWith('.png') ? 'image/png' : 'application/pdf',
  status: 'ready',
  createdAt: '',
  createdBy: 'u1',
});

const BODY = `---
description: Cover letter
---
Write a cover letter for {{company}} as {{role}} on {{date}}. My CV: ![[cv.pdf]]`;

function deps(over: Partial<PromptDeps> = {}): PromptDeps & { writes: string[] } {
  const writes: string[] = [];
  return {
    writes,
    clipboard: { writeText: async (t) => void writes.push(t) },
    open: vi.fn(),
    now: () => new Date(2026, 11, 8),
    ...over,
  };
}

async function render(props: Partial<Parameters<typeof PromptPanel>[0]> & { deps: PromptDeps }) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root?.render(
      <PromptPanel
        title="Apply"
        body={BODY}
        noteFolder="Prompts"
        files={[meta('f1', 'cv.pdf')]}
        asFile={async (f) => new File(['pdf'], f.name, { type: f.contentType })}
        notify={() => {}}
        {...props}
      />,
    ),
  );
}

async function type(label: string, value: string) {
  const field = [...host.querySelectorAll('label')].find((l) => l.textContent?.startsWith(label));
  const ta = field?.querySelector('textarea');
  if (!ta) throw new Error(`no field ${label}`);
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    set?.call(ta, value);
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

const button = (name: string) =>
  [...host.querySelectorAll('button')].find((b) => b.textContent === name) as HTMLButtonElement;

describe('PromptPanel', () => {
  it('shows a field per placeholder and the attached files', async () => {
    await render({ deps: deps() });
    const labels = [...host.querySelectorAll('.prompt-field > span')].map((s) => s.textContent);
    expect(labels).toEqual(['company', 'role']);
    expect(host.querySelector('.prompt-files')?.textContent).toBe('cv.pdf');
    expect(host.querySelector('summary')?.textContent).toContain('0 of 2 filled, 1 file');
  });

  it('copies the filled-in text, without frontmatter, files named', async () => {
    const d = deps();
    const notify = vi.fn();
    await render({ deps: d, notify });
    await type('company', 'Acme');
    await act(async () => button('Copy prompt').click());
    expect(d.writes).toEqual([
      'Write a cover letter for Acme as {{role}} on 2026-12-08. My CV: (attached file: cv.pdf)',
    ]);
    expect(notify).toHaveBeenCalledWith({
      text: 'Prompt copied. Attach its file yourself.',
      severity: 'success',
    });
    expect(host.querySelector('summary')?.textContent).toContain('1 of 2 filled');
  });

  it('opens claude.ai with the prompt in the URL', async () => {
    const d = deps();
    await render({ deps: d, body: 'Hi {{who}}' });
    await type('who', 'there');
    await act(async () => button('Open in Claude').click());
    expect(d.open).toHaveBeenCalledWith(claudeUrl('Hi there'));
  });

  it('copies a prompt too long for a URL and opens an empty chat', async () => {
    const d = deps();
    await render({ deps: d, body: 'x'.repeat(MAX_CLAUDE_URL_TEXT + 1) });
    await act(async () => button('Open in Claude').click());
    expect(d.writes).toHaveLength(1);
    expect(d.open).toHaveBeenCalledWith('https://claude.ai/new');
  });

  it('shares the text with the files themselves when the device can', async () => {
    const share = vi.fn(async (_d: ShareData) => {});
    await render({ deps: deps({ share, canShare: () => true }) });
    await act(async () => button('Share…').click());
    const data = share.mock.calls[0]?.[0];
    expect(data?.title).toBe('Apply');
    expect(data?.files?.map((f) => f.name)).toEqual(['cv.pdf']);
  });

  it('shares the text only when files cannot be shared', async () => {
    const share = vi.fn(async (_d: ShareData) => {});
    const notify = vi.fn();
    await render({ deps: deps({ share, canShare: () => false }), notify });
    await act(async () => button('Share…').click());
    expect(share.mock.calls[0]?.[0]?.files).toBeUndefined();
    expect(notify.mock.calls[0]?.[0]?.text).toMatch(/can’t share files/);
  });

  it('has no Share button without the Web Share API, and strikes missing files', async () => {
    await render({ deps: deps(), body: 'See ![[gone.png]]' });
    expect(button('Share…')).toBeUndefined();
    expect(host.querySelector('.prompt-files li.missing')?.textContent).toContain('gone.png');
  });
});

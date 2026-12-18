// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fillDemo, Landing } from '../src/Landing';
import { isLandingPath } from '../src/route';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const noop = () => {};
const config = {
  url: 'https://dev.assistant-mcp.com/mcp',
  clientId: '7abc123clientid',
};
const render = (props: Partial<Parameters<typeof Landing>[0]> = {}) =>
  renderToStaticMarkup(<Landing apple={false} onSignIn={noop} {...props} />);

let root: Root | undefined;
let host: HTMLElement | undefined;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = undefined;
  host = undefined;
});
function mount(props: Partial<Parameters<typeof Landing>[0]> = {}) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root?.render(<Landing apple={false} onSignIn={noop} {...props} />));
  return host;
}
const button = (el: HTMLElement, text: string) => {
  const b = [...el.querySelectorAll('button')].find((x) => x.textContent?.trim() === text);
  if (!b) throw new Error(`no button "${text}"`);
  return b;
};
function type(input: HTMLInputElement, value: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  act(() => {
    set?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('landing page', () => {
  it('has a sun/moon button that flips and pins the theme', () => {
    localStorage.removeItem('notes.theme');
    document.documentElement.removeAttribute('data-theme');
    const el = mount();
    // jsdom has no matchMedia: the system scheme reads as light, so the button offers dark.
    const toggle = el.querySelector<HTMLButtonElement>('.theme-toggle');
    expect(toggle?.getAttribute('aria-label')).toBe('Switch to dark theme');
    act(() => toggle?.click());
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(JSON.parse(localStorage.getItem('notes.theme') ?? '{}').mode).toBe('dark');
    expect(toggle?.getAttribute('aria-label')).toBe('Switch to light theme');
    act(() => toggle?.click());
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
  });

  it('is recognised by its path and no other', () => {
    expect(isLandingPath('/landing')).toBe(true);
    expect(isLandingPath('/landing/')).toBe(true);
    expect(isLandingPath('/')).toBe(false);
    expect(isLandingPath('/v/abc')).toBe(false);
    expect(isLandingPath('/p/abc')).toBe(false);
  });

  it('offers sign-in, with Apple only when enabled', () => {
    expect(render()).toContain('Sign in with Google');
    expect(render()).not.toContain('Sign in with Apple');
    expect(render({ apple: true })).toContain('Sign in with Apple');
  });

  it('offers to open the app instead when this browser is already signed in', () => {
    const html = render({ signedIn: true });
    expect(html).toContain('Open My Assistant');
    expect(html).toContain('href="/"');
    expect(html).not.toContain('Sign in with');
  });

  it('says what it is, how it works and what is in it, with a section for each nav link', () => {
    const html = render();
    expect(html).toContain('Write it once.');
    expect(html).toContain('Run it by name.');
    for (const id of ['how', 'features', 'connect', 'faq']) {
      expect(html).toContain(`href="#landing-${id}"`);
      expect(html).toContain(`id="landing-${id}"`);
    }
    for (const text of ['Connect your AI', 'Prompts with blanks', 'Safe to connect']) {
      expect(html).toContain(text);
    }
  });

  it('keeps every usage instruction: getting started, everyday notes, prompts and skills', () => {
    const html = render();
    for (const text of [
      'How do I get started?',
      'Create a library',
      'every day',
      'Today’s note',
      'SKILL.md',
      'Download a skill for Claude',
    ]) {
      expect(html).toContain(text);
    }
  });

  it('with this deployment’s MCP values, shows them and every client’s steps', () => {
    const html = render({ mcp: config });
    expect(html).toContain(`value="${config.url}"`);
    expect(html).toContain(`value="${config.clientId}"`);
    expect(html).toContain(
      'claude mcp add --transport http --client-id 7abc123clientid --callback-port 33418 assistant https://dev.assistant-mcp.com/mcp',
    );
    for (const text of [
      'Add custom connector',
      'client secret empty',
      'Claude Code',
      'ChatGPT',
      'Developer mode',
      'Approve the connection',
      'prompt apply',
      'Access blocked',
    ]) {
      expect(html).toContain(text);
    }
  });

  it('without MCP values, points at Settings → Connect AI instead of inventing any', () => {
    const html = render();
    expect(html).toContain('Settings → Connect AI');
    expect(html).not.toContain('claude mcp add');
    expect(html).toContain('Approve the connection');
  });

  it('shows one client’s steps at a time, every panel still in the page', () => {
    const el = mount({ mcp: config });
    const tabs = [...el.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    expect(tabs.map((t) => t.textContent)).toEqual([
      'Claude',
      'Claude Code',
      'ChatGPT',
      'Other clients',
    ]);
    const panels = () => [...el.querySelectorAll<HTMLElement>('[role="tabpanel"]')];
    expect(panels().map((p) => p.hidden)).toEqual([false, true, true, true]);

    act(() => tabs[1]?.click());
    expect(panels().map((p) => p.hidden)).toEqual([true, false, true, true]);
    expect(tabs[1]?.getAttribute('aria-selected')).toBe('true');
    expect(panels()[1]?.querySelector('input')?.value).toContain('claude mcp add');

    // Arrow keys move between tabs, wrapping at the ends.
    act(() => {
      tabs[1]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    });
    expect(panels().map((p) => p.hidden)).toEqual([false, true, true, true]);
    act(() => {
      tabs[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    });
    expect(panels().map((p) => p.hidden)).toEqual([true, true, true, false]);
    expect(document.activeElement).toBe(tabs[3]);
  });

  it('copies a value and says so', async () => {
    const copy = vi.fn(async () => true);
    const el = mount({ mcp: config, copy });
    const b = el.querySelector<HTMLButtonElement>('[aria-label="Copy server URL"]');
    await act(async () => b?.click());
    expect(copy).toHaveBeenCalledWith(config.url);
    expect(b?.textContent).toBe('Copied');
  });

  it('says when a copy failed', async () => {
    const el = mount({ mcp: config, copy: async () => false });
    await act(async () =>
      el.querySelector<HTMLButtonElement>('[aria-label="Copy client ID"]')?.click(),
    );
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Couldn’t copy');
  });
});

describe('the hero’s prompt demo', () => {
  it('fills the blanks it has values for and leaves the rest as {{name}}', () => {
    expect(fillDemo({ role: '', company: '' })).toBe(
      'Write a cover letter for the {{role}} role at {{company}}. Keep it under 250 words and follow house-style.md.',
    );
    expect(fillDemo({ role: ' AI Engineer ', company: '' })).toContain(
      'the AI Engineer role at {{company}}.',
    );
  });

  it('updates the prompt and the count as you type, and copies the filled prompt', async () => {
    const copy = vi.fn(async () => true);
    const el = mount({ copy });
    const demo = el.querySelector('.landing-demo') as HTMLElement;
    expect(demo.textContent).toContain('0 of 2 filled');
    expect(demo.querySelectorAll('.demo-text .landing-blank')).toHaveLength(2);

    const [role, company] = [...demo.querySelectorAll('input')];
    type(role as HTMLInputElement, 'AI Engineer');
    expect(demo.textContent).toContain('1 of 2 filled');
    expect(demo.querySelector('.demo-filled')?.textContent).toBe('AI Engineer');
    type(company as HTMLInputElement, 'Northwind');
    expect(demo.querySelectorAll('.demo-text .landing-blank')).toHaveLength(0);

    await act(async () => button(demo, 'Copy prompt').click());
    expect(copy).toHaveBeenCalledWith(
      'Write a cover letter for the AI Engineer role at Northwind. Keep it under 250 words and follow house-style.md.',
    );
    expect(demo.textContent).toContain('Copied');
  });
});

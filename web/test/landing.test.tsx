import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Landing } from '../src/Landing';
import { isLandingPath } from '../src/route';

const noop = () => {};
const config = {
  url: 'https://dev.assistant-mcp.com/mcp',
  clientId: '7abc123clientid',
};
const render = (props: Partial<Parameters<typeof Landing>[0]> = {}) =>
  renderToStaticMarkup(<Landing apple={false} onSignIn={noop} {...props} />);

describe('landing page', () => {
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

  it('covers getting started, everyday notes, prompts and skills', () => {
    const html = render();
    for (const text of [
      'Get started',
      'Create a library',
      'Every day',
      'Today’s note',
      'Prompts &amp; skills',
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
});

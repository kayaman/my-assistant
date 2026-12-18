import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { PublicNoteView } from '../src/public/PublicPage';
import { publicFileContext } from '../src/public/publicFiles';

vi.mock('../src/auth', () => ({
  userManager: vi.fn(() => {
    throw new Error('the public page must not touch auth');
  }),
  signIn: vi.fn(),
  signOut: vi.fn(),
  signOutLocally: vi.fn(),
  apiFetch: vi.fn(),
}));

const render = (el: React.ReactElement) =>
  renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}>{el}</QueryClientProvider>);

describe('public page', () => {
  it('App renders /p/<token> as a public page, never the sign-in gate', () => {
    const html = render(<App pathname="/p/tok123" />);
    expect(html).toContain('name="robots"');
    expect(html).toContain('noindex');
    expect(html).not.toContain('Sign in');
  });

  it('shows the note title, a read-only body host and the footer', () => {
    const html = render(
      <PublicNoteView
        token="t"
        state={{
          kind: 'note',
          note: { title: 'Recipe', body: '# Hi', updatedAt: '2026-12-01T00:00:00Z' },
        }}
      />,
    );
    expect(html).toContain('<h1');
    expect(html).toContain('Recipe');
    expect(html).toContain('Published with My Assistant');
    expect(html).toContain('noindex');
  });

  it('says the page isn’t available on 404', () => {
    const html = render(<PublicNoteView token="t" state={{ kind: 'missing' }} />);
    expect(html).toContain('This page isn’t available');
  });

  it('resolves embedded attachments to the public file route, by name', async () => {
    const ctx = publicFileContext('tok', (token, name) =>
      Promise.resolve(`/api/public/${token}/files/${encodeURIComponent(name)}`),
    );
    const img = ctx.resolve('My Photo.PNG');
    expect(img).toMatchObject({ name: 'My Photo.PNG', status: 'ready', contentType: 'image/png' });
    expect(ctx.resolve('notes.pdf')?.contentType).toBe('application/pdf');
    expect(ctx.resolve('data.bin')?.contentType).toBe('application/octet-stream');
    expect(await ctx.url(img?.id ?? '')).toBe('/api/public/tok/files/My%20Photo.PNG');
  });
});

import type { Me } from '@notes/core';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DeleteAccountForm } from '../src/workspace/DeleteAccountDialog';

const me: Me = {
  user: { id: 'u1', email: 'Dev@Example.test', name: 'Dev' },
  vaults: [
    { id: 'a', name: 'Personal', role: 'owner' },
    { id: 'b', name: 'Team wiki', role: 'editor' },
    { id: 'c', name: 'Recipes', role: 'owner' },
  ],
};

const noop = () => {};
const render = (props: Partial<Parameters<typeof DeleteAccountForm>[0]> = {}) =>
  renderToStaticMarkup(
    <DeleteAccountForm
      me={me}
      typed=""
      onTyped={noop}
      busy={false}
      error={undefined}
      onSubmit={noop}
      onCancel={noop}
      {...props}
    />,
  );

/** The destructive submit button's opening tag. */
const deleteButton = (html: string) => {
  const m = html.match(/<button[^>]*type="submit"[^>]*>/);
  if (!m) throw new Error('no submit button');
  return m[0];
};

describe('DeleteAccountForm', () => {
  it('lists the owned vaults that will be deleted for everyone', () => {
    const html = render();
    expect(html).toContain('Personal');
    expect(html).toContain('Recipes');
    expect(html).toMatch(/deleted for everyone/);
  });

  it('notes that shared vaults the user does not own are just left', () => {
    const html = render();
    expect(html).toContain('Team wiki');
    expect(html).toMatch(/removed from/);
  });

  it('says so when the user owns no vaults', () => {
    const html = renderToStaticMarkup(
      <DeleteAccountForm
        me={{ ...me, vaults: [{ id: 'b', name: 'Team wiki', role: 'viewer' }] }}
        typed=""
        onTyped={noop}
        busy={false}
        error={undefined}
        onSubmit={noop}
        onCancel={noop}
      />,
    );
    expect(html).toMatch(/don’t own any vaults/);
  });

  it('keeps the delete button disabled until the account email is typed', () => {
    expect(deleteButton(render({ typed: '' }))).toContain('disabled');
    expect(deleteButton(render({ typed: 'dev@example.tes' }))).toContain('disabled');
    expect(deleteButton(render({ typed: 'someone@example.test' }))).toContain('disabled');
  });

  it('enables it for the email in any case, with stray spaces', () => {
    expect(deleteButton(render({ typed: ' dev@EXAMPLE.test ' }))).not.toContain('disabled');
  });

  it('disables it while the request is in flight', () => {
    expect(deleteButton(render({ typed: 'dev@example.test', busy: true }))).toContain('disabled');
  });

  it('labels the confirmation field with the email to type', () => {
    const html = render();
    const label = html.match(/<label[^>]*for="([^"]+)"[^>]*>([\s\S]*?)<\/label>/);
    expect(label?.[2]).toContain('Dev@Example.test');
    expect(html).toContain(`id="${label?.[1]}"`);
  });

  it('shows a confirm mismatch inline on the field', () => {
    const html = render({
      typed: 'dev@example.test',
      error: { kind: 'mismatch' },
    });
    expect(html).toMatch(/role="alert"[^>]*>That doesn’t match the email on your account/);
    expect(html).toContain('aria-invalid="true"');
  });

  it('shows other failures inline and offers a retry', () => {
    const html = render({
      typed: 'dev@example.test',
      error: { kind: 'error', message: 'Couldn’t delete your account (500 internal).' },
    });
    expect(html).toMatch(/role="alert"[^>]*>Couldn’t delete your account \(500 internal\)/);
    expect(deleteButton(html)).not.toContain('disabled');
    expect(html).toMatch(/Try again<\/button>/);
  });
});

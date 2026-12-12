import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PublishPanel, publicUrl } from '../src/workspace/PublishDialog';

const noop = async () => {};

describe('publish to web', () => {
  it('builds the public URL from the origin and token', () => {
    expect(publicUrl('https://assistant-mcp.com', 'a b')).toBe('https://assistant-mcp.com/p/a%20b');
  });

  it('offers Publish while the note is private', () => {
    const html = renderToStaticMarkup(
      <PublishPanel title="Plan" url={undefined} canEdit onPublish={noop} onUnpublish={noop} />,
    );
    expect(html).toContain('Publish');
    expect(html).not.toContain('Stop publishing');
  });

  it('shows the link with Copy and Stop publishing once published', () => {
    const html = renderToStaticMarkup(
      <PublishPanel title="Plan" url="https://x/p/t" canEdit onPublish={noop} onUnpublish={noop} />,
    );
    expect(html).toContain('value="https://x/p/t"');
    expect(html).toContain('Copy link');
    expect(html).toContain('Stop publishing');
  });

  it('gives viewers the link only', () => {
    const html = renderToStaticMarkup(
      <PublishPanel
        title="Plan"
        url="https://x/p/t"
        canEdit={false}
        onPublish={noop}
        onUnpublish={noop}
      />,
    );
    expect(html).toContain('Copy link');
    expect(html).not.toContain('Stop publishing');
  });
});

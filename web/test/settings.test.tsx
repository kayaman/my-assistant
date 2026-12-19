import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DEFAULT_THEME } from '../src/theme';
import { AppearanceSection, VaultSettingsForm } from '../src/workspace/SettingsDialog';
import { vs } from './fixtures';

const noop = () => {};
/** The <input> tag with this value (in the radio group `name`, when given) carries `checked`. */
const checked = (html: string, value: string, name?: string) =>
  [...html.matchAll(/<input[^>]*>/g)].some(
    (m) =>
      m[0].includes(`value="${value}"`) &&
      (!name || m[0].includes(`name="${name}"`)) &&
      m[0].includes('checked=""'),
  );

describe('Appearance', () => {
  it('offers system/light/dark, four highlighter pens and three text sizes, with the current ones checked', () => {
    const html = renderToStaticMarkup(
      <AppearanceSection prefs={{ ...DEFAULT_THEME, mode: 'dark' }} onChange={noop} />,
    );
    for (const label of ['System', 'Light', 'Dark', 'Highlighter', 'Small', 'Medium', 'Large']) {
      expect(html).toContain(label);
    }
    expect(html.match(/name="pen"/g)).toHaveLength(4);
    expect(html).not.toContain('name="accent"');
    expect(checked(html, 'dark')).toBe(true);
    expect(checked(html, 'system', 'theme-mode')).toBe(false);
    expect(checked(html, 'orange')).toBe(true);
    expect(checked(html, 'M')).toBe(true);
  });
});

describe('Vault settings', () => {
  const vault = vs('v', 'Personal', 'owner', {
    settings: {
      dailyFolder: 'Journal',
      dailyFormat: 'YYYY-MM-DD',
      dailyTemplate: 'Templates/Daily.md',
      templatesFolder: 'Templates',
    },
  });
  const notes = [
    { id: 'a', path: 'Templates/Daily.md' },
    { id: 'b', path: 'Templates/Meeting.md' },
    { id: 'c', path: 'Other.md' },
  ];

  it('previews the daily note path for the date format', () => {
    const html = renderToStaticMarkup(
      <VaultSettingsForm
        vault={vault}
        notes={notes}
        now={new Date(2026, 11, 8)}
        onSave={async () => undefined}
      />,
    );
    expect(html).toContain('Journal/2026-12-08.md');
    expect(html).toContain('value="Journal"');
    expect(html).toContain('value="Templates"');
  });

  it('lists the notes in the templates folder as daily templates, the current one selected', () => {
    const html = renderToStaticMarkup(
      <VaultSettingsForm vault={vault} notes={notes} onSave={async () => undefined} />,
    );
    expect(html).toMatch(/<option value="Templates\/Daily.md" selected="">Daily<\/option>/);
    expect(html).toContain('Meeting');
    expect(html).not.toContain('Other');
    expect(html).toContain('No template');
  });
});

// @vitest-environment jsdom
/** {{placeholders}} in the editor: built-ins everywhere, arguments only in a prompt. */
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { EditorView } from '@codemirror/view';
import { afterEach, describe, expect, it } from 'vitest';
import { type LinkContext, livePreview } from '../src/editor/livePreview';
import { wikilinkSyntax } from '../src/editor/wikilinkSyntax';

let view: EditorView | undefined;
afterEach(() => {
  view?.destroy();
  document.body.innerHTML = '';
});

function open(doc: string, prompt: boolean) {
  const links: LinkContext = {
    notes: () => [],
    resolve: () => undefined,
    open: () => {},
    tag: () => {},
    prompt: () => prompt,
  };
  const parent = document.createElement('div');
  document.body.append(parent);
  view = new EditorView({
    parent,
    doc,
    extensions: [
      markdown({ base: markdownLanguage, extensions: [wikilinkSyntax] }),
      livePreview({ current: links }),
    ],
  });
  return [...view.dom.querySelectorAll<HTMLElement>('.cm-lp-placeholder')].map((el) => [
    el.textContent,
    el.classList.contains('cm-lp-placeholder-builtin') ? 'builtin' : 'arg',
  ]);
}

describe('placeholders in the editor', () => {
  it('marks arguments and built-ins in a prompt, apart', () => {
    expect(open('Write to {{company}} on {{date:YYYY}} as {{ role }}.', true)).toEqual([
      ['{{company}}', 'arg'],
      ['{{date:YYYY}}', 'builtin'],
      ['{{ role }}', 'arg'],
    ]);
  });

  it('marks only built-ins in other notes (templates use them)', () => {
    expect(open('# {{title}}\nMet {{someone}} at {{time}}.', false)).toEqual([
      ['{{title}}', 'builtin'],
      ['{{time}}', 'builtin'],
    ]);
  });

  it('leaves code alone', () => {
    expect(open('Use `{{company}}` and\n\n```\n{{date}}\n```\n', true)).toEqual([]);
  });
});

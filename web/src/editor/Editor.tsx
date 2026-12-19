import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
} from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { markdown, markdownKeymap, markdownLanguage } from '@codemirror/lang-markdown';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { EditorState, type Extension, Transaction } from '@codemirror/state';
import { drawSelection, EditorView, keymap, placeholder } from '@codemirror/view';
import { tags as t } from '@lezer/highlight';
import { useEffect, useRef } from 'react';
import { t as tr } from '../i18n';
import { wikilinkCompletion } from './completion';
import { followLinkKeymap, type LinkContext, linksChanged, livePreview } from './livePreview';
import { minimalChange } from './minimalChange';
import { wikilinkSyntax } from './wikilinkSyntax';

const highlight = HighlightStyle.define([
  { tag: t.strong, fontWeight: '650' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strikethrough, textDecoration: 'line-through', color: 'var(--muted)' },
  { tag: t.monospace, fontFamily: 'var(--font-mono)', fontSize: '0.88em' },
  { tag: [t.processingInstruction, t.meta, t.contentSeparator], color: 'var(--muted)' },
  { tag: t.quote, color: 'var(--ink-2)', fontStyle: 'italic' },
  { tag: t.link, color: 'var(--accent)' },
  { tag: t.url, color: 'var(--muted)' },
  { tag: [t.keyword, t.operator], color: 'var(--code-keyword)' },
  { tag: [t.string, t.regexp], color: 'var(--code-string)' },
  // Markdown emoji shortcodes (and times like 1:58:20) are tagged `character`, a string subtag.
  { tag: t.character, color: 'inherit' },
  { tag: [t.comment], color: 'var(--muted)', fontStyle: 'italic' },
  { tag: [t.number, t.bool, t.atom], color: 'var(--code-number)' },
  { tag: [t.function(t.variableName), t.definition(t.variableName)], color: 'var(--accent)' },
]);

export type EditorHandle = {
  view: EditorView;
  goToLine: (line: number) => void;
  /** M10: take text from elsewhere in place (cursor kept, not undoable); fires onChange. */
  replaceDoc: (text: string) => void;
};

type Props = {
  initialDoc: string;
  readOnly: boolean;
  links: LinkContext;
  /** Changes when the note list changes, so chips re-resolve. */
  linksKey: unknown;
  onChange: (doc: string) => void;
  onReady?: (handle: EditorHandle | null) => void;
  label: string;
  /** Extra extensions (attachments: embeds, paste/drop upload). Read once, at mount. */
  extensions?: Extension[];
};

/** CodeMirror 6 markdown editor with live preview. Uncontrolled: remount to load new text. */
export function Editor({
  initialDoc,
  readOnly,
  links,
  linksKey,
  onChange,
  onReady,
  label,
  extensions,
}: Props) {
  const host = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const linkRef = useRef(links);
  linkRef.current = links;
  const changeRef = useRef(onChange);
  changeRef.current = onChange;
  const readyRef = useRef(onReady);
  readyRef.current = onReady;

  // biome-ignore lint/correctness/useExhaustiveDependencies: mount once; later props flow through refs
  useEffect(() => {
    if (!host.current) return;
    const view = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: initialDoc,
        extensions: [
          history(),
          drawSelection(),
          EditorView.lineWrapping,
          markdown({
            base: markdownLanguage,
            codeLanguages: languages,
            extensions: [wikilinkSyntax],
          }),
          syntaxHighlighting(highlight),
          livePreview(linkRef),
          ...(extensions ?? []),
          closeBrackets(),
          autocompletion({ override: [wikilinkCompletion(linkRef)], icons: false }),
          search({ top: true }),
          highlightSelectionMatches(),
          placeholder(tr('note.editor.placeholder')),
          EditorState.readOnly.of(readOnly),
          EditorView.editable.of(!readOnly),
          EditorView.contentAttributes.of({ 'aria-label': label, spellcheck: 'true' }),
          keymap.of([
            ...followLinkKeymap(linkRef),
            ...closeBracketsKeymap,
            ...completionKeymap,
            ...markdownKeymap,
            ...searchKeymap,
            ...historyKeymap,
            ...defaultKeymap,
            indentWithTab,
          ]),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) changeRef.current(u.state.doc.toString());
          }),
        ],
      }),
    });
    viewRef.current = view;
    readyRef.current?.({
      view,
      goToLine(line) {
        const l = view.state.doc.line(Math.min(Math.max(line, 1), view.state.doc.lines));
        view.dispatch({
          selection: { anchor: l.from },
          effects: EditorView.scrollIntoView(l.from, { y: 'start', yMargin: 48 }),
        });
        view.focus();
      },
      replaceDoc(text) {
        const change = minimalChange(view.state.doc.toString(), text);
        if (!change) return;
        view.dispatch({ changes: change, annotations: Transaction.addToHistory.of(false) });
      },
    });
    return () => {
      readyRef.current?.(null);
      view.destroy();
      viewRef.current = null;
    };
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: linksKey is the change signal
  useEffect(() => {
    viewRef.current?.dispatch({ effects: linksChanged.of(null) });
  }, [linksKey]);

  return <div className="editor-host" ref={host} />;
}

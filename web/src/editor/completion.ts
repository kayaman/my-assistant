import type { Completion, CompletionContext, CompletionResult } from '@codemirror/autocomplete';
import type { EditorView } from '@codemirror/view';
import type { LinkContextRef } from './livePreview';

/** `[[` opens a list of note titles; picking one completes and closes the link. */
export function wikilinkCompletion(ctx: LinkContextRef) {
  return (cx: CompletionContext): CompletionResult | null => {
    const m = cx.matchBefore(/\[\[[^\]\n|#]*$/);
    if (!m) return null;
    const notes = ctx.current.notes();
    const counts = new Map<string, number>();
    for (const n of notes)
      counts.set(n.title.toLowerCase(), (counts.get(n.title.toLowerCase()) ?? 0) + 1);
    const options: Completion[] = notes.map((n) => {
      // Duplicate titles link by path so the link stays unambiguous.
      const insert =
        (counts.get(n.title.toLowerCase()) ?? 0) > 1 ? n.path.replace(/\.md$/, '') : n.title;
      const folder = n.path.includes('/') ? n.path.slice(0, n.path.lastIndexOf('/')) : '';
      return {
        label: n.title,
        detail: folder,
        type: 'text',
        apply: (view: EditorView, _c: Completion, from: number, to: number) => {
          const closed = view.state.doc.sliceString(to, to + 2) === ']]';
          const text = closed ? insert : `${insert}]]`;
          view.dispatch({
            changes: { from, to, insert: text },
            selection: { anchor: from + insert.length + 2 },
          });
        },
      };
    });
    return { from: m.from + 2, options, validFor: /^[^\]\n|#]*$/ };
  };
}

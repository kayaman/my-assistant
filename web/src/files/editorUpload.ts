/**
 * Drag-and-drop and paste of files into the editor. Each file gets an inline "Uploading…"
 * placeholder that tracks the document as it changes; when the upload finishes the
 * placeholder becomes `![[name]]`.
 */
import { type Extension, StateEffect, StateField } from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  WidgetType,
} from '@codemirror/view';
import type { FileMeta } from '@notes/core';
import { t } from '../i18n';
import { checkFileSize, pastedName } from './upload';

export type UploadContext = {
  /** Upload one file; `onProgress` gets 0..1. Resolves with the stored file (its final name). */
  upload: (file: File, name: string, onProgress: (f: number) => void) => Promise<FileMeta>;
  /** Show a message to the user (toast). */
  notify: (message: string) => void;
  /** The editor that is open now, for "Attach file" from the note menu. */
  views: Set<EditorView>;
};
export type UploadContextRef = { current: UploadContext };

type Pending = { id: number; pos: number; name: string; progress: number };

const addPending = StateEffect.define<Pending>({
  map: (p, ch) => ({ ...p, pos: ch.mapPos(p.pos) }),
});
const setProgress = StateEffect.define<{ id: number; progress: number }>();
const removePending = StateEffect.define<number>();

class UploadingWidget extends WidgetType {
  constructor(
    readonly name: string,
    readonly progress: number,
  ) {
    super();
  }
  eq(o: UploadingWidget) {
    return o.name === this.name && o.progress === this.progress;
  }
  toDOM() {
    const wrap = document.createElement('span');
    wrap.className = 'cm-embed-chip cm-embed-uploading';
    wrap.setAttribute('role', 'status');
    const label = document.createElement('span');
    label.textContent = t('note.upload.progress', {
      name: this.name,
      pct: Math.round(this.progress * 100),
    });
    const bar = document.createElement('progress');
    bar.max = 1;
    bar.value = this.progress;
    bar.setAttribute('aria-label', t('note.upload.progressLabel', { name: this.name }));
    wrap.append(bar, label);
    return wrap;
  }
}

const pendingField = StateField.define<Pending[]>({
  create: () => [],
  update(list, tr) {
    let next = tr.docChanged ? list.map((p) => ({ ...p, pos: tr.changes.mapPos(p.pos) })) : list;
    for (const e of tr.effects) {
      if (e.is(addPending)) next = [...next, e.value];
      else if (e.is(setProgress)) {
        next = next.map((p) => (p.id === e.value.id ? { ...p, progress: e.value.progress } : p));
      } else if (e.is(removePending)) next = next.filter((p) => p.id !== e.value);
    }
    return next;
  },
  provide: (f) =>
    EditorView.decorations.from(
      f,
      (list): DecorationSet =>
        Decoration.set(
          list.map((p) =>
            Decoration.widget({ widget: new UploadingWidget(p.name, p.progress), side: 1 }).range(
              p.pos,
            ),
          ),
          true,
        ),
    ),
});

let nextId = 1;

/** Upload `files` and insert `![[name]]` for each at `pos` (mapped through later edits). */
export function uploadInto(
  view: EditorView,
  files: readonly File[],
  pos: number,
  ctx: UploadContextRef,
): void {
  if (view.state.readOnly) {
    ctx.current.notify(t('note.upload.readOnly'));
    return;
  }
  for (const file of files) {
    const tooBig = checkFileSize(file);
    if (tooBig) {
      ctx.current.notify(
        t('note.upload.notAttached', {
          name: file.name || t('note.file.fallbackName'),
          error: tooBig,
        }),
      );
      continue;
    }
    const id = nextId++;
    const name = pastedName(file);
    view.dispatch({ effects: addPending.of({ id, pos, name, progress: 0 }) });
    const live = () => !!view.dom.isConnected;
    let last = 0;
    ctx.current
      .upload(file, name, (progress) => {
        // Re-render at most every 2%.
        if (!live() || progress - last < 0.02) return;
        last = progress;
        view.dispatch({ effects: setProgress.of({ id, progress }) });
      })
      .then(
        (stored) => {
          if (!live()) return;
          const p = view.state.field(pendingField).find((x) => x.id === id);
          const at = p?.pos ?? view.state.selection.main.head;
          const line = view.state.doc.lineAt(at);
          // Separate consecutive embeds so each sits on its own line.
          const before = at > line.from && !/\s$/.test(view.state.sliceDoc(at - 1, at)) ? ' ' : '';
          const insert = `${before}![[${stored.name}]]`;
          view.dispatch({
            changes: { from: at, insert },
            effects: removePending.of(id),
          });
        },
        (e: unknown) => {
          if (live()) view.dispatch({ effects: removePending.of(id) });
          ctx.current.notify(
            t('note.upload.notAttached', {
              name,
              error: e instanceof Error ? e.message : String(e),
            }),
          );
        },
      );
  }
}

/** Editor extension: paste/drop uploads, plus registration for "Attach file". */
export function fileUploads(ctx: UploadContextRef): Extension {
  return [
    pendingField,
    ViewPlugin.define((view) => {
      ctx.current.views.add(view);
      return { destroy: () => ctx.current.views.delete(view) };
    }),
    EditorView.domEventHandlers({
      paste(e, view) {
        const files = [...(e.clipboardData?.files ?? [])];
        if (!files.length) return false;
        e.preventDefault();
        uploadInto(view, files, view.state.selection.main.head, ctx);
        return true;
      },
      drop(e, view) {
        const files = [...(e.dataTransfer?.files ?? [])];
        if (!files.length) return false;
        e.preventDefault();
        const pos =
          view.posAtCoords({ x: e.clientX, y: e.clientY }) ?? view.state.selection.main.head;
        uploadInto(view, files, pos, ctx);
        return true;
      },
    }),
  ];
}

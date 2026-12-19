/**
 * Live-preview embeds for attachments: on lines without the cursor, `![[name]]` renders as an
 * image, a PDF card, a download chip, or a dimmed chip when no such file exists. The context
 * resolves names (M11b: resolveEmbed from the note's folder). A file kept on this device is
 * read from its local copy (an object URL, revoked when the widget goes); offline, one that
 * isn't kept shows "Not available offline". DOM is built with createElement/textContent only,
 * never innerHTML.
 */
import { syntaxTree } from '@codemirror/language';
import { type Extension, type Range, StateEffect } from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  type EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from '@codemirror/view';
import type { FileMeta } from '@notes/core';
import { inlineType } from '../files/fileList';
import { embedTarget, formatBytes } from '../files/upload';
import { t } from '../i18n';
import { offlineHint } from '../offline/ui';

export type FileContext = {
  /** The file `![[name]]` points at, or undefined. */
  resolve: (name: string) => FileMeta | undefined;
  /** A presigned GET URL (cached until shortly before it expires). */
  url: (fileId: string) => Promise<string>;
  /** Forget a cached URL, e.g. after an <img> failed to load with it. */
  invalidate: (fileId: string) => void;
  /** Open inline in a new tab, or download. */
  open: (file: FileMeta, download: boolean) => void;
  /** M11b: whether this device keeps a copy of the file (read at each rebuild). */
  held?: (fileId: string) => boolean;
  /** M11b: that copy's bytes. */
  local?: (fileId: string) => Promise<Blob | undefined>;
  /** M10: the server can't be reached. */
  offline?: () => boolean;
};
export type FileContextRef = { current: FileContext };

/** Dispatch after the file list changes so embeds re-resolve. */
export const filesChanged = StateEffect.define<null>();

/** `![[name]]` (no nested brackets, one line). */
const EMBED = /!\[\[([^[\]\n]+)\]\]/g;

type Kind = 'image' | 'pdf' | 'file' | 'missing' | 'pending';
/** Where the bytes come from: this device, the server, or nowhere right now. */
type Source = 'local' | 'remote' | 'unavailable';

/** Object URLs made for local copies, revoked when their widget is destroyed. */
const objectUrls = new WeakMap<HTMLElement, string>();

function kindOf(file: FileMeta | undefined): Kind {
  if (!file) return 'missing';
  if (file.status !== 'ready') return 'pending';
  const t = file.contentType.toLowerCase();
  // SVG is served as an attachment (it can carry script), so it can't be an <img>.
  if (t.startsWith('image/') && t !== 'image/svg+xml') return 'image';
  if (t === 'application/pdf') return 'pdf';
  return 'file';
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}

function button(
  label: string,
  onClick: () => void,
  title?: string,
  disabled = false,
): HTMLButtonElement {
  const b = el('button', 'cm-embed-btn', label);
  b.type = 'button';
  if (title) b.title = title;
  if (disabled) {
    b.disabled = true;
    b.title = offlineHint();
  }
  // Keep CodeMirror from moving the cursor onto the line (which would hide the widget).
  b.addEventListener('mousedown', (e) => e.preventDefault());
  b.addEventListener('click', (e) => {
    e.preventDefault();
    onClick();
  });
  return b;
}

class EmbedWidget extends WidgetType {
  constructor(
    readonly name: string,
    readonly file: FileMeta | undefined,
    readonly kind: Kind,
    readonly source: Source,
    readonly ctx: FileContextRef,
  ) {
    super();
  }

  eq(o: EmbedWidget) {
    return (
      o.name === this.name &&
      o.kind === this.kind &&
      o.source === this.source &&
      o.file?.id === this.file?.id &&
      o.file?.size === this.file?.size
    );
  }

  destroy(dom: HTMLElement) {
    const u = objectUrls.get(dom);
    if (u) URL.revokeObjectURL(u);
    objectUrls.delete(dom);
  }

  toDOM(view: EditorView): HTMLElement {
    const { file, ctx } = this;
    if (!file || this.kind === 'missing' || this.kind === 'pending') {
      const chip = el('span', 'cm-embed-chip cm-embed-missing', this.name);
      chip.title =
        this.kind === 'pending'
          ? t('note.embed.pending', { name: this.name })
          : t('note.embed.missing', { name: this.name });
      return chip;
    }

    const unavailable = this.source === 'unavailable';
    if (this.kind === 'image' && unavailable) {
      const chip = el('span', 'cm-embed-chip cm-embed-offline');
      chip.append(
        el('span', 'cm-embed-name', file.name),
        el('small', 'cm-embed-hint', offlineHint()),
      );
      chip.title = t('note.embed.notKept', { name: file.name });
      return chip;
    }

    if (this.kind === 'image') {
      const wrap = el('span', 'cm-embed cm-embed-image');
      const img = el('img', '');
      img.alt = file.name;
      img.loading = 'lazy';
      img.decoding = 'async';
      img.draggable = false;
      let retried = false;
      const remote = () =>
        ctx.current
          .url(file.id)
          .then((u) => {
            img.src = u;
          })
          .catch(() => wrap.classList.add('cm-embed-broken'));
      const fromDevice = async () => {
        const blob = await ctx.current.local?.(file.id).catch(() => undefined);
        if (!blob) return false;
        const u = URL.createObjectURL(new Blob([blob], { type: inlineType(file.contentType) }));
        objectUrls.set(wrap, u);
        img.src = u;
        return true;
      };
      const load = async () => {
        if (this.source === 'local' && !retried && (await fromDevice())) return;
        await remote();
      };
      img.addEventListener('load', () => view.requestMeasure());
      img.addEventListener('error', () => {
        // Most likely an expired URL: fetch a fresh one once.
        if (retried) {
          wrap.classList.add('cm-embed-broken');
          return;
        }
        retried = true;
        ctx.current.invalidate(file.id);
        void load();
      });
      void load();
      wrap.append(img);
      return wrap;
    }

    if (this.kind === 'pdf') {
      const card = el('span', 'cm-embed cm-embed-card');
      card.append(
        el('span', 'cm-embed-badge', 'PDF'),
        el('span', 'cm-embed-name', file.name),
        el('span', 'cm-embed-size', formatBytes(file.size)),
        button(
          t('common.open'),
          () => ctx.current.open(file, false),
          t('note.embed.openNewTab'),
          unavailable,
        ),
        button(t('note.file.download'), () => ctx.current.open(file, true), undefined, unavailable),
      );
      return card;
    }

    const chip = el('span', 'cm-embed-chip cm-embed-file');
    chip.append(
      button(
        file.name,
        () => ctx.current.open(file, true),
        t('note.embed.downloadName', { name: file.name }),
        unavailable,
      ),
      el('span', 'cm-embed-size', formatBytes(file.size)),
    );
    return chip;
  }

  ignoreEvent(e: Event) {
    // Button clicks are ours; other clicks (e.g. on an image) move the cursor there.
    return !!(e.target as HTMLElement | null)?.closest?.('button');
  }
}

function sourceOf(file: FileMeta | undefined, ctx: FileContext): Source {
  if (file && ctx.held?.(file.id)) return 'local';
  return ctx.offline?.() ? 'unavailable' : 'remote';
}

function activeLines(view: EditorView): Set<number> {
  const lines = new Set<number>();
  if (!view.hasFocus) return lines;
  const { doc, selection } = view.state;
  for (const r of selection.ranges) {
    const a = doc.lineAt(r.from).number;
    const b = doc.lineAt(r.to).number;
    for (let i = a; i <= b; i++) lines.add(i);
  }
  return lines;
}

function build(view: EditorView, ctx: FileContextRef): DecorationSet {
  const { state } = view;
  const out: Range<Decoration>[] = [];
  const active = activeLines(view);
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to; ) {
      const line = state.doc.lineAt(pos);
      if (!active.has(line.number)) {
        for (const m of line.text.matchAll(EMBED)) {
          const start = line.from + (m.index ?? 0);
          const inside = syntaxTree(state).resolveInner(start, 1);
          if (/Code/.test(inside.name) || /Code/.test(inside.parent?.name ?? '')) continue;
          const name = embedTarget(m[1] ?? '');
          if (!name) continue;
          const file = ctx.current.resolve(name);
          out.push(
            Decoration.replace({
              widget: new EmbedWidget(name, file, kindOf(file), sourceOf(file, ctx.current), ctx),
            }).range(start, start + m[0].length),
          );
        }
      }
      pos = line.to + 1;
    }
  }
  return Decoration.set(out, true);
}

/** Embed rendering; `ctx` is read on every rebuild, so it may change behind the ref. */
export function embeds(ctx: FileContextRef): Extension {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = build(view, ctx);
      }
      update(u: ViewUpdate) {
        if (
          u.docChanged ||
          u.viewportChanged ||
          u.selectionSet ||
          u.focusChanged ||
          u.transactions.some((tr) => tr.effects.some((e) => e.is(filesChanged)))
        ) {
          this.decorations = build(u.view, ctx);
        }
      }
    },
    { decorations: (v) => v.decorations },
  );
}

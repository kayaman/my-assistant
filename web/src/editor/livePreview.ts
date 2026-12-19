/**
 * Obsidian-style live preview: on lines without the cursor, Markdown markup is hidden and
 * the text is rendered (headings, emphasis, code, links, [[wikilinks]] as chips, task
 * checkboxes, bullets, quotes). Lines with the cursor show the raw source.
 */
import { syntaxTree } from '@codemirror/language';
import { type EditorState, type Range, StateEffect } from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  type EditorView,
  type KeyBinding,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from '@codemirror/view';
import type { SyntaxNode } from '@lezer/common';
import { type NoteMeta, placeholderKind } from '@notes/core';
import { t } from '../i18n';
import { parseWikilink } from '../links';
import { safeHref } from '../safeHref';

export type LinkContext = {
  notes: () => readonly NoteMeta[];
  resolve: (target: string) => NoteMeta | undefined;
  /**
   * Follow a wikilink. M13: `shift` (Shift-click) replaces the current column instead of
   * opening the target after it; Mod-Enter passes no options.
   */
  open: (target: string, opts?: { shift?: boolean }) => void;
  /** Clicking a #tag filters the sidebar by it. */
  tag: (tag: string) => void;
  /** M9 public pages: wikilinks render as plain text, not chips that open notes. */
  plain?: boolean;
  /** The note is a saved prompt: its `{{arguments}}` are marked, not only the built-ins. */
  prompt?: () => boolean;
};
export type LinkContextRef = { current: LinkContext };

/** Dispatch after the note list changes so chips re-check whether their targets exist. */
export const linksChanged = StateEffect.define<null>();

class WikiChip extends WidgetType {
  constructor(
    readonly raw: string,
    readonly exists: boolean,
  ) {
    super();
  }
  eq(other: WikiChip) {
    return other.raw === this.raw && other.exists === this.exists;
  }
  toDOM() {
    const { target, alias, heading } = parseWikilink(this.raw);
    const el = document.createElement('span');
    el.className = this.exists ? 'cm-wikilink' : 'cm-wikilink cm-wikilink-missing';
    el.textContent = alias ?? (heading ? `${target} › ${heading}` : target);
    el.dataset.target = this.raw;
    el.title = this.exists ? t('note.link.open', { target }) : t('note.link.create', { target });
    return el;
  }
  ignoreEvent() {
    return false;
  }
}

/** A wikilink shown as its text only (public pages have no other notes to open). */
class PlainLink extends WidgetType {
  constructor(readonly raw: string) {
    super();
  }
  eq(other: PlainLink) {
    return other.raw === this.raw;
  }
  toDOM() {
    const { target, alias, heading } = parseWikilink(this.raw);
    const el = document.createElement('span');
    el.className = 'cm-wikilink-plain';
    el.textContent = alias ?? (heading ? `${target} › ${heading}` : target);
    return el;
  }
}

class CheckboxWidget extends WidgetType {
  constructor(readonly checked: boolean) {
    super();
  }
  eq(other: CheckboxWidget) {
    return other.checked === this.checked;
  }
  toDOM() {
    const el = document.createElement('span');
    el.className = this.checked ? 'cm-lp-task cm-lp-task-done' : 'cm-lp-task';
    el.setAttribute('role', 'checkbox');
    el.setAttribute('aria-checked', String(this.checked));
    el.setAttribute(
      'aria-label',
      this.checked ? t('note.task.markUndone') : t('note.task.markDone'),
    );
    return el;
  }
  ignoreEvent() {
    return false;
  }
}

class BulletWidget extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const el = document.createElement('span');
    el.className = 'cm-lp-bullet';
    el.textContent = '•';
    return el;
  }
}

const hidden = Decoration.replace({});
const bullet = Decoration.replace({ widget: new BulletWidget() });

function activeLines(view: EditorView): Set<number> {
  const lines = new Set<number>();
  if (!view.hasFocus) return lines; // unfocused: render everything, like a reading view
  const { doc, selection } = view.state;
  for (const r of selection.ranges) {
    const a = doc.lineAt(r.from).number;
    const b = doc.lineAt(r.to).number;
    for (let i = a; i <= b; i++) lines.add(i);
  }
  return lines;
}

/** End of a mark plus one following space, if there is one (`# `, `- `, `> `). */
const withSpace = (state: EditorState, to: number) =>
  state.doc.sliceString(to, to + 1) === ' ' ? to + 1 : to;

function build(view: EditorView, ctx: LinkContextRef): DecorationSet {
  const { state } = view;
  const out: Range<Decoration>[] = [];
  const active = activeLines(view);
  const isActive = (pos: number) => active.has(state.doc.lineAt(pos).number);
  const lineClass = (pos: number, cls: string) =>
    out.push(Decoration.line({ class: cls }).range(state.doc.lineAt(pos).from));

  for (const { from, to } of view.visibleRanges) {
    syntaxTree(state).iterate({
      from,
      to,
      enter: (ref) => {
        const { name, from: a, to: b } = ref;
        const node = ref.node;
        const heading = name.match(/^(?:ATX|Setext)Heading(\d)$/);
        if (heading) {
          lineClass(a, `cm-lp-h cm-lp-h${heading[1]}`);
          return;
        }
        switch (name) {
          case 'HeaderMark':
            if (!isActive(a)) out.push(hidden.range(a, withSpace(state, b)));
            return;
          case 'EmphasisMark':
          case 'StrikethroughMark':
            if (!isActive(a)) out.push(hidden.range(a, b));
            return;
          case 'CodeMark':
            if (node.parent?.name === 'InlineCode' && !isActive(a)) {
              out.push(hidden.range(a, b));
            }
            return;
          case 'InlineCode':
            out.push(Decoration.mark({ class: 'cm-lp-code' }).range(a, b));
            return;
          case 'FencedCode': {
            for (let p = a; p <= b; ) {
              const line = state.doc.lineAt(p);
              out.push(Decoration.line({ class: 'cm-lp-codeblock' }).range(line.from));
              p = line.to + 1;
            }
            return;
          }
          case 'Link':
            return link(node);
          case 'WikiLink': {
            const raw = state.doc.sliceString(a + 2, b - 2);
            if (isActive(a)) {
              out.push(Decoration.mark({ class: 'cm-wikilink-raw' }).range(a, b));
            } else if (state.doc.sliceString(a - 1, a) === '!') {
              // ![[file]] is an attachment embed, rendered by editor/embeds.ts.
            } else if (ctx.current.plain) {
              out.push(Decoration.replace({ widget: new PlainLink(raw) }).range(a, b));
            } else {
              const exists = !!ctx.current.resolve(raw);
              out.push(Decoration.replace({ widget: new WikiChip(raw, exists) }).range(a, b));
            }
            return false;
          }
          case 'ListMark': {
            if (isActive(a)) return;
            const item = node.parent;
            if (item?.getChild('Task')) out.push(hidden.range(a, withSpace(state, b)));
            else if (item?.parent?.name === 'BulletList') out.push(bullet.range(a, b));
            return;
          }
          case 'TaskMarker': {
            if (isActive(a)) return;
            const checked = /x/i.test(state.doc.sliceString(a, b));
            out.push(Decoration.replace({ widget: new CheckboxWidget(checked) }).range(a, b));
            return;
          }
          case 'Task': {
            const marker = node.getChild('TaskMarker');
            if (marker && /x/i.test(state.doc.sliceString(marker.from, marker.to))) {
              out.push(Decoration.mark({ class: 'cm-lp-task-text-done' }).range(marker.to, b));
            }
            return;
          }
          case 'QuoteMark':
            lineClass(a, 'cm-lp-quote');
            if (!isActive(a)) out.push(hidden.range(a, withSpace(state, b)));
            return;
          case 'HorizontalRule':
            lineClass(a, 'cm-lp-hr');
            if (!isActive(a)) out.push(hidden.range(a, b));
            return;
        }
      },
    });
  }

  // #tags aren't part of the Markdown grammar; find them per visible line, outside code.
  const tagRe = /(^|\s)(#[\p{L}\p{N}_/-]*[\p{L}_/-][\p{L}\p{N}_/-]*)/gu;
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to; ) {
      const line = state.doc.lineAt(pos);
      for (const m of line.text.matchAll(tagRe)) {
        const start = line.from + (m.index ?? 0) + (m[1]?.length ?? 0);
        const end = start + (m[2]?.length ?? 0);
        const inside = syntaxTree(state).resolveInner(start, 1);
        if (/Code|HeaderMark|URL/.test(inside.name) || /Code/.test(inside.parent?.name ?? '')) {
          continue;
        }
        out.push(
          Decoration.mark({
            class: 'cm-lp-tag',
            attributes: { 'data-tag': (m[2] ?? '').slice(1) },
          }).range(start, end),
        );
      }
      pos = line.to + 1;
    }
  }

  // {{placeholders}}: built-ins ({{date}}, {{title}}…) everywhere, since templates use them;
  // arguments only in a prompt. Like tags, found per visible line, outside code.
  const inPrompt = ctx.current.prompt?.() ?? false;
  const placeholderRe = /\{\{\s*([A-Za-z_][\w-]*(?::[^}\n]*)?)\s*\}\}/g;
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to; ) {
      const line = state.doc.lineAt(pos);
      for (const m of line.text.matchAll(placeholderRe)) {
        const start = line.from + (m.index ?? 0);
        const end = start + m[0].length;
        const inside = syntaxTree(state).resolveInner(start, 1);
        if (/Code/.test(inside.name) || /Code/.test(inside.parent?.name ?? '')) continue;
        const builtin = placeholderKind(m[1] ?? '') === 'builtin';
        if (!builtin && !inPrompt) continue;
        out.push(
          Decoration.mark({
            class: builtin ? 'cm-lp-placeholder cm-lp-placeholder-builtin' : 'cm-lp-placeholder',
          }).range(start, end),
        );
      }
      pos = line.to + 1;
    }
  }

  function link(node: SyntaxNode) {
    const marks = node.getChildren('LinkMark');
    const url = node.getChild('URL');
    const open = marks[0];
    const close = marks[1];
    if (!open || !close || !url || close.from <= open.to) return;
    const raw = state.doc.sliceString(url.from, url.to);
    const href = safeHref(raw);
    out.push(
      // An unsafe scheme (javascript:, data:, ...) renders as plain styled text, not a link.
      Decoration.mark(
        href
          ? { class: 'cm-lp-link', attributes: { 'data-href': href, title: href } }
          : {
              class: 'cm-lp-link-blocked',
              attributes: { title: t('note.link.blocked', { url: raw }) },
            },
      ).range(open.to, close.from),
    );
    if (!isActive(node.from)) {
      out.push(hidden.range(open.from, open.to));
      out.push(hidden.range(close.from, node.to));
    }
    return false;
  }

  return Decoration.set(out, true);
}

const lineOf = (view: EditorView, el: HTMLElement) =>
  view.state.doc.lineAt(view.posAtDOM(el)).number;

function toggleTask(view: EditorView, pos: number): boolean {
  let marker: SyntaxNode | null = syntaxTree(view.state).resolveInner(pos, 1);
  while (marker && marker.name !== 'TaskMarker') marker = marker.parent;
  if (!marker) {
    // The widget sits on the marker; look a character to either side.
    const line = view.state.doc.lineAt(pos);
    const m = line.text.match(/^(\s*(?:[-*+]|\d+[.)])\s+)\[( |x|X)\]/);
    if (!m?.[1]) return false;
    const at = line.from + m[1].length + 1;
    view.dispatch({ changes: { from: at, to: at + 1, insert: m[2] === ' ' ? 'x' : ' ' } });
    return true;
  }
  const at = marker.from + 1;
  const cur = view.state.doc.sliceString(at, at + 1);
  view.dispatch({ changes: { from: at, to: at + 1, insert: cur === ' ' ? 'x' : ' ' } });
  return true;
}

export function livePreview(ctx: LinkContextRef) {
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
          syntaxTree(u.startState) !== syntaxTree(u.state) ||
          u.transactions.some((tr) => tr.effects.some((e) => e.is(linksChanged)))
        ) {
          this.decorations = build(u.view, ctx);
        }
      }
    },
    {
      decorations: (v) => v.decorations,
      eventHandlers: {
        mousedown(e, view) {
          if (e.button !== 0) return false;
          const el = e.target as HTMLElement;
          const chip = el.closest<HTMLElement>('.cm-wikilink');
          if (chip?.dataset.target) {
            e.preventDefault();
            ctx.current.open(chip.dataset.target, { shift: e.shiftKey });
            return true;
          }
          if (el.closest('.cm-lp-task')) {
            e.preventDefault();
            if (view.state.readOnly) return true;
            return toggleTask(view, view.posAtDOM(el));
          }
          const tag = el.closest<HTMLElement>('.cm-lp-tag');
          if (
            tag?.dataset.tag &&
            (e.metaKey || e.ctrlKey || !activeLines(view).has(lineOf(view, tag)))
          ) {
            e.preventDefault();
            ctx.current.tag(tag.dataset.tag);
            return true;
          }
          const link = el.closest<HTMLElement>('.cm-lp-link');
          const linkHref = link?.dataset.href && safeHref(link.dataset.href);
          if (
            link &&
            linkHref &&
            (e.metaKey || e.ctrlKey || !activeLines(view).has(lineOf(view, link)))
          ) {
            e.preventDefault();
            window.open(linkHref, '_blank', 'noopener,noreferrer');
            return true;
          }
          return false;
        },
      },
    },
  );
}

/** Mod-Enter follows the wikilink or link under the cursor, for keyboard users. */
export function followLinkKeymap(ctx: LinkContextRef): KeyBinding[] {
  return [
    {
      key: 'Mod-Enter',
      run(view) {
        const pos = view.state.selection.main.head;
        for (const side of [-1, 1] as const) {
          let n: SyntaxNode | null = syntaxTree(view.state).resolveInner(pos, side);
          while (n && n.name !== 'WikiLink' && n.name !== 'Link') n = n.parent;
          if (n?.name === 'WikiLink') {
            ctx.current.open(view.state.doc.sliceString(n.from + 2, n.to - 2));
            return true;
          }
          const url = n?.getChild('URL');
          if (url) {
            const href = safeHref(view.state.doc.sliceString(url.from, url.to));
            if (href) window.open(href, '_blank', 'noopener,noreferrer');
            return true;
          }
        }
        return false;
      },
    },
  ];
}

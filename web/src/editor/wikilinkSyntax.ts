import type { MarkdownConfig } from '@lezer/markdown';

const OPEN = 91; // [
const CLOSE = 93; // ]
const NEWLINE = 10;

/**
 * Lezer markdown extension that parses `[[target|alias]]` as a WikiLink node with two
 * WikiLinkMark children, ahead of the standard link parser so `[[x]]` never becomes a link.
 */
export const wikilinkSyntax: MarkdownConfig = {
  defineNodes: ['WikiLink', 'WikiLinkMark'],
  parseInline: [
    {
      name: 'WikiLink',
      before: 'Link',
      parse(cx, next, pos) {
        if (next !== OPEN || cx.char(pos + 1) !== OPEN) return -1;
        for (let i = pos + 2; i < cx.end; i++) {
          const c = cx.char(i);
          if (c === NEWLINE || c === OPEN) return -1;
          if (c === CLOSE) {
            if (cx.char(i + 1) !== CLOSE || i === pos + 2) return -1;
            return cx.addElement(
              cx.elt('WikiLink', pos, i + 2, [
                cx.elt('WikiLinkMark', pos, pos + 2),
                cx.elt('WikiLinkMark', i, i + 2),
              ]),
            );
          }
        }
        return -1;
      },
    },
  ],
};

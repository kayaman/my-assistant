const paths = {
  chevron: 'M6 4l4 4-4 4',
  back: 'M13 8H3M7 4L3 8l4 4',
  plus: 'M8 3v10M3 8h10',
  /** The skill mark: a four-pointed spark. */
  skill: 'M8 2l1.4 4.6L14 8l-4.6 1.4L8 14l-1.4-4.6L2 8l4.6-1.4z',
  download: 'M8 2.5v8M5 7.5l3 3 3-3M3 13.5h10',
  /** The prompt mark: a pair of braces, as in {{placeholders}}. */
  prompt:
    'M6 2.5c-1.4 0-2 .6-2 1.8v1.9c0 1.1-.5 1.6-1.5 1.8 1 .2 1.5.7 1.5 1.8v1.9c0 1.2.6 1.8 2 1.8M10 2.5c1.4 0 2 .6 2 1.8v1.9c0 1.1.5 1.6 1.5 1.8-1 .2-1.5.7-1.5 1.8v1.9c0 1.2-.6 1.8-2 1.8',
  folderPlus: 'M2 4.5h4l1.5 1.5H14v6.5H2zM8 7.5v3.5M6.25 9.25h3.5',
  notePlus: 'M4 2h5l3 3v9H4zM9 2v3h3M8 7.5v4M6 9.5h4',
  sidebar: 'M2 3h12v10H2zM6 3v10',
  panel: 'M2 3h12v10H2zM10 3v10',
  search: 'M7 12A5 5 0 107 2a5 5 0 000 10zM10.5 10.5L14 14',
  more: 'M3.5 8h.01M8 8h.01M12.5 8h.01',
  history: 'M2.5 8a5.5 5.5 0 105.5-5.5A5.6 5.6 0 003.8 4.6M3.5 2v3h3M8 5v3l2 1.5',
  trash: 'M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.7 9h5.6l.7-9',
  close: 'M4 4l8 8M12 4l-8 8',
  pencil: 'M10.5 2.5l3 3L6 13H3v-3z',
  move: 'M2 4.5h4l1.5 1.5H14v6.5H2zM6.5 9.25h4M9 7.5l1.75 1.75L9 11',
  vault: 'M3 2.5h10v11H3zM6 2.5v11M8.5 6h2.5',
  tag: 'M2.5 2.5h5l6 6-5 5-6-6zM5.25 5.25h.01',
  menu: 'M2.5 4h11M2.5 8h11M2.5 12h11',
  link: 'M6.5 9.5l3-3M7 4.5l1-1a2.5 2.5 0 013.5 3.5l-1 1M9 11.5l-1 1A2.5 2.5 0 014.5 9l1-1',
  list: 'M5.5 4h8M5.5 8h8M5.5 12h8M2.5 4h.01M2.5 8h.01M2.5 12h.01',
  copy: 'M5.5 5.5h8v8h-8zM10.5 5.5v-3h-8v8h3',
  calendar: 'M2.5 3.5h11v10h-11zM2.5 6.5h11M5.5 2v3M10.5 2v3',
  check: 'M2.5 3h11v10h-11zM5 8l2 2 4-4',
  pin: 'M6 2.5h4M7 2.5v4L4.5 9h7L9 6.5v-4M8 9v4.5',
  globe: 'M8 14A6 6 0 108 2a6 6 0 000 12zM2 8h12M8 2c-2 2-2 10 0 12M8 2c2 2 2 10 0 12',
  share: 'M8 2v8M5 4.5L8 2l3 2.5M3.5 8v5.5h9V8',
  /** An arrow up off a line: upload. */
  upload: 'M8 11.5V3M4.5 6.5L8 3l3.5 3.5M3 13.5h10',
  paperclip: 'M10.5 5L6 9.5a1.4 1.4 0 002 2l5-5a2.8 2.8 0 00-4-4L4 7.5a4.2 4.2 0 006 6l3.5-3.5',
  folder: 'M2 4h4l1.5 1.5H14v7H2z',
  book: 'M2.5 3.5h4A1.5 1.5 0 018 5v8.5A1.5 1.5 0 006.5 12h-4zM13.5 3.5h-4A1.5 1.5 0 008 5v8.5A1.5 1.5 0 019.5 12h4z',
  focus: 'M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10',
  home: 'M2.5 7.5L8 2.5l5.5 5M4 6.5v7h3v-4h2v4h3v-7',
  gear: 'M8 10a2 2 0 100-4 2 2 0 000 4zM8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4',
} as const;

export type IconName = keyof typeof paths;

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg
      className={`icon icon-${name}`}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={name === 'more' ? 2.4 : 1.4}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}

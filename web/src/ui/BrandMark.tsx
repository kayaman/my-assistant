/**
 * The mark: a highlighted blank between two braces, as in a prompt's {{placeholder}}. Same
 * geometry as public/icon.svg and app/assets/icon/*.svg (a 512 box; regenerate the PNGs with
 * tool/make_icons.sh).
 */
export const BRACE_PATHS = [
  'M176 140q-30 0 -30 32v52q0 32 -28 32q28 0 28 32v52q0 32 30 32',
  'M336 140q30 0 30 32v52q0 32 28 32q-28 0 -28 32v52q0 32 -30 32',
] as const;

/** The blank between the braces (filled with the highlighter). */
export const BLANK = { x: 196, y: 212, width: 120, height: 88, rx: 10 } as const;

/**
 * Without the tile, cropped to the mark: braces in currentColor (the ink), the blank in the
 * highlighter. `size` is the height in px. Decorative: aria-hidden.
 */
export function BrandMark({ size = 24 }: { size?: number }) {
  return (
    <svg
      className="brand-mark"
      viewBox="98 120 316 272"
      width={(size * 316) / 272}
      height={size}
      aria-hidden="true"
      focusable="false"
    >
      <rect {...BLANK} fill="var(--hl)" />
      <g
        fill="none"
        stroke="currentColor"
        strokeWidth={34}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {BRACE_PATHS.map((d) => (
          <path key={d} d={d} />
        ))}
      </g>
    </svg>
  );
}

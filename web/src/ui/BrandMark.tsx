/**
 * The {{ }} mark: four braces, as in a prompt's {{placeholders}}. Same geometry as
 * public/icon.svg and app/assets/icon/*.svg (a 512 box; regenerate the PNGs with
 * tool/make_icons.sh). Drawn in currentColor.
 */
export const BRACE_PATHS = [
  'M150 150q-22 0 -22 24v58q0 24 -20 24q20 0 20 24v58q0 24 22 24',
  'M220 150q-22 0 -22 24v58q0 24 -20 24q20 0 20 24v58q0 24 22 24',
  'M362 150q22 0 22 24v58q0 24 20 24q-20 0 -20 24v58q0 24 -22 24',
  'M292 150q22 0 22 24v58q0 24 20 24q-20 0 -20 24v58q0 24 -22 24',
] as const;

/** The braces only, cropped to them; `size` is the height in px. Decorative: aria-hidden. */
export function BrandMark({ size = 24 }: { size?: number }) {
  return (
    <svg
      className="brand-mark"
      viewBox="96 138 320 236"
      width={(size * 320) / 236}
      height={size}
      aria-hidden="true"
      focusable="false"
    >
      <g
        fill="none"
        stroke="currentColor"
        strokeWidth={22}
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

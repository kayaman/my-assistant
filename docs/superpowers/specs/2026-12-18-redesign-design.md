# The redesign: navy night, soft day, and a sun/moon button

## Intent
Replace the "Blank" look (one sheet of white paper, one blue ink, a highlighter, Fraunces titles)
with the redesign exported from the design canvas (`assistant-mcp.com redesign`: landing page and
app Home, each in a dark and a light artboard). Both artboards ship: the existing Light / Dark /
System setting picks between them, and a new sun/moon button flips them in one click.

## Tokens (`web/src/styles/app.css`, `:root`)
Still one `light-dark()` pair per token, keyed on `color-scheme` (`data-theme` pins it).

| token | light | dark |
| --- | --- | --- |
| `--bg` page | #F7F8FC | #060A22 |
| `--bg-2` sidebar, alternate sections | #EEF1F9 | #090F30 |
| `--surface` cards | #FFFFFF | #0D1540 |
| `--surface-2` | #F2F4FB | #152052 |
| `--line` / `--line-strong` | #DFE3F0 / #8A92B6 | #222C63 / #5664AE |
| `--ink` / `--muted` / `--faint` | #0B1446 / #4A5383 / #5C6590 | #EEF1FF / #AEB6DF / #8790C4 |
| `--accent` (orange) / `--accent-2` (links) | #C2410C / #3346D3 | #FF9A57 / #A3B4FF |
| `--cta` / `--on-cta` | #0B1446 / #FFFFFF | #FF8A3D / #1B0D03 |
| `--blank-bg` / `--blank-ink` | #FFE9D8 / #9A3412 | #31273F / #FFC29B |
| `--band` (closing call) | #0B1446 | #FF8A3D |

The old names (`--pane`, `--pane-2`, `--rule`, `--paper`, …) point at the new values, so every
screen follows without per-rule edits. Radii: chips 6px, controls 11px, cards 18px, pills round.
2px ink rules became 1px lines; focus rings are 2px `--accent-2`. `web/test/contrast.test.ts`
checks every new text/background pair at 4.5:1 in both schemes.

## Type
Bricolage Grotesque (variable, opsz + wght) for titles, weight 750 to 800, tight tracking. Inter
for the interface, JetBrains Mono for code, labels and blanks. Source Serif 4 still sets what you
read in a note. Fraunces stays only for printed and downloaded notes.

## What changed
- **Landing**: centred hero on a faint grid under a blue glow, an MCP pill, the working prompt
  card below; a "Connect it to" strip; sections with a mono label and a large headline; step,
  feature and ask cards; Connect AI as a segmented control beside an "Approve" card and a
  can / can't card; FAQ beside its head; the closing band inverted per scheme.
- **Home**: Bricolage greeting, outlined actions, cards with ruled heads and tiled rows. Prompts
  lead and take two columns on wide screens. The approval callout is orange-lined.
- **Shell**: the rail and sidebar sit on `--bg-2`; the current view is a card with a line ring and
  an orange icon; the library switcher is a card. Views sit on `--bg` and notes keep the surface
  as their sheet.
- **Sun/moon** (`web/src/ui/ThemeToggle.tsx`): in the landing bar and on the rail. It flips the
  scheme on screen and pins it (`toggleMode` in `theme.ts`); Settings → Appearance offers System
  again.

## What stayed
- The highlighter pen setting: it still fills the blanks in the editor and the note you are on in
  the tree.
- The brand mark and app icons (shared with the Flutter app and its PNG pipeline). The redesign's
  mark (an orange tile with two strokes) is a separate decision.
- The Flutter app (`app_theme.dart` NotesTokens) still has the Blank palette. That is a follow-up.

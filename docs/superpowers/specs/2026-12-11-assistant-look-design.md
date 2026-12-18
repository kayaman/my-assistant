# A new logo and look for Assistant: "Blank", in blue and orange

## Intent
v0.9.0 renamed the notes app to Assistant, a prompt library, and kept the old look on purpose. The user now
wants the look replaced, for two reasons they gave: it **still looks like Notes**, and it is **too plain,
with no character**. They chose the scope "identity plus restyled parts": a new logo, colours and typefaces,
and a new shape for buttons, panes, rows, corners and shadows, on web and Android together. Screens keep
their layout and behaviour.

From three directions drawn over the real app (A Blank, B Catalogue, C Console) they picked **A, in blue and
orange**.

Comparison page: https://claude.ai/artifact/ChzdcGcEE1GiWrMc5sWES5 (the section "A in blue and orange").
The stylesheet that drew it is kept beside this file as `2026-12-11-assistant-look-sketch.css`. It is a
sketch laid over the unmodified app, not product code. Where it and this document differ, this document wins
(the differences are listed under "Parts").

## The idea
One sheet of paper, one ink, and a highlighter. Two-ink printing: everything is printed in a single blue ink,
and the highlighter is orange. The highlighter marks the two things the product is about: **the blank you
fill in** (a prompt's `{{placeholder}}`) and **the thing you are on**. Nothing else is orange.

## Goals
- Assistant is recognisable as its own product in the browser tab, on the phone's home screen and inside the
  app, in light and dark.
- Web and the Flutter app carry the same tokens and logo geometry, as they do today. The typeface is shared
  again once Flutter takes the Editorial faces (see Type); until then Flutter keeps Archivo.
- Every text and background pair meets WCAG AA (4.5:1), in light and dark, and a test keeps it so.

## Non-goals / anti-goals
- No change to layout, navigation or behaviour: the rail, the folders column, the trail's columns and spines,
  the phone strip, the library home, every dialog's content and every shortcut stay as they are.
- No backend, API or sync change. Internal names stay (`NotesTokens`, `notes.theme`, `@notes/core`).
- The line icons stay.
- It must not look like Claude's own product (ivory, terracotta, a serif, the spark mark): the app sends
  prompts to Claude and has to read as a separate tool.
- Failure would be: orange spread over so many things that it stops meaning "blank" and "here"; text that is
  harder to read than today's; or a control that no longer looks like a control.

## Approaches
How to apply the look:
1. **Restyle in place through the tokens (chosen).** Change the values in the one token block each side
   already has (`web/src/styles/app.css` `:root`, `NotesTokens` in `app/lib/theme/app_theme.dart`), add the
   three tokens the look needs, and edit the part rules where they live. One look in the code, and the
   existing light/dark and settings machinery keeps working.
2. A second stylesheet laid over the old one, as the sketch did. Quick, but it leaves two looks in the code
   and every later change has to be made twice. Rejected.
3. Keep both looks behind a setting. Doubles the screens to test, and the user wants the old look gone.
   Rejected.

The user left the how to me; 1 is my call.

## Look (tokens)
Web CSS variables, and the same names and values in the Flutter `NotesTokens`.

| token | light | dark | used for |
|---|---|---|---|
| bg | #FFFFFF | #0B1446 | the sheet (same as pane: there is no grey ground any more) |
| pane | #FFFFFF | #0B1446 | columns, the folders column, the library |
| pane-2 | #EEF1FF | #131E5E | inset areas, code blocks, spines |
| ink | #1A2DB8 | #FFFFFF | text, icons, strong rules, the main button |
| ink-2 | #3447C4 | #D5DAF7 | secondary text |
| muted | #5560BF | #9AA4DC | hints, counts, quiet labels |
| rule | #C9D0F5 | #2B3888 | soft rules between rows, tag outlines |
| line (new) | = ink | = ink | the 2px rules that divide the sheet |
| hl (new) | #FF9A2E | #FF9A2E | the highlighter |
| hl-ink (new) | #0B1446 | #0B1446 | ink sitting on the highlighter (blue overprints orange to navy) |
| accent-soft | pen over white at 30% (#FFE2BF for orange) | #24338F | soft swipe: hover, the selected option in a menu or the palette |
| accent-softer | pen over white at 15% (#FFF1DF for orange) | #18246B | pale swipe: an empty blank, search matches |
| accent | = ink | = ink | accent-ink = pane |
| selection | pen over white at 55% (#FFC98A for orange) | #3A4BB8 | text selection |
| ok | #0A7F3F | #6FE0A0 | saved |
| danger | #C8102E | #FF8F8F | delete, errors |

Dark swipes and selection are the same navy tints for every pen, so text on them never depends on the pen. `muted` is retuned until it passes 4.5:1 on `accent-soft` in both schemes (the table's values give 4.43 light and 4.48 dark). `busy` and the three code colours (keyword, string, number) keep their roles; retune each so it passes 4.5:1
on `pane` and `pane-2` in both schemes (the current dark values were tuned for slate, not navy).

Scale tokens:
- radius: 2 (inline chips), 3 (buttons, inputs, rows, pills, the phone's floating button), 0 (columns, cards,
  spines, the prompt panel).
- elevation: none for panes. Floating things (menus, the palette, dialogs, sheets, the preview card, toasts)
  get a 2px ink outline and one soft shadow: light `0 14px 30px rgba(26,45,184,.2)`, dark
  `0 14px 30px rgba(0,0,0,.6)`.
- space, type sizes, motion and shell sizes do not change.
- browser `theme-color` and the PWA manifest colours follow `bg`: #FFFFFF light, #0B1446 dark (the manifest
  takes the light value).

## Type
Revised 2026-12-18 (branch `web-editorial-type`): the **Editorial** pairing replaces Archivo on web. All four
faces are SIL OFL variable fonts from `@fontsource-variable`, imported in `web/src/main.tsx`; each
`@font-face` is split by unicode-range and fetched only when a page uses it. Every size, weight, leading
and tracking value goes through the Type tokens in `web/src/styles/app.css` (`--font-*`, `--fw-*`,
`--fs-*`, `--lh-*`, `--tr-*`); stylesheets do not write raw values, except em sizes relative to the
editor's font size and the brand glyphs.

| role | face | file (axes) | weight | used for |
|---|---|---|---|---|
| display | Fraunces | `opsz.css` (wght, opsz) | 600 (`--fw-display`) | page and note titles, the name on sign-in, landing headline and section heads, editor h1-h2, empty-state heads |
| text | Source Serif 4 | `opsz.css` (wght, opsz) | 400, 600 | the note body, landing prose, previews of note text, the printed PDF |
| ui | Inter | `wght.css` (wght) | 400 / 500 / 600 / 700 | rails, rows, buttons, menus, fields, the palette, editor h3 and below |
| mono | JetBrains Mono | `wght.css` (wght) | 400, 600 | code, `{{arguments}}` |

- Body stays 17px (`--fs-body`), now on 1.6; the reading measure is 38rem (about 70 characters).
- `font-optical-sizing: auto` on the root, so Fraunces and Source Serif 4 adjust their detail to the size.
- Note text uses old-style figures, `text-wrap: pretty`, and hanging punctuation where supported; headings
  use lining figures and `text-wrap: balance`.
- The printed PDF (`printDocument` in `web/src/download.ts`) embeds Source Serif 4 for text and Fraunces
  for h1-h2, at 11pt on 1.5.
- **Flutter stays on Archivo for now** (`app/assets/fonts/`, `app_theme.dart`), so web and app differ in
  type until a follow-up brings the Editorial faces to Flutter. Colours, logo and parts stay shared.

## Parts
- **The sheet.** The ground and the panes are the same colour. The rail, the folders column and each column
  or spine are divided by a 2px `line` rule; no pane has a shadow, a margin around it or rounded corners.
- **Full highlighter** (`hl` with `hl-ink` text, in both schemes), on exactly these:
  1. an argument placeholder `{{name}}` in the editor and in a rendered note, weight 600;
  2. the chips that list a prompt's blanks in the library rows;
  3. the field you are typing in, in the "Use this prompt" panel;
  4. the row you are on: the current sidebar view and the current note in the tree, including its icon
     and its "more" button.
- **Pale swipe** (`accent-softer`): an empty field in the prompt panel (with a 2px ink underline), search
  matches. A `[[link]]` in a note is ink with a highlighter stroke under the lower 42% of the line (`hl` at
  60%).
- **Soft swipe** (`accent-soft`): hover on rows, menu items and outlined buttons; the selected option in a
  menu, the palette and autocomplete; drop targets.
- A built-in placeholder (`{{date}}`, `{{title}}`) fills itself, so it gets no highlighter: ink with a 2px
  ink underline.
- **Buttons.** Default: `pane` fill, 1.5px ink outline, weight 650. Main action: ink fill, `pane` text;
  hover darkens it toward `hl-ink`. Danger: `danger` fill, `pane` text (white on the dark scheme's light red would be 2.2:1). Quiet: no outline.
- **Inputs** (the library filter, text fields, the palette input): no box, a 2px ink underline.
- **Focus ring**: 2px ink, 2px offset, everywhere (orange on white would not be visible enough).
- **Prompt panel**: 2px ink outline, square, `pane` fill; field names in the interface face at weight 600.
- **Rail**: the current button is an ink square with a `pane` icon; an open toggle is ink with no fill.
- **Active trail column**: with no column borders left, its number sits in an ink square with `pane` text (the rail's "current" style); the other columns' numbers stay muted. Web `.column.active` in `web/src/styles/app.css`; Flutter `ColumnNumber` in `app/lib/workspace/trail/trail_columns.dart`.
- Tags: 1px `rule` outline. Role pill: 1px ink outline, no fill. Avatar: `pane` with a 1.5px ink ring.
- The phone's "New prompt" button: ink fill, radius 3.

Where this differs from the sketch: in the sketch, buttons turn full orange under the pointer, and the role
pill and some chips kept a pale fill. Hover is the soft swipe here, so that full orange keeps its two
meanings.

## The highlighter setting
Today's "Accent" setting (seven presets: Cobalt, Teal, Blue, Green, Purple, Rose, Amber) recolours the
accent. In this look the ink is fixed, so the setting becomes **Highlighter**: Orange (default), Yellow
#FFEE33, Pink #FF9EC4, Green #86E29B. Each is a fill that `hl-ink` reads on at 4.5:1 or better. Same list
and order in `web/src/theme.ts` and `app/lib/settings/app_settings.dart`; the soft and pale swipes and the
selection colour are mixed from the chosen pen.

The pen is stored in a new `pen` field of the settings (web `notes.theme`, Flutter settings); the old `accent`
field is read only when `pen` is missing, to pick the first pen ("Green" exists in both lists, so the two
fields must not share a name). That mapping (`penFromLegacyAccent(id)` in `web/src/theme.ts`, ported to
Dart) is left for the user to write: whether Amber becomes Orange, Rose Pink and Green Green, or everyone
starts on Orange, is their call. Prepare the function, its tests and its call site, leave the body, and stop
there for the user before running the suites or deploying.

## Logo
A highlighted blank between two braces. Geometry in a 512 box:
- tile: `#1A2DB8`, corner radius 112;
- the blank: rect x 196, y 212, 120 by 88, radius 10, `#FF9A2E`;
- the braces: stroke 34, round caps and joins, white, paths
  `M176 140q-30 0 -30 32v52q0 32 -28 32q28 0 28 32v52q0 32 30 32` and
  `M336 140q30 0 30 32v52q0 32 28 32q-28 0 -28 32v52q0 32 -30 32`.

In the app (rail, sign-in) the mark is drawn without the tile: braces in the current ink, the blank in `hl`,
cropped to viewBox `98 120 316 272`. The icon variants keep today's scales: favicon 1.08, maskable 0.8 on a
square tile, Android foreground and monochrome 0.82 with no tile (monochrome draws braces and blank in one
colour), iOS 1.2 on a square tile, Android launcher background `#1A2DB8`. PNGs are rendered by
`web/tool/make_icons.sh` and `app/tool/make_icons.sh`, as today.

## Where it lands
Web: `web/src/styles/app.css` (tokens, parts), `power.css` (library, prompt panel, palette), `editor.css`
(placeholders, links), `interactions.css`, `files/files.css`, `search/search.css`, `sharing/sharing.css`;
the 23 raw colours outside the token block move onto tokens. `web/src/theme.ts` (pens, `PAPER`, defaults),
`web/src/workspace/SettingsDialog.tsx`, `web/index.html`, `web/vite.config.ts`, `web/src/main.tsx` and
`web/package.json` (font), `web/src/ui/BrandMark.tsx` (used by `Gate.tsx`, `workspace/trail/Rail.tsx`),
`web/public/{icon,favicon,maskable}.svg`.

Flutter: `app/lib/theme/app_theme.dart` (`NotesTokens`, the font helpers, the part themes in `buildTheme`),
`app/lib/settings/app_settings.dart` and `settings_screen.dart`, `app/lib/app.dart`,
`app/lib/theme/brand_mark.dart` (used by `shell/sign_in_screen.dart`, `workspace/trail/rail.dart`),
`app/assets/fonts/`, `app/pubspec.yaml`, `app/assets/icon/*.svg`,
`app/android/app/src/main/res/values/ic_launcher_background.xml`.

## Verification
- A contrast test on each side reads the token values and fails under 4.5:1 for: ink, ink-2 and muted on
  pane, pane-2 and both swipes; `hl-ink` on each pen; ink on both swipes; `pane` on ink (the main button);
  `pane` on danger (the danger button); danger on pane.
- The existing suites stay green; the tests that pin the old look change with it (`web/test/theme.test.ts`,
  `brand.test.ts`, `pwaConfig.test.ts`, `gate.test.tsx`, `settings.test.tsx`,
  `app/test/settings/app_settings_test.dart`).
- `pnpm lint && pnpm typecheck && pnpm test`; `flutter analyze && flutter test` in `app/`.
- Screenshots of the real web app on its mock data (`VITE_MOCK_API=1`), at 390 / 820 / 1440, light and dark:
  library, a prompt open, a plain note with links, the palette, a menu, a dialog, settings, sign-in. Compare
  with the comparison page. The favicon reads at 16 and 32 px.
- `flutter test --update-goldens test/goldens/m13_screens_test.dart`, then look at the ten PNGs.
- Dev deploy and smoke; the installed PWA's icon; the Android launcher icon (normal and themed) and sign-in
  on a phone. Prod and a version tag only on the user's go-ahead.

## Calls I made (check these)
- All text is blue, including the body of a note (9.9:1 on white). Black body text with blue kept for titles,
  rules and buttons is the alternative.
- The dark scheme is a navy sheet with white ink, not black.
- "Accent" becomes "Highlighter" with four pens; the ink colour is not a setting.
- Hover is a pale orange swipe, not full orange.
- The logo tile is blue. It is close to the old cobalt tile in colour; the orange blank and the single pair
  of braces are what tell them apart.
- The library title grows from 36 to 44px on desktop; other sizes stay.
- Menus, dialogs, the palette and toasts get a 2px ink outline in place of a border-less shadow.

## Left to the builder
The order of work, how the Flutter part themes are expressed, the exact retuned `busy` and code colours, and
which of the existing radius and shadow constants are renamed or kept.

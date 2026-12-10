# M13: redesign, direction B "Trail"

## Intent
The user asked to improve usability and the look and feel "in a modern and innovative way". They chose a
bold redesign, three new interactions (a command palette for everything, link previews and side peek, focus
and reading modes), and both apps together. From three mockups (A Margin, B Trail, C Bar) they picked
**B. Trail**: following a `[[link]]` opens the note as a new column to the right, so the path of thought
stays visible; earlier columns fold into narrow vertical spines.

Mockup canvas: https://claude.ai/artifact/VZG5D7DT5ghobcbZKRmx5h (boards "Trail desktop", "Trail phone").

## Goals
- The trail is the shell on web and Flutter: columns, spines, a trail strip on phones.
- Command palette for everything (go to a note, or `>` to act), on Ctrl/Cmd-K, everywhere.
- Link hover preview (desktop) and peek sheet (touch: long-press a link).
- Focus mode (only the active column, chrome hidden) and reading mode (rendered, read-only).
- The usability fixes from the M13 assessment (below).

## Non-goals / anti-goals
- No backend or API change. No new sync behaviour. The trail is client state only.
- The Flutter editor stays a `TextField` (the "phone editor upgrade" was not chosen).
- Nothing that works today may stop working: offline, conflicts, M12 move/drag-and-drop, sharing, publish,
  history, trash, tasks, import/export, share target, settings, account deletion.
- Failure would be: a pretty shell where a note can no longer be found, created, moved or deleted in as few
  steps as today, or where keyboard and screen-reader users lose access.

## Look (tokens)
Type: **Figtree** (UI and note body), **Bricolage Grotesque** (note titles, headings in notes, column numbers
and spine labels). Both are SIL OFL, bundled (web: `@fontsource-variable/figtree`,
`@fontsource-variable/bricolage-grotesque`; Flutter: `app/assets/fonts/`). Newsreader / Literata are retired
from the UI (keep the Flutter font files until nothing references them, then drop them).

Colour (light / dark):
| token | light | dark |
|---|---|---|
| bg (behind the columns) | #E9ECEF | #0D0F12 |
| pane (a column) | #FFFFFF | #16191E |
| pane-2 (inset, spines, chips) | #F6F7F9 | #1B1F25 |
| ink | #14181C | #ECEFF3 |
| ink-2 | #3E4954 | #B9C1CB |
| muted | #5B6672 | #8C96A2 |
| rule | #D5DAE0 | #2A3038 |
| accent (default "Cobalt") | #2545D3 | #8FA5FF |
| accent-soft | #E4E9FB | #1E2748 |
| ok (saved) | #1F9D6B | #4FC08D |

Accent presets: **Cobalt (#2545D3 / dark #8FA5FF) is added first and becomes the default**; the existing six
stay, so a stored choice is kept. Same list and order in `web/src/theme.ts` and `app/lib/settings/app_settings.dart`.

Scale tokens (web CSS variables and a Flutter `ThemeExtension` with the same names and values):
- space: 4, 8, 12, 16, 20, 24, 32, 44 px
- radius: 4 (inline chips), 8 (buttons, inputs, list rows), 12 (columns, cards, spines), 20 (sheets, pills)
- type: 12, 13, 15, 17 (body), 20, 24 (h2), 32 (phone title), 40 (desktop title); body line-height 1.65
- motion: 120 ms (press), 200 ms (open/close), 280 ms (column slide); all off under reduced motion
- elevation: one shadow for floating things (preview card, palette, sheets):
  light `0 12px 36px rgba(15,25,60,.16)`, dark `0 12px 36px rgba(0,0,0,.5)`
Dark is defined once on web (one variable block used by both `[data-theme=dark]` and the media query).

## The trail (shared rules)
`packages/core/src/trail.ts` (tested in `packages/core/test/trail.test.ts`) is the reference; Flutter ports it
to `app/lib/core/trail.dart` with the same tests. A trail is `{ids, active, win}`:
- Opening a note from outside a column (tree, palette, search, tasks, daily note, new note) starts a fresh
  trail of one.
- Clicking a link in column i: `trailFollow` (drops the columns after i, opens the target after it; a note
  already in the trail is just activated). Shift-click: `trailReplace` in place. "Open beside" (preview card,
  peek, palette action): `trailAppend`.
- Max 12 columns. Close a column with its x button (or Ctrl/Cmd-W).
- Layout tiers by width: phone < 700, tablet 700-1199 (one open column + spines), desktop >= 1200 (two open
  columns = `win`, `win+1` + spines for the rest). `trailOpen` says which are open.
- The URL / route still names the **active** note only (`/v/<vault>/n/<id>`); back/forward and deep links go
  through `trailSync`. The trail itself is kept per vault in sessionStorage (web) / memory (Flutter).
- Trashed notes leave the trail (`trailRemove`); a note created offline keeps its column (`trailSwapId`).
- Only the active column has the live editor with autosave. Other open columns show the note read-only
  (rendered); clicking into one activates it. This keeps one editor, one autosave, one conflict flow.

## Shell, desktop and tablet (>= 700)
Left to right:
1. **Rail** (56 px): brand mark `[[ ]]`, Folders (toggles the folder panel), Search / go to or do anything
   (opens the palette), Tasks, Trash; at the bottom the sync status dot (with its existing chip text as the
   tooltip and the same click behaviour), vault switcher and account/settings menu.
2. **Folder panel** (toggle from the rail, 280 px, remembered per device): today's sidebar content (vault name,
   pins, tree with M12 drag-and-drop and menus, tags, new note / new folder). It pushes the columns, it does
   not overlay them, on desktop; on tablet it overlays with a scrim.
3. **Spines** (52 px each) for folded columns: column number and the note title written vertically; click to
   activate. Order = trail order; spines before the open window go left of it, after it go right of it.
4. **Open columns**: each is a rounded pane with a header row (column number, folder path in muted text,
   Read, Focus, overflow menu with the note's actions, close x), the title (Bricolage 40), the body, and at
   the bottom "Linked from N notes" with the backlinks (replaces the right panel's backlinks list). The active
   column has a 1.5 px accent border and accent-coloured number. The outline moves into the overflow menu /
   palette ("Go to heading").
The old top bar and right panel go away; everything they offered is reachable from the column header menu,
the rail, or the palette.

## Shell, phone (< 700)
- A **trail strip** on top (52 px): pill buttons "1 Reading list › 2 Architecture › 3 Buildings", the active
  one filled with the accent; scrolls horizontally, the active pill kept in view. A menu button at the left
  opens the folder panel as a drawer; a search button at the right opens the palette.
- One column at a time. Following a link adds a column (strip grows). Swipe right / system back goes to the
  previous column.
- A **new note** button (FAB on Flutter, a floating button on web) when the tree or an empty state is shown.

## Interactions
- **Palette** (Ctrl/Cmd-K; rail search button; phone search button): fuzzy over note titles, recent first.
  `>` switches to actions. Each action shows its shortcut. Actions (where applicable to the active note/vault):
  New note, New folder, Daily note, Rename note, Move to folder, Pin/Unpin, Delete, Read mode, Focus mode,
  Open link beside..., Go to heading, Close column, Keep offline / Stop keeping offline (folder of the note),
  Publish / Unpublish, Version history, Share vault, Export vault, Import, Switch vault, Theme: light/dark/system,
  Settings, Show keyboard shortcuts. One registry (web `web/src/commands.ts`, Flutter
  `app/lib/workspace/commands.dart`) feeds the palette and the shortcuts list.
- **Hover preview** (desktop web, Flutter desktop with mouse): hover a wikilink chip 350 ms -> a card with the
  title and the first ~240 chars of the note (from the local store, so it works offline), and the hint
  "Click to open as column N. Shift-click to replace this one." Missing notes: "No note called X yet. Click to
  create it." Esc or moving away closes it.
- **Peek** (touch: long-press a link): a bottom sheet with title and the start of the note, buttons
  "Open as N" (follow) and "Close".
- **Focus** (column header, palette, Ctrl/Cmd-.): only the active column, centred at 44rem measure; rail,
  spines, folder panel and other columns hidden; Esc leaves.
- **Read** (column header, palette, Ctrl/Cmd-E): the active column renders the note read-only (web: the
  public page renderer without markup; Flutter: the existing preview), links still followable. Toggle back
  with the same control. Remembered per note for the session.

## Usability fixes (from the assessment)
- Note rows get a full menu (rename, move, pin, delete); row actions visible on touch (`@media (hover: none)`).
- Pressed states on every button (scale .97 / darker fill, 120 ms).
- Toasts stack (max 3), with severity (info / success / error); errors stay until dismissed.
- Designed empty states with one action each (no notes, empty folder, no search results, empty trash,
  no tasks). Wording: "Try again" everywhere (never "Retry").
- Keyboard shortcuts list (palette action and `?`).
- Flutter: long-press menus on tree rows (row menu buttons stay only on desktop), comfortable row height
  (48), no raw exception text (map to plain messages), `Semantics`/tooltips on every icon-only control,
  skeletons instead of spinners for the tree and the note.

## Verification
- Tests: the existing suites stay green; new unit tests for the trail port, the command registry, the
  preview text excerpt, and widget/component tests for columns, spines, strip, palette actions, peek, focus
  and read.
- Screenshots (Playwright, web mock mode `VITE_MOCK_API=1 pnpm dev`) at 390 / 820 / 1440, light and dark.
- Flutter golden-free screenshots via a widget test harness at the same widths.
- Gates, dev deploy, dev APK; prod and the v0.7.0 tag only on the user's go-ahead.

## Calls I made (check these)
- Note body moves from serif (Newsreader / Literata) to Figtree, as in the mockup.
- Cobalt becomes the default accent; teal stays as a preset.
- Only the active column is editable; others are read-only renders until clicked.
- The outline and tags lose their permanent panel (palette and folder panel instead).
- Tablet tier 700-1199 shows one open column plus spines.

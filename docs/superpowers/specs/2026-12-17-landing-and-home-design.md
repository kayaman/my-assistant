# A proper landing page, and a Home that asks for what it needs

## Intent
The landing page (`/landing`, and `/` when signed out) was the usage manual on one centred column:
correct and complete, but it read like a README. It now says what Assistant is in one screen,
lets a visitor try the core idea (fill in a prompt's blanks), and keeps every usage instruction
underneath, easier to scan. In the app, Home gets tighter and starts telling the user when an AI
client waits for their approval, the step people most often miss.

## Landing page (`web/src/Landing.tsx`, styles in `web/src/styles/app.css`)
Same look as the app ("Blank": one sheet, one ink, the highlighter only on blanks and on the thing
you are on). Left-aligned, one wide column (76rem), each section a 2px ink rule with its title on
the left and its content on the right.

- **Bar** (sticky): the mark and name, links to the sections, and Sign in (or Open Assistant).
  The links hide under 760px.
- **Hero**: "Write it once. Run it by name." The headline is sized by its column (container query
  units) so each sentence stays on one line at every width. Beside it, a working copy of the
  "Use this prompt" panel: type in the blanks, the prompt fills in, Copy prompt copies the result.
  It is the only interactive flourish on the page; there is no motion on load.
- **How it works**: three numbered steps (a real sequence), numbered with the trail's ink square.
- **What's in it**: eight features as rows, two to a line, like the prompt library.
- **Connect AI**: the server URL and client ID with Copy, then one client at a time in tabs
  (Claude, Claude Code, ChatGPT, Other clients). Every panel stays in the markup (`hidden` when
  inactive). Arrow keys, Home and End move between tabs. Then "Approve the connection".
- **What to ask**: the example requests as the user's side of a chat.
- **Questions**: getting started, prompt vs skill, everyday notes, the two sign-in errors, and
  what a connected AI can't do — the old sections' text, as answers.
- A closing band in ink (the sheet inverted), then a small footer.

`/landing` checks this browser's stored session (no network) and, when there is one, offers
"Open Assistant" instead of signing in again. A link straight to a section
(`/landing#landing-connect`) scrolls there once the page and its font have loaded.

## Home (`web/src/workspace/HomeView.tsx`)
- **An AI client is waiting for your approval**: when this build has an MCP server, Home loads
  `GET /api/mcp/connections` (query `['mcp-connections']`, online only) and, while any connection
  is pending, shows a callout above everything with Review (opens Settings → Connect AI, where the
  connections list is). Closing Settings refreshes the count.
- The "Use your prompts in Claude and ChatGPT" card now disappears once a client is approved;
  while the list is unknown (loading, offline, failed) it shows as before.
- Quick actions are one compact row of outlined controls (icon and label), New prompt first.
  "Find anything" keeps Ctrl K as its tooltip and `aria-keyshortcuts`. Two to a row on phones.
- Spec fixes from the "Blank" look: rows hover with the soft swipe (it was `--pane`, invisible
  on the white sheet), cards are square, the page title uses the phone size on phones.

## Elsewhere
- The empty Prompts page lines its buttons up with its text and shows an example prompt with its
  blank highlighted.
- Tasks explains itself in words ("Every checkbox in this library's notes") before the syntax.

## Not changed
Settings → Connect AI keeps its single-column instructions; moving it onto the same tabs is the
obvious next step (its tests walk the view's element tree, so they would change with it). No
backend, API or Flutter change.

## Verification
- `web/test/landing.test.tsx`: sign-in and signed-in variants, every section and nav link, every
  usage instruction, MCP values and client steps, tabs (one panel at a time, arrow keys wrap),
  copy and copy failure, the demo filling and copying.
- `web/test/homeView.test.tsx`: connection counts, the approval callout (one and several,
  offline), when the connect card shows, quick-action order.
- `pnpm lint && pnpm typecheck && pnpm test`; screenshots on mock data at 390 / 820 / 1024 /
  1440, light and dark.

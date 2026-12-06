# notes.magj.dev — design

Status: approved 2026-12-06


## Context
You want your own Obsidian-style note app: Markdown notes, folders, tags, `[[wikilinks]]` with backlinks, full-text search, and file attachments. It runs at **notes.magj.dev** with **Google sign-in**, and has two clients: a **web PWA** and a **Flutter app** for mobile and desktop. Decisions from our Q&A:
- **Cloud-only**: the server is the source of truth, with no offline editing. The PWA caches only the app shell.
- **Multi-user**: anyone can sign in with Google and gets private vaults. Vaults can be **shared with other users as viewer or editor**. When two people save the same note, the later save loses: it gets a conflict prompt instead of overwriting. Version history keeps earlier versions. There is no live co-editing.
- **Editor**: Markdown live preview in the Obsidian style (CodeMirror 6 on web).
- **Attachments**: any file type up to about 100 MB. Images and PDFs preview inline.
- **Hosting**: AWS serverless in the existing account. The `magj.dev` zone is already in Route53.
- **Out of v1**: graph view, public links, realtime collaboration, offline mode.

The folder `~/Projects/notes` is empty. Right now it falls under the `~/Projects` checkpoint repo, so per your CLAUDE.md it gets its own `git init` and a `.gitignore` before any other file is created. Nothing reusable turned up in blogmarks or magj-dev: blogmarks' Cognito pool has no Google IdP. The repo layout and CDK style still follow blogmarks (`cdk/`).

## Architecture (my calls, stated so you can veto)
```
notes.magj.dev  ── CloudFront ─┬─ /*      → S3 (web PWA build)
                               └─ /api/*  → API Gateway HTTP API → Lambda (Node 22, TS)
auth.notes.magj.dev → Cognito Hosted UI (Google IdP only), JWT authorizer on API
DynamoDB (single table)   S3 notes bucket (versioned: note bodies + attachments)
SQS FIFO (group=vaultId) → indexer Lambda → per-vault search index in S3
```
- **Same-origin API** (`/api` behaviour on the same CloudFront) means no CORS and gives a single domain.
- **Note bodies live in S3 with versioning on**, so version history comes free (`ListObjectVersions`). Metadata lives in DynamoDB: path, title, tags, version counter, updatedBy.
- **Saves are guarded by the version counter.** A save sends `If-Match: <version>`. DynamoDB applies it as a conditional write, and a stale version gets HTTP **409** with the server copy. The client then shows "keep mine / take theirs / view diff".
- **Search uses a MiniSearch index per vault, stored in S3**, not OpenSearch Serverless, whose minimum is about $350/mo. Every write puts a message on SQS FIFO grouped by vault. That gives each vault one indexer at a time, so there are no lost updates. The search Lambda loads the index and caches it while warm. This works up to tens of thousands of notes per vault, and the index can be swapped out later behind the same `/api/search` endpoint.
- **Links are parsed on the server when a note is saved.** The `[[target]]`, `[[target|alias]]` and `#tag` occurrences are stored as edge items. A GSI answers backlinks.
- **Attachments** use presigned S3 PUT; uploads over 100 MB are rejected by policy and by the client. Downloads use presigned GET, served through the API so access is checked on every request.
- **Sharing**: a `Member` item has the role `owner|editor|viewer`. An invite by email creates a `PendingInvite`, which is accepted automatically on the invitee's first Google login with that verified email. Every handler goes through one authorization helper, `requireRole(vaultId, minRole)`.

### DynamoDB single-table keys (sketch)
| Entity | PK | SK | GSI1 |
|---|---|---|---|
| User | `USER#sub` | `PROFILE` | `EMAIL#email` |
| Vault | `VAULT#id` | `META` | |
| Member | `VAULT#id` | `MEMBER#sub` | `USER#sub` → vaults I can access |
| Invite | `INVITE#email` | `VAULT#id` | |
| Folder | `VAULT#id` | `FOLDER#path` | |
| Note | `VAULT#id` | `NOTE#noteId` | `VAULT#id` / `PATH#path` (lookup by path/title) |
| Link | `VAULT#id` | `LINK#src#dst` | `VAULT#id#dst` → backlinks |
| Tag | `VAULT#id` | `TAG#tag#noteId` | |
| Attachment | `VAULT#id` | `FILE#fileId` | |

## Repo layout (pnpm workspace + separate Flutter app)
```
notes/
  .gitignore            # .env*, secrets, cdk.out, node_modules, build/, *.keystore, google-services*.json
  api/openapi.yaml      # single API contract: TS types generated via openapi-typescript, Dart client generated via openapi-generator
  packages/core/        # shared TS: markdown link/tag parser, path rules, role checks (used by backend and web)
  backend/              # Lambda handlers (notes, folders, vaults, members, files, search, indexer)
  web/                  # Vite + React + TS, CodeMirror 6, vite-plugin-pwa
  infra/                # AWS CDK (TS): Cognito, DDB, S3, SQS, Lambdas, HTTP API, CloudFront, ACM, Route53
  app/                  # Flutter (Android, iOS, Linux, Windows, macOS)
  docs/superpowers/specs/2026-12-06-notes-design.md
```

## Clients
**Web PWA (`web/`)**
- React + TanStack Query for server state.
- Three-pane layout: folder tree and tags on the left, the editor in the middle, backlinks and outline on the right.
- The editor is CodeMirror 6 with `@codemirror/lang-markdown` plus a live-preview decoration plugin that hides Markdown syntax away from the cursor and renders headings, emphasis, links, `[[wikilinks]]` and embedded images. Wikilinks get autocomplete.
- Autosave runs about 1 s after typing stops and sends `If-Match`.
- Attachments can be dragged and dropped or pasted, and are inserted as `![[file.png]]`.
- Search opens as a Cmd-K palette.
- Sign-in uses Cognito Hosted UI with PKCE (`oidc-client-ts`).
- The PWA is installable through a manifest, and its service worker caches only the app shell.

**Flutter (`app/`)**: mobile, plus desktop for Linux, Windows and macOS.
- Riverpod for state, `dio` with the generated Dart client.
- Sign-in uses PKCE in the system browser: `flutter_appauth` on mobile and a loopback redirect on desktop. Google blocks sign-in inside embedded webviews.
- The v1 editor toggles between editing and preview, using `markdown_widget` or `flutter_markdown_plus`, because the old `flutter_markdown` package is discontinued. It has the same folder tree, tags, backlinks, search, attachments (`file_picker`) and conflict prompt as the web app. Live preview in Flutter is out of v1.

## Milestones (each ends deployed + verified)
1. **Bootstrap**
   - Run `git init`, add `.gitignore`, set up the workspace, CI (GitHub Actions: lint, test, `cdk synth`) and the design doc.
   - **Manual step for you:** create a Google OAuth client in Google Cloud Console, with redirect `https://auth.notes.magj.dev/oauth2/idpresponse`. Its secret goes into Secrets Manager.
2. **Infra + auth**
   - CDK deploys Cognito (Google IdP), the ACM certs (us-east-1), CloudFront, Route53 records for `notes`/`auth.notes`, and a `GET /api/me` endpoint. First login creates the User item, a default vault, and accepts any pending invites.
3. **Notes API**: CRUD for vaults, folders and notes, rename and move (paths are rewritten), version guard (409), version history and restore. Tags and links are parsed on save.
4. **Web PWA**: shell, auth, tree, live-preview editor, autosave, conflict prompt, history view.
5. **Attachments**: presigned upload and download, previews, embeds.
6. **Links, backlinks, search**: backlinks panel, wikilink autocomplete, SQS indexer, search palette.
7. **Sharing**: invite by email, member list, role changes, enforcement of the viewer role in both UIs.
8. **Flutter app**: covers the same features as milestones 3 to 7. Debug builds for Android and Linux are verified against prod.

**Where you write the code (learning mode).** I'll set up the surrounding code and leave a TODO at each of these spots for you to fill in, 5 to 10 lines each:
- (a) The wikilink resolution rule in `packages/core/links.ts`: how `[[Foo]]` picks a note when several have the same title (shortest path, same folder, or the first match).
- (b) The merge policy in the web conflict prompt.
- (c) The rule for accepting an invite when the Google email differs only by case or by a `+tag`.

## Verification
- **Unit tests (vitest):** the link and tag parser, path rename rules, `requireRole` matrix, and conditional-write 409 path (aws-sdk-client-mock).
- **Integration:** a `cdk deploy` of a `dev` stage (`dev.notes.magj.dev`), then a script that signs in with test users and checks:
  - note CRUD;
  - a 409 on a stale save;
  - an attachment of about 100 MB uploads and one over 100 MB is rejected;
  - backlinks;
  - search hits after the indexer runs;
  - a viewer gets 403 on write;
  - an invited user sees the shared vault.
- **E2E:** Playwright against the dev stage covering login, writing a note with `[[link]]`, the backlink appearing, a pasted image rendering, and Lighthouse PWA installability. The login uses a Cognito test user, because Google login cannot be automated.
- **Flutter:** `flutter test` (widget tests) and a manual smoke test on Linux desktop and Android.
- **Cost check after deploy:** at idle the bill should be about $1–3/mo (Route53, S3, Secrets Manager). Nothing should be always-on.

## Open items for you (no answers needed to start)
- The Google OAuth client and consent screen (milestone 1, a manual step).
- An Apple developer account for iOS/macOS signing. Until then only Android, Linux and Windows builds get produced.

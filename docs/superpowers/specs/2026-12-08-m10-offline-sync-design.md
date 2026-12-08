# M10 — Offline-first and live sync

## Intent
Notes should keep working without a connection: open and read any note in a vault,
keep editing, create new notes, and have it all sync up automatically when the
connection is back. Changes made on another device show up without a reload.
The user said "dive in", so the scope and approach below are my calls.

## Goals
- Whole-vault read offline (note bodies + tree) on web (PWA) and Flutter (Android, Linux).
- Offline edit of existing notes and offline note creation, replayed on reconnect.
- Live-ish updates: changes from other devices appear within ~30 s while the app is
  visible, and at once on focus / back online / app resume.
- Clear offline indicator and pending-changes count; online-only actions disabled offline.

## Non-goals
- Offline rename/move/delete, folders, uploads, publish, pins, members, settings,
  import/export, history/restore (online-only, disabled with a hint).
- Offline full-text search, backlinks, tags, tasks, trash (online; title search works).
- Caching attachments for offline (only what the HTTP cache already holds).
- Push channel (WebSockets) and real-time co-editing.

## Anti-goals
- Silently overwriting anyone's text. Conflicts always go through the existing conflict
  flow (local text kept as a draft).
- Local data surviving sign-out or account deletion, or leaking between users on a device.

## Approaches considered
1. **Poll the existing tree with ETag/304 + a notes batch endpoint** (chosen). The tree
   already lists every note with its version, so it is the change feed. A 304 makes idle
   polls cheap; a batch endpoint makes the first full download and catch-ups fast. Small
   server change, no new infra.
2. A server change feed (`changes?since=`) keyed by a time-ordered GSI. Cheaper per poll for
   huge vaults, but needs a new index, deletion tombstones and backfill — not worth it for
   personal vaults of hundreds to low thousands of notes.
3. WebSocket push (API Gateway WebSocket API + connection table + fan-out). Instant, but a
   new API, auth path and fan-out Lambda; polling at 30 s meets the goal.

## Design
- Contract: the "M10" section at the end of `packages/core/src/api.ts` (binding).
- Server: ETag/If-None-Match on `GET tree`; `POST notes-batch` (viewer) with size budget;
  infra route + test. CloudFront `/api/*` forwards `If-None-Match` already
  (ALL_VIEWER_EXCEPT_HOST_HEADER, caching disabled).
- Web: IndexedDB store (`idb`) per user: vaults' trees, note bodies, outbox. A sync engine
  (poll, diff by version, batch fetch, replay outbox) independent of React, plus hooks.
  Reads go local-first; the editor autosaves into the outbox when offline. The existing
  localStorage drafts stay as the crash-safety net. Wiped on sign-out/account deletion.
- Flutter: file store under the app support dir `offline/<userId>/<vaultId>/` (tree.json,
  notes/<id>.json, outbox.json), atomic writes, 0600; same sync engine semantics in Dart;
  connectivity from request failures + periodic retry (no new plugin needed); poll on
  timer while resumed, on app resume. Wiped on sign-out/account deletion.
- UI (both): offline banner/chip with pending count ("Offline · 3 changes waiting"),
  "Synced just now" when idle; disabled online-only actions with a tooltip.

## Left to the builders
Exact module layout, poll backoff on errors, IndexedDB schema versioning, how temp ids
look, wording of the indicator.

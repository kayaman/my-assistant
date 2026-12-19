/**
 * Turning the free-form "library" (formerly "vault") and "note" tool arguments into ids, with
 * errors an assistant can act on. Authorization stays with requireRole (membership +
 * deleted-account tombstone).
 */
import { GetCommand } from '@aws-sdk/lib-dynamodb';
import { type Role, roleAtLeast } from '@notes/core';
import { requireRole } from '../auth';
import { ddb, TABLE } from '../db/client';
import { isDeleted } from '../db/guards';
import { keys } from '../db/keys';
import { HttpError } from '../http';
import { normalizePath, pathKey, titleFromPath } from '../lib/parse';
import { getNoteItem, listNoteItems, type NoteItem } from '../repo/notes';
import { listSharedNotes } from '../repo/shares';
import { listVaults } from '../repo/users';

/** A refusal whose message is shown to the assistant as is. */
export class ToolError extends Error {}

export const ACCOUNT_DELETED = 'This account has been deleted; its notes are no longer available.';

const quoted = (s: string) => JSON.stringify(s);

export type VaultRef = {
  id: string;
  name: string;
  role: Role;
  /**
   * Share-only access: the caller is not a vault member, so only these note ids (shared
   * with at least the role this resolution required) are visible. Undefined for members.
   */
  accessibleIds?: ReadonlySet<string>;
};

/**
 * A tool's library argument: `library`, or `vault`, its old name, still accepted for one release
 * so a Claude session that read the old tool list keeps working. One of them is required.
 */
export function pickLibrary(library: string | undefined, vault: string | undefined): string {
  const ref = library ?? vault;
  if (!ref) {
    throw new ToolError(
      'The library argument is missing: pass "library", the library id or name (list_libraries shows them).',
    );
  }
  return ref;
}

/**
 * The caller's vault named by `ref` (id, or name case-insensitively, which must be unique),
 * checked with requireRole for at least `minRole`.
 */
export async function resolveVault(sub: string, ref: string, minRole: Role): Promise<VaultRef> {
  const wanted = ref.trim();
  const vaults = await listVaults(sub);
  let hit = vaults.find((v) => v.id === wanted);
  if (!hit) {
    const named = vaults.filter((v) => v.name.toLowerCase() === wanted.toLowerCase());
    if (named.length > 1) {
      throw new ToolError(
        `Several of your libraries are named ${quoted(wanted)}: ${named
          .map((v) => `${quoted(v.name)} (id ${v.id})`)
          .join(', ')}. Pass the library id instead.`,
      );
    }
    hit = named[0];
  }
  if (!hit) {
    if (await isDeleted(sub)) throw new ToolError(ACCOUNT_DELETED);
    // Share-only libraries: vaults where the caller holds per-note shares but no
    // membership. The accessible set is limited to shares meeting `minRole`, so a
    // viewer-only share cannot be written through an editor resolution (and vice versa).
    const shared = await listSharedNotes(sub).catch(() => []);
    const byVault = new Map<string, { name: string; notes: { id: string; role: Role }[] }>();
    for (const s of shared) {
      const g = byVault.get(s.vaultId) ?? { name: s.vaultName, notes: [] };
      g.notes.push({ id: s.noteId, role: s.role });
      byVault.set(s.vaultId, g);
    }
    let sharedHit = [...byVault.entries()].find(([id]) => id === wanted);
    if (!sharedHit) {
      const named = [...byVault.entries()].filter(
        ([, g]) => g.name.toLowerCase() === wanted.toLowerCase(),
      );
      if (named.length > 1) {
        throw new ToolError(
          `Several shared libraries are named ${quoted(wanted)}: ${named
            .map(([id, g]) => `${quoted(g.name)} (id ${id})`)
            .join(', ')}. Pass the library id instead.`,
        );
      }
      sharedHit = named[0];
    }
    if (sharedHit) {
      const [id, g] = sharedHit;
      const atRole = g.notes.filter((n) => roleAtLeast(n.role, minRole));
      if (!atRole.length) {
        throw new ToolError(
          `You have only viewer access to the shared notes in library ${quoted(g.name)}: changing notes there needs an editor share on the note.`,
        );
      }
      return {
        id,
        name: g.name,
        role: atRole.some((n) => n.role === 'editor') ? 'editor' : 'viewer',
        accessibleIds: new Set(atRole.map((n) => n.id)),
      };
    }
    const list = vaults.map((v) => `${quoted(v.name)} (id ${v.id})`).join(', ');
    throw new ToolError(
      vaults.length
        ? `No library ${quoted(wanted)}. Your libraries: ${list}.`
        : 'You have no libraries yet. Create one in the Notes app first.',
    );
  }
  let role: Role;
  try {
    role = await requireRole(hit.id, sub, minRole);
  } catch (err) {
    if (err instanceof HttpError && err.error === 'forbidden') {
      throw new ToolError(
        minRole === 'viewer'
          ? `You no longer have access to library ${quoted(hit.name)}.`
          : `You are a ${hit.role} of library ${quoted(hit.name)}: changing notes there needs the editor or owner role.`,
      );
    }
    throw err;
  }
  return { id: hit.id, name: hit.name, role };
}

/** Note id at `path` (any case) via its path lock, or undefined. */
export async function noteIdAtPath(v: string, path: string): Promise<string | undefined> {
  const { Item } = await ddb.send(
    new GetCommand({
      TableName: TABLE,
      Key: keys.pathLock(v, pathKey(path)),
      ConsistentRead: true,
    }),
  );
  return typeof Item?.noteId === 'string' ? Item.noteId : undefined;
}

async function itemOrUndefined(v: string, id: string): Promise<NoteItem | undefined> {
  try {
    return await getNoteItem(v, id);
  } catch (err) {
    if (err instanceof HttpError && err.status === 404) return undefined;
    throw err;
  }
}

function notFound(ref: string, vault: VaultRef): ToolError {
  return new ToolError(
    `No note ${quoted(ref)} in library ${quoted(vault.name)}. Use list_notes or search_notes to find it, then pass its id or full path.`,
  );
}

/**
 * The note named by `ref`: its id; a path ("a/b.md", ".md" optional, any case) when it has a
 * '/'; otherwise a title like a [[wikilink]] ("b" or "b.md"). Several notes with that title is
 * an error listing their paths, except that "b.md" also names the root-level note b.md exactly.
 */
export async function resolveNote(vault: VaultRef, ref: string): Promise<NoteItem> {
  const v = vault.id;
  const raw = ref.trim();
  if (!raw) throw new ToolError('The note argument is empty: pass a note id, path or title.');
  // Share-only caller: notes outside the accessible set do not exist for them.
  const visible = (item: NoteItem) => !vault.accessibleIds || vault.accessibleIds.has(item.id);

  if (raw.length <= 128 && !/[/\\]/.test(raw)) {
    const byId = await itemOrUndefined(v, raw);
    if (byId) {
      if (!visible(byId)) throw notFound(raw, vault);
      return byId;
    }
  }

  let path: string;
  try {
    path = normalizePath(raw);
  } catch {
    throw notFound(raw, vault);
  }

  if (path.includes('/') || /\.md$/i.test(path)) {
    for (const p of /\.md$/i.test(path) ? [path] : [`${path}.md`, path]) {
      const id = await noteIdAtPath(v, p);
      const item = id ? await itemOrUndefined(v, id) : undefined;
      if (item && visible(item)) return item;
    }
    if (path.includes('/')) throw notFound(raw, vault);
  }

  const title = path.replace(/\.md$/i, '').toLowerCase();
  const all = await listNoteItems(v, ['id', 'path']);
  const hits = all
    .filter((n) => titleFromPath(String(n.path)).toLowerCase() === title)
    .filter((n) => !vault.accessibleIds || vault.accessibleIds.has(String(n.id)))
    .sort((a, b) => String(a.path).localeCompare(String(b.path)));
  if (hits.length > 1) {
    throw new ToolError(
      `${quoted(raw)} matches ${hits.length} notes: ${hits
        .map((h) => quoted(String(h.path)))
        .join(', ')}. Pass the full path or the id instead.`,
    );
  }
  const item = hits[0] ? await itemOrUndefined(v, String(hits[0].id)) : undefined;
  if (!item) throw notFound(raw, vault);
  return item;
}

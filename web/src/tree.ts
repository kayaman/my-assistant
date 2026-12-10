import { type NoteMeta, PROMPTS_FOLDER, type TreeFile } from '@notes/core';

export type TreeNode =
  | { kind: 'folder'; name: string; path: string; children: TreeNode[] }
  | { kind: 'note'; name: string; path: string; note: NoteMeta }
  /** M11b: an attachment in its folder. */
  | { kind: 'file'; name: string; path: string; file: TreeFile };

const ORDER = { folder: 0, note: 1, file: 2 } as const;

type Folder = Extract<TreeNode, { kind: 'folder' }>;

/**
 * Nest the flat `GET /tree` lists. Folders sort before notes, notes before attachments
 * (M11b), each alphabetically; the Prompts folder comes first. With `tag`, only notes carrying it are kept, and only folders
 * that contain one.
 */
export function buildTree(
  folders: readonly string[],
  notes: readonly NoteMeta[],
  tag?: string,
  files: readonly TreeFile[] = [],
): TreeNode[] {
  const root: Folder = { kind: 'folder', name: '', path: '', children: [] };
  // Keyed case-insensitively: 'Projects' and 'projects/x.md' share one node. The first
  // casing seen wins, and the folder list is read before note paths, so its casing is preferred.
  const byPath = new Map<string, Folder>([['', root]]);

  const ensure = (path: string): Folder => {
    const hit = byPath.get(path.toLowerCase());
    if (hit) return hit;
    const cut = path.lastIndexOf('/');
    const parent = ensure(cut < 0 ? '' : path.slice(0, cut));
    const name = path.slice(cut + 1);
    const f: Folder = {
      kind: 'folder',
      name,
      path: parent.path ? `${parent.path}/${name}` : name,
      children: [],
    };
    parent.children.push(f);
    byPath.set(path.toLowerCase(), f);
    return f;
  };

  const shown = tag ? notes.filter((n) => n.tags.includes(tag)) : notes;
  if (!tag) for (const f of folders) ensure(f);
  for (const n of shown) {
    const cut = n.path.lastIndexOf('/');
    ensure(cut < 0 ? '' : n.path.slice(0, cut)).children.push({
      kind: 'note',
      name: n.title,
      path: n.path,
      note: n,
    });
  }
  if (!tag) {
    for (const f of files) {
      const parent = ensure(f.folder);
      parent.children.push({
        kind: 'file',
        name: f.name,
        path: parent.path ? `${parent.path}/${f.name}` : f.name,
        file: f,
      });
    }
  }

  // The vault's saved prompts come first: the Prompts folder heads the root.
  const first = (n: TreeNode) =>
    n.kind === 'folder' && n.path.toLowerCase() === PROMPTS_FOLDER.toLowerCase() ? 0 : 1;
  const sort = (nodes: TreeNode[]) => {
    nodes.sort((a, b) =>
      first(a) !== first(b)
        ? first(a) - first(b)
        : a.kind !== b.kind
          ? ORDER[a.kind] - ORDER[b.kind]
          : a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
    );
    for (const n of nodes) if (n.kind === 'folder') sort(n.children);
  };
  sort(root.children);
  return root.children;
}

export const dirname = (path: string) => {
  const cut = path.lastIndexOf('/');
  return cut < 0 ? '' : path.slice(0, cut);
};

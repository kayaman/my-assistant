// Dart port of web/src/tree.ts: nest the flat `GET /tree` lists.
import '../api/models.dart';
import 'paths.dart';
import 'prompts.dart';

sealed class TreeNode {
  const TreeNode(this.name, this.path);
  final String name;
  final String path;
}

class FolderNode extends TreeNode {
  FolderNode(super.name, super.path);
  final List<TreeNode> children = [];
}

class NoteNode extends TreeNode {
  NoteNode(this.note) : super(note.title, note.path);
  final NoteMeta note;
}

/// M11b: an attachment in its folder.
class FileNode extends TreeNode {
  FileNode(this.file) : super(file.name, file.path);
  final TreeFile file;
}

int _compareNames(String a, String b) {
  final c = a.toLowerCase().compareTo(b.toLowerCase());
  return c != 0 ? c : a.compareTo(b);
}

/// Folders sort before notes, notes before attachments ([files], M11b), each alphabetically
/// (case-insensitive). With [tag], only notes carrying it are kept, and only folders that
/// contain one; no attachments.
List<TreeNode> buildTree(List<String> folders, List<NoteMeta> notes, {String? tag, List<TreeFile> files = const []}) {
  final root = FolderNode('', '');
  // Keyed case-insensitively: 'Projects' and 'projects/x.md' share one node. The first
  // casing seen wins, and the folder list is read before note paths, so its casing is preferred.
  final byPath = <String, FolderNode>{'': root};

  FolderNode ensure(String path) {
    final hit = byPath[path.toLowerCase()];
    if (hit != null) return hit;
    final cut = path.lastIndexOf('/');
    final parent = ensure(cut < 0 ? '' : path.substring(0, cut));
    final name = path.substring(cut + 1);
    final f = FolderNode(name, parent.path.isEmpty ? name : '${parent.path}/$name');
    parent.children.add(f);
    byPath[path.toLowerCase()] = f;
    return f;
  }

  final shown = tag == null ? notes : notes.where((n) => n.tags.contains(tag));
  if (tag == null) {
    for (final f in folders) {
      ensure(f);
    }
  }
  for (final n in shown) {
    final cut = n.path.lastIndexOf('/');
    ensure(cut < 0 ? '' : n.path.substring(0, cut)).children.add(NoteNode(n));
  }
  if (tag == null) {
    for (final f in files) {
      ensure(f.folder).children.add(FileNode(f));
    }
  }

  int rank(TreeNode n) => switch (n) {
        FolderNode() => 0,
        NoteNode() => 1,
        FileNode() => 2,
      };

  // The vault's saved prompts come first: the Prompts folder heads the root.
  int first(TreeNode n) => n is FolderNode && n.path.toLowerCase() == promptsFolder.toLowerCase() ? 0 : 1;

  void sort(List<TreeNode> nodes) {
    nodes.sort((a, b) {
      final p = first(a) - first(b);
      if (p != 0) return p;
      final r = rank(a) - rank(b);
      return r != 0 ? r : _compareNames(a.name, b.name);
    });
    for (final n in nodes) {
      if (n is FolderNode) sort(n.children);
    }
  }

  sort(root.children);
  return root.children;
}

/// Every folder of [tree]: its folders plus those its notes and files are in (with their
/// parents), one per path key (the first casing seen), the root ('') first, then sorted.
List<String> allFolders(Tree tree) {
  final seen = <String, String>{'': ''};
  void add(String f) {
    if (f.isEmpty) return;
    for (final a in [...ancestorFolders(f), f]) {
      seen.putIfAbsent(pathKey(a), () => a);
    }
  }

  for (final f in tree.folders) {
    add(f);
  }
  for (final n in tree.notes) {
    add(parentFolder(n.path));
  }
  for (final f in tree.files) {
    add(f.folder);
  }
  return sortFolders(seen.values);
}

/// Root first, then case-insensitively by path.
List<String> sortFolders(Iterable<String> folders) =>
    folders.toList()..sort((a, b) => pathKey(a).compareTo(pathKey(b)));

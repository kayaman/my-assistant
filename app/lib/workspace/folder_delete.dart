// Deleting a folder that isn't empty. Mirrors web/src/workspace/folderDelete.ts and
// folderContents in packages/core/src/paths.ts: keep them in step.
//
// The server removes only empty folders, so the notes and attachments go to the trash first
// (each restorable there), then the folders, deepest first. A note that changed meanwhile,
// or has edits not yet sent, is kept, and so are the folders that still hold it.

import '../api/api.dart';
import '../api/models.dart';
import '../core/paths.dart';

class FolderContents {
  const FolderContents(this.notes, this.files, this.folders);
  final List<NoteMeta> notes;
  final List<TreeFile> files;

  /// The folder and its subfolders, deepest first.
  final List<String> folders;
}

List<String> _ancestors(String p) {
  final parts = p.split('/')..removeLast();
  return [for (var i = 0; i < parts.length; i++) parts.sublist(0, i + 1).join('/')];
}

FolderContents folderContents(Tree tree, String folder) {
  final notes = [for (final n in tree.notes) if (isUnderFolder(n.path, folder)) n];
  final files = [for (final f in tree.files) if (isUnderFolder(f.folder, folder)) f];
  final seen = <String, String>{};
  void add(String p) {
    if (p.isNotEmpty && isUnderFolder(p, folder)) seen.putIfAbsent(p.toLowerCase(), () => p);
  }

  add(folder);
  tree.folders.forEach(add);
  for (final n in notes) {
    _ancestors(n.path).forEach(add);
  }
  for (final f in files) {
    [..._ancestors(f.folder), f.folder].forEach(add);
  }
  int depth(String p) => p.split('/').length;
  final folders = seen.values.toList()
    ..sort((a, b) {
      final d = depth(b) - depth(a);
      return d != 0 ? d : a.compareTo(b);
    });
  return FolderContents(notes, files, folders);
}

String _count(int n, String one, String many) => '$n ${n == 1 ? one : many}';

String folderDeleteSummary(FolderContents c) {
  final top = c.folders.isEmpty ? '' : c.folders.last;
  final subfolders = c.folders.length - 1;
  if (c.notes.isEmpty && c.files.isEmpty && subfolders <= 0) return 'The empty folder “$top” will be removed.';
  final parts = [
    if (c.notes.isNotEmpty) _count(c.notes.length, 'note', 'notes'),
    if (c.files.isNotEmpty) _count(c.files.length, 'attachment', 'attachments'),
    if (subfolders > 0) _count(subfolders, 'subfolder', 'subfolders'),
  ];
  final list = parts.length > 1
      ? '${parts.sublist(0, parts.length - 1).join(', ')} and ${parts.last}'
      : parts.first;
  return '“$top” and everything in it go to the trash: $list.';
}

class FolderTrashResult {
  const FolderTrashResult(this.notes, this.files, this.kept, this.folderGone);
  final List<NoteMeta> notes;
  final List<TreeFile> files;
  final List<NoteMeta> kept;
  final bool folderGone;
}

/// [trashNote] returns false for a note kept (changed meanwhile, or edits not yet sent).
Future<FolderTrashResult> trashFolder(
  FolderContents c, {
  required Future<bool> Function(NoteMeta note) trashNote,
  required Future<void> Function(TreeFile file) trashFile,
  required Future<void> Function(String path) deleteFolder,
}) async {
  final notes = <NoteMeta>[];
  final kept = <NoteMeta>[];
  for (final n in c.notes) {
    (await trashNote(n) ? notes : kept).add(n);
  }
  final files = <TreeFile>[];
  for (final f in c.files) {
    await trashFile(f);
    files.add(f);
  }
  var gone = true;
  for (final p in c.folders) {
    try {
      await deleteFolder(p);
    } on ApiException catch (e) {
      // Still holds a kept note (or something added meanwhile): leave it.
      if (e.status != 409) rethrow;
      gone = false;
    }
  }
  return FolderTrashResult(notes, files, kept, gone);
}

/// Undo. A restored note comes back with its folders, but a restored file whose folder is
/// gone lands in the root: so notes, then the folders (outermost first), then the files.
Future<void> restoreFolderContents({
  required List<NoteMeta> notes,
  required List<TreeFile> files,
  required List<String> folders,
  required Future<void> Function(NoteMeta note) restoreNote,
  required Future<void> Function(String path) createFolder,
  required Future<void> Function(TreeFile file) restoreFile,
}) async {
  await Future.wait(notes.map(restoreNote));
  for (final p in folders.reversed) {
    try {
      await createFolder(p);
    } on ApiException catch (e) {
      if (e.status != 409) rethrow;
    }
  }
  await Future.wait(files.map(restoreFile));
}

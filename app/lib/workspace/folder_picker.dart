// M12: the "Move to folder…" picker shared by notes, folders (tree menus) and attachments
// (Files screen). Port of web MoveToFolderDialog.
import 'package:flutter/material.dart';

import '../api/models.dart';
import '../core/paths.dart';

/// How a folder is named in lists: its path, or "Vault root".
String folderLabel(String folder) => folder.isEmpty ? 'Vault root' : folder;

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

/// Lets the user pick a folder among [folders] (the root is always offered); null when
/// dismissed. [excludeSubtreeOf]: a folder being moved, hidden with everything under it.
/// [current]: where the item is now, left out since nothing would move.
Future<String?> showFolderPicker(
  BuildContext context,
  List<String> folders, {
  required String title,
  String? excludeSubtreeOf,
  String? current,
}) {
  final byKey = <String, String>{'': ''};
  for (final f in folders) {
    byKey.putIfAbsent(pathKey(f), () => f);
  }
  final targets = [
    for (final d in sortFolders(byKey.values))
      if ((excludeSubtreeOf == null || !isUnderFolder(d, excludeSubtreeOf)) &&
          (current == null || pathKey(d) != pathKey(current)))
        d,
  ];
  return showDialog<String>(
    context: context,
    builder: (context) => SimpleDialog(
      title: Text(title),
      children: [
        for (final d in targets)
          SimpleDialogOption(
            key: ValueKey('pick-folder:$d'),
            onPressed: () => Navigator.of(context).pop(d),
            child: Row(children: [
              Icon(d.isEmpty ? Icons.home_outlined : Icons.folder_outlined, size: 20),
              const SizedBox(width: 12),
              Flexible(child: Text(folderLabel(d), overflow: TextOverflow.ellipsis)),
            ]),
          ),
      ],
    ),
  );
}

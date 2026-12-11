// M12: the "Move to folder…" picker shared by notes and folders (tree
// menus). Port of web MoveToFolderDialog.
import 'package:flutter/material.dart';

import '../core/paths.dart';
import '../core/tree.dart';

export '../core/tree.dart' show allFolders, sortFolders;

/// How a folder is named in lists: its path, or "Vault root".
String folderLabel(String folder) => folder.isEmpty ? 'Library root' : folder;

/// Lets the user pick a folder among [folders] (the root is always offered); null when
/// dismissed. [excludeSubtreeOf]: a folder being moved, hidden with everything under it.
/// [current]: where the item is now, left out since nothing would move.
Future<String?> showFolderPicker(
  BuildContext context,
  List<String> folders, {
  required String title,
  String? excludeSubtreeOf,
  String? current,
  bool root = true,
}) {
  // An attachment never goes to the vault root ([root] false): files live in folders.
  final byKey = <String, String>{'': ''};
  for (final f in folders) {
    byKey.putIfAbsent(pathKey(f), () => f);
  }
  if (!root) byKey.remove('');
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

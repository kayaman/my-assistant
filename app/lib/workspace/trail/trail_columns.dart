// M13: the pieces of a trail column. Every column is a rounded pane with a header row
// (number, folder path, actions), the title, the body and "Linked from N notes" at the
// bottom. The active column holds the editor (NotePane); the others render the note
// read-only (ReadColumn) and become active on a tap.
import 'package:flutter/gestures.dart' show kTouchSlop;
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../api/api.dart' show NotFoundException;
import '../../api/models.dart';
import '../../core/paths.dart';
import '../../features/links/backlinks_panel.dart' show backlinksProvider;
import '../../theme/app_theme.dart';
import '../note_preview.dart';
import '../skeleton.dart';

/// The rounded pane around a column. The active one has a 1.5 px accent border.
class ColumnFrame extends StatelessWidget {
  const ColumnFrame({super.key, required this.active, required this.child, this.onActivate, this.flat = false});
  final bool active;
  final Widget child;

  /// A tap (a press that doesn't move) anywhere in the column. It is also called for taps
  /// that something inside handles (a link, a button, selectable text): the workspace
  /// skips the activation when that tap already changed the trail.
  final VoidCallback? onActivate;

  /// Phones: the column fills the screen, no frame.
  final bool flat;

  @override
  Widget build(BuildContext context) {
    final t = NotesTokens.of(context);
    final on = onActivate;
    return Material(
      color: t.pane,
      shape: flat
          ? const RoundedRectangleBorder()
          : RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(NotesTokens.radiusColumn),
              side: BorderSide(color: active ? t.accent : t.rule, width: active ? 1.5 : 1),
            ),
      clipBehavior: Clip.antiAlias,
      child: on == null ? child : _TapAnywhere(onTap: on, child: child),
    );
  }
}

/// Sees every tap in [child], whoever else handles it (a Listener takes no part in the
/// gesture arena, so selectable text can't swallow it).
class _TapAnywhere extends StatefulWidget {
  const _TapAnywhere({required this.onTap, required this.child});
  final VoidCallback onTap;
  final Widget child;

  @override
  State<_TapAnywhere> createState() => _TapAnywhereState();
}

class _TapAnywhereState extends State<_TapAnywhere> {
  Offset? _down;

  @override
  Widget build(BuildContext context) => Listener(
    onPointerDown: (e) => _down = e.position,
    onPointerMove: (e) {
      final d = _down;
      if (d != null && (e.position - d).distance > kTouchSlop) _down = null;
    },
    onPointerUp: (_) {
      if (_down != null) widget.onTap();
      _down = null;
    },
    onPointerCancel: (_) => _down = null,
    child: widget.child,
  );
}

/// The column number, in Bricolage; accent-coloured on the active column.
class ColumnNumber extends StatelessWidget {
  const ColumnNumber({super.key, required this.number, required this.active});
  final int number;
  final bool active;

  @override
  Widget build(BuildContext context) {
    final t = NotesTokens.of(context);
    return Semantics(
      label: active ? 'Column $number, active' : 'Column $number',
      excludeSemantics: true,
      child: Container(
        key: ValueKey('column-number:$number'),
        constraints: const BoxConstraints(minWidth: 26),
        height: 26,
        alignment: Alignment.center,
        padding: const EdgeInsets.symmetric(horizontal: 6),
        decoration: BoxDecoration(
          color: active ? t.accentSoft : t.pane2,
          borderRadius: BorderRadius.circular(NotesTokens.radiusControl),
        ),
        child: Text(
          '$number',
          style: display(null, size: 14, weight: 700).copyWith(color: active ? t.accent : t.muted),
        ),
      ),
    );
  }
}

/// The header row: number, where the note lives (muted), then [trailing] actions.
class ColumnHeader extends StatelessWidget {
  const ColumnHeader({
    super.key,
    required this.number,
    required this.active,
    required this.path,
    this.trailing = const [],
  });

  /// 1-based; null hides the number.
  final int? number;
  final bool active;

  /// The note's path; shown only when it is in a folder (at the root it would repeat the title).
  final String path;
  final List<Widget> trailing;

  @override
  Widget build(BuildContext context) {
    final t = NotesTokens.of(context);
    final n = number;
    return SizedBox(
      height: 52,
      child: Padding(
        padding: const EdgeInsets.only(left: NotesTokens.space4, right: NotesTokens.space1),
        child: Row(
          children: [
            if (n != null) ...[ColumnNumber(number: n, active: active), const SizedBox(width: NotesTokens.space3)],
            Expanded(
              child: path.contains('/')
                  ? Text(
                      path,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: sans(null, size: NotesTokens.type13).copyWith(color: t.muted),
                    )
                  : const SizedBox.shrink(),
            ),
            ...trailing,
          ],
        ),
      ),
    );
  }
}

/// A note's title under the header (Bricolage, 40 on wide screens, 32 on phones).
class ColumnTitle extends StatelessWidget {
  const ColumnTitle({super.key, required this.title, required this.compact});
  final String title;
  final bool compact;

  @override
  Widget build(BuildContext context) => Padding(
    padding: EdgeInsets.fromLTRB(compact ? 20 : 28, 4, 20, compact ? 4 : 8),
    child: Semantics(
      header: true,
      child: Text(
        title,
        maxLines: 3,
        overflow: TextOverflow.ellipsis,
        style: noteTitleStyle(context, phone: compact),
      ),
    ),
  );
}

/// A column that isn't active: the note rendered read-only. Links are followed from this
/// column; a tap elsewhere activates it.
class ReadColumn extends StatefulWidget {
  const ReadColumn({
    super.key,
    required this.vault,
    required this.number,
    required this.noteId,
    required this.load,
    required this.isResolved,
    required this.onWikilink,
    required this.onActivate,
    this.path,
    this.compact = false,
    this.headerActions = const [],
    this.footer,
  });

  final VaultSummary vault;
  final int number;
  final String noteId;

  /// The note's path from the tree, when known (before the body loads).
  final String? path;
  final Future<Note> Function(String id) load;
  final bool Function(String raw) isResolved;
  final void Function(String raw) onWikilink;
  final VoidCallback onActivate;
  final bool compact;
  final List<Widget> headerActions;
  final Widget? footer;

  @override
  State<ReadColumn> createState() => _ReadColumnState();
}

class _ReadColumnState extends State<ReadColumn> {
  Note? _note;
  Object? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() => _error = null);
    try {
      final n = await widget.load(widget.noteId);
      if (mounted) setState(() => _note = n);
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  @override
  Widget build(BuildContext context) {
    final note = _note;
    final path = note?.path ?? widget.path ?? '';
    final err = _error;
    return Column(
      key: ValueKey('read-column:${widget.noteId}'),
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        ColumnHeader(number: widget.number, active: false, path: path, trailing: widget.headerActions),
        if (path.isNotEmpty) ColumnTitle(title: titleFromPath(path), compact: widget.compact),
        Expanded(
          child: note != null
              ? Padding(
                  padding: EdgeInsets.symmetric(horizontal: widget.compact ? 4 : 12),
                  child: NotePreview(
                    vault: widget.vault,
                    noteFolder: parentFolder(note.path),
                    body: note.body,
                    isResolved: widget.isResolved,
                    onWikilink: widget.onWikilink,
                  ),
                )
              : err == null
              ? const NoteSkeleton()
              : EmptyState(
                  icon: Icons.error_outline,
                  title: err is NotFoundException ? 'This note no longer exists' : 'Couldn’t open this note',
                  action: err is NotFoundException
                      ? null
                      : FilledButton.tonal(onPressed: _load, child: const Text('Try again')),
                ),
        ),
        ?widget.footer,
      ],
    );
  }
}

/// "Linked from N notes" at the bottom of a column; opens to list them.
class LinkedFrom extends ConsumerStatefulWidget {
  const LinkedFrom({super.key, required this.vault, required this.noteId, required this.onOpen});
  final VaultSummary vault;
  final String noteId;
  final void Function(String noteId) onOpen;

  @override
  ConsumerState<LinkedFrom> createState() => _LinkedFromState();
}

class _LinkedFromState extends ConsumerState<LinkedFrom> {
  bool _open = false;

  @override
  Widget build(BuildContext context) {
    final t = NotesTokens.of(context);
    final key = (vaultId: widget.vault.id, noteId: widget.noteId);
    final links = ref.watch(backlinksProvider(key));
    final notes = links.value ?? const <NoteMeta>[];
    final label = switch (links) {
      AsyncError() => 'Couldn’t load the notes linking here',
      AsyncData() when notes.isEmpty => 'No notes link here yet',
      AsyncData() => notes.length == 1 ? 'Linked from 1 note' : 'Linked from ${notes.length} notes',
      _ => 'Looking for notes that link here…',
    };
    final style = sans(null, size: NotesTokens.type13, weight: 500).copyWith(color: t.muted);
    final canOpen = notes.isNotEmpty;
    return Container(
      key: ValueKey('linked-from:${widget.noteId}'),
      decoration: BoxDecoration(
        border: Border(top: BorderSide(color: t.rule)),
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          InkWell(
            key: const Key('linked-from-toggle'),
            onTap: links is AsyncError
                ? () => ref.invalidate(backlinksProvider(key))
                : canOpen
                ? () => setState(() => _open = !_open)
                : null,
            // At least 48 high: it is a tap target.
            child: ConstrainedBox(
              constraints: const BoxConstraints(minHeight: 48),
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: NotesTokens.space5, vertical: NotesTokens.space3),
                child: Row(
                  children: [
                    Icon(Icons.subdirectory_arrow_left, size: 16, color: t.muted),
                    const SizedBox(width: NotesTokens.space2),
                    Expanded(child: Text(label, style: style)),
                    if (links is AsyncError) Text('Try again', style: style.copyWith(color: t.accent)),
                    if (canOpen) Icon(_open ? Icons.expand_more : Icons.expand_less, size: 18, color: t.muted),
                  ],
                ),
              ),
            ),
          ),
          if (_open && canOpen)
            ConstrainedBox(
              constraints: const BoxConstraints(maxHeight: 180),
              child: SingleChildScrollView(
                padding: const EdgeInsets.fromLTRB(NotesTokens.space4, 0, NotesTokens.space4, NotesTokens.space3),
                child: Wrap(
                  spacing: NotesTokens.space2,
                  runSpacing: NotesTokens.space2,
                  children: [
                    for (final n in notes)
                      Tooltip(
                        message: n.path,
                        child: ActionChip(
                          key: ValueKey('backlink-${n.id}'),
                          avatar: Icon(Icons.description_outlined, size: 16, color: t.muted),
                          label: Text(n.title, overflow: TextOverflow.ellipsis),
                          onPressed: () => widget.onOpen(n.id),
                        ),
                      ),
                  ],
                ),
              ),
            ),
        ],
      ),
    );
  }
}

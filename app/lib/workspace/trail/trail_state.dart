// M13: the trail of each vault and the notes shown in read mode, kept in memory for the
// session (the web app keeps them in sessionStorage). Reset on sign-in.
import 'package:flutter/foundation.dart';
import 'package:flutter/rendering.dart' show RendererBinding;
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/trail.dart';

/// The open columns of one vault.
class TrailNotifier extends Notifier<Trail> {
  TrailNotifier(this.vaultId);
  final String vaultId;

  @override
  Trail build() => Trail.empty;

  void set(Trail t) {
    if (t != state) state = t;
  }
}

final trailProvider = NotifierProvider.family<TrailNotifier, Trail, String>(TrailNotifier.new);

/// Note ids the user switched to read mode, remembered for the session.
class ReadModes extends Notifier<Set<String>> {
  @override
  Set<String> build() => const {};

  void set(String noteId, bool read) {
    if (state.contains(noteId) == read) return;
    state = read ? {...state, noteId} : state.where((id) => id != noteId).toSet();
  }
}

final readModeProvider = NotifierProvider<ReadModes, Set<String>>(ReadModes.new);

/// Whether tree rows show their menu button: on desktop systems or with a mouse. Touch
/// devices open the same menu with a long press.
final rowMenuButtonsProvider = Provider<bool>((ref) {
  const desktop = {TargetPlatform.linux, TargetPlatform.macOS, TargetPlatform.windows};
  return desktop.contains(defaultTargetPlatform) || RendererBinding.instance.mouseTracker.mouseIsConnected;
});

/// What the workspace offers the command palette and shortcuts (M13). Get it with
/// `WorkspaceScreen.commandsOf(context)`, or from `WorkspaceScreen.onOpenCommands`.
abstract interface class TrailCommands {
  /// The vault the workspace shows.
  String get vaultId;

  /// The active column's note id, or null when no column is open.
  String? get activeNoteId;

  /// Focus mode on or off: only the active column, centred (Ctrl/Cmd-.; Esc leaves).
  void toggleFocus();

  /// Read mode on or off for the active column (Ctrl/Cmd-E).
  void toggleRead();

  /// Open [noteId] as a fresh trail (from outside a column: palette, search, tasks).
  Future<void> openNote(String noteId);

  /// Open [noteId] beside the trail as its last column, keeping every column.
  Future<void> openBeside(String noteId);

  /// Close column [index] (default: the active one; Ctrl/Cmd-W).
  Future<void> closeColumn([int? index]);

  /// Move the cursor to [heading] in the active note; without one, pick from a list.
  Future<void> goToHeading([String? heading]);
}

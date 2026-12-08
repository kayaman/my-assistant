// Dart port of web/src/conflict.ts: what to do when a save comes back 409 because someone
// else saved this note first.
import '../api/models.dart';

/// - [AskChoice]: open the conflict dialog (Keep mine / Take theirs / Compare).
/// - [KeepMineChoice]: re-save the local text over theirs, using the server's version.
/// - [TakeTheirsChoice]: drop local edits and load the server's note.
/// - [MergeChoice]: save [MergeChoice.body] (some combination of both) using the server's
///   version.
///
/// Bodies that are already identical never reach [resolveConflict]; the editor adopts the
/// server's version silently in that case.
sealed class ConflictChoice {
  const ConflictChoice();
}

class AskChoice extends ConflictChoice {
  const AskChoice();
}

class KeepMineChoice extends ConflictChoice {
  const KeepMineChoice();
}

class TakeTheirsChoice extends ConflictChoice {
  const TakeTheirsChoice();
}

class MergeChoice extends ConflictChoice {
  const MergeChoice(this.body);
  final String body;
}

ConflictChoice resolveConflict(String local, Note server) {
  // TODO(user): decide the merge policy in web/src/conflict.ts (resolveConflict), then
  // mirror it here. The ideas and trade-offs are listed there. Until then: always ask.
  return const AskChoice();
}

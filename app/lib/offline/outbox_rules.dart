// Pure rules over the outbox: replay order and how offline actions fold into it.
import '../core/paths.dart';
import 'outbox.dart';

/// Replay phase of an entry (0 = never replayed): folders created 1, text of existing
/// notes 2, deletes 3, renames 4, notes created 5, folders removed 6.
int phaseOf(OutboxEntry e) => switch (e) {
      FolderEntry(op: FolderOp.mkdir) => 1,
      FolderEntry(op: FolderOp.rmdir) => 6,
      CreateEntry(:final deleted) => deleted ? 0 : 5,
      SaveEntry(deleted: true) => 3,
      // A conflicted save waits for the user: its text is not sent, its move still is.
      SaveEntry(:final conflict, :final path) when conflict != null => path != null ? 4 : 0,
      SaveEntry(:final body) when body != null => 2,
      SaveEntry(:final path) when path != null => 4,
      SaveEntry() => 0,
    };

/// The entry to send next: lowest phase, then queue order. Skips failed entries, phase 0
/// and note ids in [skip].
OutboxEntry? nextToReplay(List<OutboxEntry> outbox, Set<String> skip) {
  OutboxEntry? best;
  var bestPhase = 99;
  for (final e in outbox) {
    final p = phaseOf(e);
    if (p == 0 || e.failure != null) continue;
    if (e.noteId.isNotEmpty && skip.contains(e.noteId)) continue;
    if (p < bestPhase) {
      best = e;
      bestPhase = p;
    }
  }
  return best;
}

bool _isEmpty(SaveEntry s) => s.body == null && s.path == null && !s.deleted && s.conflict == null;

int _indexOf(List<OutboxEntry> o, String noteId) =>
    o.indexWhere((e) => (e is SaveEntry && e.noteId == noteId) || (e is CreateEntry && e.tempId == noteId));

/// A move: sets the desired path (moving back to the base path clears it).
List<OutboxEntry> withMove(List<OutboxEntry> o, String noteId,
    {required int baseVersion, required String basePath, required String path}) {
  final list = [...o];
  final i = _indexOf(list, noteId);
  // Text the server refused for good blocks the note: nothing folds into it (R8).
  if (i >= 0 && list[i].failure != null) return o;
  if (i >= 0 && list[i] is CreateEntry) {
    list[i] = (list[i] as CreateEntry).copyWith(path: path);
    return list;
  }
  final s = i >= 0 ? list[i] as SaveEntry : SaveEntry(noteId: noteId, baseVersion: baseVersion, basePath: basePath);
  // Deliberately case-sensitive: a case-only rename is a real change.
  final next = path == s.basePath ? s.copyWith(clearPath: true) : s.copyWith(path: path);
  if (i >= 0) {
    if (_isEmpty(next)) {
      list.removeAt(i);
    } else {
      list[i] = next;
    }
  } else if (!_isEmpty(next)) {
    list.add(next);
  }
  return list;
}

/// A delete: marks the note's record deleted (a bare save is made when there is none).
/// A delete. A note made offline is only marked, at [now] (epoch ms; default the clock),
/// so it can be taken back within the undo grace period.
List<OutboxEntry> withDelete(List<OutboxEntry> o, String noteId,
    {required int baseVersion, required String basePath, int? now}) {
  final list = [...o];
  final i = _indexOf(list, noteId);
  // Text the server refused for good blocks the note: nothing folds into it (R8).
  if (i >= 0 && list[i].failure != null) return o;
  if (i < 0) {
    list.add(SaveEntry(noteId: noteId, baseVersion: baseVersion, basePath: basePath, deleted: true));
  } else if (list[i] case final CreateEntry c) {
    list[i] = c.copyWith(deleted: true, deletedAt: now ?? DateTime.now().millisecondsSinceEpoch);
  } else if (list[i] case final SaveEntry s) {
    list[i] = s.copyWith(deleted: true);
  }
  return list;
}

/// Undo of [withDelete]: clears `deleted`; a record left with nothing to send is removed.
List<OutboxEntry> withoutDelete(List<OutboxEntry> o, String noteId) {
  final list = [...o];
  final i = _indexOf(list, noteId);
  if (i < 0) return list;
  if (list[i] case final CreateEntry c) {
    list[i] = c.copyWith(deleted: false, clearDeletedAt: true);
  } else if (list[i] case final SaveEntry s) {
    final next = s.copyWith(deleted: false);
    if (_isEmpty(next)) {
      list.removeAt(i);
    } else {
      list[i] = next;
    }
  }
  return list;
}

/// A folder made or removed: an opposite pending entry for the same path cancels both.
/// Entries the server refused for good are left alone (they wait for the user's Discard).
List<OutboxEntry> withFolder(List<OutboxEntry> o, FolderOp op, String path) {
  final key = pathKey(path);
  final list = [...o];
  bool pending(OutboxEntry e, bool Function(FolderOp) which) =>
      e is FolderEntry && e.failure == null && which(e.op) && pathKey(e.path) == key;
  final opposite = list.indexWhere((e) => pending(e, (x) => x != op));
  if (opposite >= 0) {
    list.removeAt(opposite);
    return list;
  }
  if (list.any((e) => pending(e, (x) => x == op))) return list;
  list.add(FolderEntry(op: op, path: path));
  return list;
}

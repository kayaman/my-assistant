// M12: folder moves and renames (one server job each, online only). With a sync engine the
// move goes through VaultSync.moveFolder; without one (no offline storage) through
// [runFolderMoveJob].
import '../api/api.dart';
import '../api/models.dart';

/// What to tell the user when a folder move is refused ([code] from the start request or
/// the failed job). [to] is where the folder was to go.
String folderMoveErrorText(String? code, String to) => switch (code) {
      'path_taken' => 'There is already a folder or note at “$to”.',
      'folder_not_found' => 'That folder no longer exists.',
      'invalid_path' => 'A folder can’t be moved into itself.',
      'job_running' => 'Another folder move is still running in this library. Try again in a minute.',
      'timeout' => 'The move stopped before it finished. Try again to finish it.',
      null || '' => 'The folder couldn’t be moved.',
      final c => 'The folder couldn’t be moved ($c).',
    };

/// A move that finished with [skipped] items left in [from] (their names were taken).
String skippedText(int skipped, String from) =>
    '$skipped ${skipped == 1 ? 'item' : 'items'} stayed in $from because the name was taken.';

/// Starts the move job and polls it every [interval] until it finishes.
Future<Job> runFolderMoveJob(NotesApi api, String vaultId, String from, String to, Duration interval) async {
  var job = await api.moveFolder(vaultId, from, to);
  while (!job.status.finished) {
    await Future<void>.delayed(interval);
    job = await api.job(vaultId, job.id);
  }
  return job;
}

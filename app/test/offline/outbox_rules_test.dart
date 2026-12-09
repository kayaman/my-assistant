import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/offline/outbox.dart';
import 'package:notes_app/offline/outbox_rules.dart';

SaveEntry save({String id = 'n1', String? body, String? path, bool deleted = false, Note? conflict, SyncFailure? failure}) =>
    SaveEntry(
      noteId: id,
      baseVersion: 2,
      basePath: 'A/x.md',
      body: body,
      path: path,
      deleted: deleted,
      conflict: conflict,
      failure: failure,
    );

final serverNote = Note(
  id: 'n1',
  path: 'A/x.md',
  title: 'x',
  tags: const [],
  version: 3,
  updatedAt: '',
  updatedBy: '',
  body: 's',
);

void main() {
  group('phaseOf', () {
    test('orders mkdir, text, delete, rename, create, rmdir', () {
      final all = <OutboxEntry>[
        const FolderEntry(op: FolderOp.rmdir, path: 'z'),
        const CreateEntry(tempId: 'local:1', path: 'c.md', body: ''),
        save(id: 'r', path: 'b.md'),
        save(id: 'd', deleted: true),
        save(id: 't', body: 'x'),
        const FolderEntry(op: FolderOp.mkdir, path: 'a'),
      ];
      final seen = <int>[];
      var rest = [...all];
      while (true) {
        final next = nextToReplay(rest, {});
        if (next == null) break;
        seen.add(phaseOf(next));
        rest = [...rest]..remove(next);
      }
      expect(seen, [1, 2, 3, 4, 5, 6]);
    });

    test('a save with body and path replays text first', () {
      expect(phaseOf(save(body: 'x', path: 'b.md')), 2);
    });

    test('a deleted save is phase 3 whatever it holds', () {
      expect(phaseOf(save(body: 'x', path: 'b.md', deleted: true)), 3);
    });

    test('a conflicted save has no pending body: its move still goes, otherwise it is skipped', () {
      expect(phaseOf(save(body: 'x', conflict: serverNote)), 0);
      expect(phaseOf(save(body: 'x', path: 'b.md', conflict: serverNote)), 4);
    });

    test('a bare save is skipped; a deleted create is skipped', () {
      expect(phaseOf(save()), 0);
      expect(phaseOf(const CreateEntry(tempId: 'local:1', path: 'c.md', body: '', deleted: true)), 0);
    });
  });

  group('nextToReplay', () {
    test('keeps queue order within a phase', () {
      final a = save(id: 'a', body: '1');
      final b = save(id: 'b', body: '2');
      expect(nextToReplay([a, b], {}), same(a));
    });

    test('skips failed entries, skipped ids and conflicts', () {
      final failed = save(id: 'f', body: '1', failure: const SyncFailure(400, 'bad'));
      final conflicted = save(id: 'c', body: '1', conflict: serverNote);
      final skipped = save(id: 's', body: '1');
      final ok = save(id: 'o', body: '1');
      expect(nextToReplay([failed, conflicted, skipped, ok], {'s'}), same(ok));
      expect(nextToReplay([failed, conflicted, skipped], {'s'}), isNull);
    });

    test('a deleted create is never next', () {
      expect(nextToReplay(const [CreateEntry(tempId: 'local:1', path: 'c.md', body: '', deleted: true)], {}), isNull);
    });
  });

  group('withMove', () {
    test('makes a bare save with basePath', () {
      final o = withMove([], 'n1', baseVersion: 2, basePath: 'A/x.md', path: 'B/x.md');
      final s = o.single as SaveEntry;
      expect((s.baseVersion, s.basePath, s.path, s.body), (2, 'A/x.md', 'B/x.md', null));
    });

    test('last path wins and keeps the body and first base', () {
      var o = <OutboxEntry>[save(body: 'x')];
      o = withMove(o, 'n1', baseVersion: 9, basePath: 'other.md', path: 'B.md');
      o = withMove(o, 'n1', baseVersion: 9, basePath: 'other.md', path: 'C.md');
      final s = o.single as SaveEntry;
      expect((s.baseVersion, s.basePath, s.path, s.body), (2, 'A/x.md', 'C.md', 'x'));
    });

    test('moving back to basePath clears the path and drops an empty record', () {
      var o = withMove([], 'n1', baseVersion: 2, basePath: 'A/x.md', path: 'B.md');
      o = withMove(o, 'n1', baseVersion: 2, basePath: 'A/x.md', path: 'A/x.md');
      expect(o, isEmpty);
    });

    test('moving back keeps a record that still has a body', () {
      var o = <OutboxEntry>[save(body: 'x', path: 'B.md')];
      o = withMove(o, 'n1', baseVersion: 2, basePath: 'A/x.md', path: 'A/x.md');
      final s = o.single as SaveEntry;
      expect((s.path, s.body), (null, 'x'));
    });

    test('on a create it changes the path', () {
      final o = withMove(const [CreateEntry(tempId: 'local:1', path: 'a.md', body: 'b')], 'local:1',
          baseVersion: 0, basePath: '', path: 'z.md');
      expect((o.single as CreateEntry).path, 'z.md');
    });
  });

  group('refused text blocks the note (R8)', () {
    const refused = SyncFailure(403, 'forbidden');
    test('a move never folds into a failed save or create', () {
      final o = <OutboxEntry>[
        save(body: 'x', failure: refused),
        const CreateEntry(tempId: 'local:1', path: 'a.md', body: 'b', failure: refused),
      ];
      expect(withMove(o, 'n1', baseVersion: 2, basePath: 'A/x.md', path: 'B.md'), o);
      expect(withMove(o, 'local:1', baseVersion: 0, basePath: '', path: 'z.md'), o);
    });

    test('a delete never folds into a failed save or create', () {
      final o = <OutboxEntry>[
        save(body: 'x', failure: refused),
        const CreateEntry(tempId: 'local:1', path: 'a.md', body: 'b', failure: refused),
      ];
      expect(withDelete(o, 'n1', baseVersion: 2, basePath: 'A/x.md'), o);
      expect(withDelete(o, 'local:1', baseVersion: 0, basePath: ''), o);
    });
  });

  group('withDelete / withoutDelete', () {
    test('delete of an untouched note makes a bare deleted save; undo removes it', () {
      var o = withDelete([], 'n1', baseVersion: 2, basePath: 'A/x.md');
      expect((o.single as SaveEntry).deleted, isTrue);
      o = withoutDelete(o, 'n1');
      expect(o, isEmpty);
    });

    test('undo restores body and path', () {
      var o = withDelete([save(body: 'x', path: 'B.md')], 'n1', baseVersion: 2, basePath: 'A/x.md');
      expect(phaseOf(o.single), 3);
      o = withoutDelete(o, 'n1');
      final s = o.single as SaveEntry;
      expect((s.deleted, s.body, s.path), (false, 'x', 'B.md'));
    });

    test('a created note is marked deleted, and undo restores it', () {
      var o = withDelete(const [CreateEntry(tempId: 'local:1', path: 'a.md', body: 'b')], 'local:1',
          baseVersion: 0, basePath: '', now: 1234);
      expect((o.single as CreateEntry).deleted, isTrue);
      expect((o.single as CreateEntry).deletedAt, 1234);
      expect(nextToReplay(o, {}), isNull);
      final json = (o.single as CreateEntry).toJson();
      expect(json['deletedAt'], 1234);
      expect((OutboxEntry.fromJson(json)! as CreateEntry).deletedAt, 1234);
      o = withoutDelete(o, 'local:1');
      expect((o.single as CreateEntry).deleted, isFalse);
      expect((o.single as CreateEntry).deletedAt, isNull);
    });
  });

  group('withFolder', () {
    test('appends, and ignores a repeat', () {
      var o = withFolder([], FolderOp.mkdir, 'A');
      o = withFolder(o, FolderOp.mkdir, 'a');
      expect(o, hasLength(1));
    });

    test('the opposite op on the same path (any case) cancels both', () {
      var o = withFolder([], FolderOp.mkdir, 'Docs/New');
      o = withFolder(o, FolderOp.rmdir, 'docs/new');
      expect(o, isEmpty);
      o = withFolder([], FolderOp.rmdir, 'Docs/New');
      o = withFolder(o, FolderOp.mkdir, 'DOCS/NEW');
      expect(o, isEmpty);
    });

    test('a different path does not cancel', () {
      var o = withFolder([], FolderOp.mkdir, 'A');
      o = withFolder(o, FolderOp.rmdir, 'B');
      expect(o, hasLength(2));
    });

    test('a failed entry is neither cancelled nor counted as a repeat', () {
      const refused = FolderEntry(op: FolderOp.mkdir, path: 'A', failure: SyncFailure(403, 'forbidden'));
      var o = withFolder([refused], FolderOp.rmdir, 'a');
      expect(o, [refused, isA<FolderEntry>().having((f) => f.op, 'op', FolderOp.rmdir)]);
      o = withFolder([refused], FolderOp.mkdir, 'A');
      expect(o, [refused, isA<FolderEntry>().having((f) => f.failure, 'failure', isNull)]);
    });
  });

  test('every entry kind round-trips through JSON', () {
    final entries = <OutboxEntry>[
      save(body: 'x', path: 'B.md', deleted: true, conflict: serverNote, failure: const SyncFailure(413, 'too_large')),
      save(id: 'bare'),
      const CreateEntry(tempId: 'local:1', path: 'c.md', body: 'b', deleted: true, failure: SyncFailure(400, 'bad')),
      const FolderEntry(op: FolderOp.mkdir, path: 'A/B'),
      const FolderEntry(op: FolderOp.rmdir, path: 'A'),
    ];
    for (final e in entries) {
      final back = OutboxEntry.fromJson(jsonDecode(jsonEncode(e.toJson())))!;
      expect(jsonEncode(back.toJson()), jsonEncode(e.toJson()));
      expect(back.runtimeType, e.runtimeType);
    }
    final s = OutboxEntry.fromJson(jsonDecode(jsonEncode(entries.first.toJson()))) as SaveEntry;
    expect((s.body, s.path, s.deleted, s.basePath, s.conflict?.id, s.failure?.code),
        ('x', 'B.md', true, 'A/x.md', 'n1', 'too_large'));
    expect(const FolderEntry(op: FolderOp.mkdir, path: 'A').noteId, '');
  });

  test('a legacy save entry has an empty basePath; unknown kinds are dropped', () {
    final s = OutboxEntry.fromJson({'kind': 'save', 'noteId': 'n1', 'baseVersion': 2, 'body': 'x'}) as SaveEntry;
    expect(s.basePath, '');
    expect(OutboxEntry.fromJson({'kind': 'wat'}), isNull);
  });

  test('copyWith can clear body, path and conflict', () {
    final s = save(body: 'x', path: 'B.md', conflict: serverNote)
        .copyWith(clearBody: true, clearPath: true, clearConflict: true);
    expect((s.body, s.path, s.conflict), (null, null, null));
  });
}

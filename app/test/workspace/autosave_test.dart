// Port of web/test/autosave.test.ts, driven by fakeAsync.
import 'dart:async';

// fake_async ships with flutter_test (transitive); pubspec is not ours to edit.
// ignore: depend_on_referenced_packages
import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:notes_app/api/api.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/workspace/autosave.dart';

class Pending {
  Pending(this.body, this.version);
  final String body;
  final int version;
  final completer = Completer<WriteResult>();
  void saved(int v) => completer.complete(Saved(meta(v)));
  void conflict(Note n) => completer.complete(Conflict(n));
  void fail(Object e) => completer.completeError(e);
}

NoteMeta meta(int v) =>
    NoteMeta(id: 'n1', path: 'a.md', title: 'a', tags: const [], version: v, updatedAt: '', updatedBy: '');

Note server(String body, int version) => Note(
      id: 'n1',
      path: 'a.md',
      title: 'a',
      tags: const [],
      version: version,
      updatedAt: '',
      updatedBy: 'other',
      body: body,
    );

class Harness {
  Harness({String body = 'a', int version = 1}) {
    saver = Autosaver(
      body: body,
      version: version,
      save: (b, v) {
        final p = Pending(b, v);
        calls.add(p);
        return p.completer.future;
      },
      delay: const Duration(seconds: 1),
      onChange: (s) => states.add(s.status),
      draft: DraftSink(
        stash: (b, v) => drafts.add(['stash', b, v]),
        clear: () => drafts.add(['clear']),
      ),
    );
  }
  late final Autosaver saver;
  final calls = <Pending>[];
  final states = <AutosaveStatus>[];
  final drafts = <List<Object>>[];

  ({String body, int baseVersion})? stashed() {
    if (drafts.isEmpty || drafts.last.first != 'stash') return null;
    return (body: drafts.last[1] as String, baseVersion: drafts.last[2] as int);
  }
}

void main() {
  group('Autosaver', () {
    test('waits 1 s after the last edit, then saves once with the current version', () {
      fakeAsync((async) {
        final h = Harness();
        h.saver.edit('ab');
        async.elapse(const Duration(milliseconds: 600));
        h.saver.edit('abc');
        async.elapse(const Duration(milliseconds: 600));
        expect(h.calls, isEmpty);
        expect(h.saver.state.status, AutosaveStatus.dirty);
        async.elapse(const Duration(milliseconds: 400));
        expect(h.calls, hasLength(1));
        expect((h.calls[0].body, h.calls[0].version), ('abc', 1));
        expect(h.saver.state.status, AutosaveStatus.saving);
        h.calls[0].saved(2);
        async.flushMicrotasks();
        expect(h.saver.state.status, AutosaveStatus.saved);
        expect(h.saver.state.version, 2);
      });
    });

    test('tracks the version from each response for the next save', () {
      fakeAsync((async) {
        final h = Harness();
        h.saver.edit('b');
        async.elapse(const Duration(seconds: 1));
        h.calls[0].saved(5);
        async.flushMicrotasks();
        h.saver.edit('c');
        async.elapse(const Duration(seconds: 1));
        expect((h.calls[1].body, h.calls[1].version), ('c', 5));
      });
    });

    test('does not save when the text returns to what was last saved', () {
      fakeAsync((async) {
        final h = Harness();
        h.saver.edit('ab');
        h.saver.edit('a');
        async.elapse(const Duration(seconds: 2));
        expect(h.calls, isEmpty);
        expect(h.saver.state.status, AutosaveStatus.saved);
      });
    });

    test('never runs two saves at once; edits during a save coalesce into one follow-up', () {
      fakeAsync((async) {
        final h = Harness();
        h.saver.edit('b');
        async.elapse(const Duration(seconds: 1));
        h.saver.edit('bc');
        async.elapse(const Duration(seconds: 1));
        h.saver.edit('bcd');
        async.elapse(const Duration(seconds: 1));
        expect(h.calls, hasLength(1));
        h.calls[0].saved(2);
        async.flushMicrotasks();
        expect(h.calls, hasLength(2));
        expect((h.calls[1].body, h.calls[1].version), ('bcd', 2));
        h.calls[1].saved(3);
        async.flushMicrotasks();
        async.elapse(const Duration(seconds: 5));
        expect(h.calls, hasLength(2));
        expect(h.saver.state.status, AutosaveStatus.saved);
      });
    });

    test('flush saves immediately and completes when idle', () {
      fakeAsync((async) {
        final h = Harness();
        h.saver.edit('now');
        var done = false;
        h.saver.flush().then((_) => done = true);
        async.flushMicrotasks();
        expect((h.calls[0].body, h.calls[0].version), ('now', 1));
        expect(done, isFalse);
        h.calls[0].saved(2);
        async.flushMicrotasks();
        expect(done, isTrue);
        expect(h.saver.state.status, AutosaveStatus.saved);
        expect(h.saver.state.version, 2);
      });
    });

    test('flush waits for an in-flight save, then saves what was typed meanwhile', () {
      fakeAsync((async) {
        final h = Harness();
        h.saver.edit('b');
        async.elapse(const Duration(seconds: 1));
        h.saver.edit('bc');
        var done = false;
        h.saver.flush().then((_) => done = true);
        h.calls[0].saved(2);
        async.flushMicrotasks();
        expect(h.calls, hasLength(2));
        expect((h.calls[1].body, h.calls[1].version), ('bc', 2));
        expect(done, isFalse);
        h.calls[1].saved(3);
        async.flushMicrotasks();
        expect(done, isTrue);
      });
    });

    test('stops on conflict, exposes the server note, and keepMine re-saves with its version', () {
      fakeAsync((async) {
        final h = Harness();
        h.saver.edit('mine');
        async.elapse(const Duration(seconds: 1));
        h.calls[0].conflict(server('theirs', 7));
        async.flushMicrotasks();
        expect(h.saver.state.status, AutosaveStatus.conflict);
        expect(h.saver.state.conflict?.version, 7);

        h.saver.edit('mine!');
        async.elapse(const Duration(seconds: 5));
        expect(h.calls, hasLength(1)); // paused while the conflict is open
        expect(h.saver.text, 'mine!');

        var kept = false;
        h.saver.keepMine(7).then((_) => kept = true);
        async.flushMicrotasks();
        expect((h.calls[1].body, h.calls[1].version), ('mine!', 7));
        h.calls[1].saved(8);
        async.flushMicrotasks();
        expect(kept, isTrue);
        expect(h.saver.state.status, AutosaveStatus.saved);
        expect(h.saver.state.version, 8);
        expect(h.saver.state.conflict, isNull);
      });
    });

    test('flush does not save while a conflict is open', () {
      fakeAsync((async) {
        final h = Harness();
        h.saver.edit('mine');
        async.elapse(const Duration(seconds: 1));
        h.calls[0].conflict(server('theirs', 7));
        async.flushMicrotasks();
        var done = false;
        h.saver.flush().then((_) => done = true);
        async.flushMicrotasks();
        expect(done, isTrue);
        expect(h.calls, hasLength(1));
      });
    });

    test('adoptServer closes a conflict when both sides hold the same text', () {
      fakeAsync((async) {
        final h = Harness();
        h.saver.edit('same');
        async.elapse(const Duration(seconds: 1));
        h.calls[0].conflict(server('same', 4));
        async.flushMicrotasks();
        h.saver.adoptServer(4, 'same');
        expect(h.saver.state.status, AutosaveStatus.saved);
        expect(h.saver.state.version, 4);
        async.elapse(const Duration(seconds: 5));
        expect(h.calls, hasLength(1));
      });
    });

    test('reports errors and retries on the next edit', () {
      fakeAsync((async) {
        final h = Harness();
        h.saver.edit('x');
        async.elapse(const Duration(seconds: 1));
        h.calls[0].fail(Exception('offline'));
        async.flushMicrotasks();
        expect(h.saver.state.status, AutosaveStatus.error);
        expect(h.saver.state.error, isA<Exception>());
        h.saver.edit('xy');
        async.elapse(const Duration(seconds: 1));
        expect((h.calls[1].body, h.calls[1].version), ('xy', 1));
      });
    });

    test('retry() re-sends the pending text after an error', () {
      fakeAsync((async) {
        final h = Harness();
        h.saver.edit('x');
        async.elapse(const Duration(seconds: 1));
        h.calls[0].fail(Exception('offline'));
        async.flushMicrotasks();
        h.saver.retry();
        async.flushMicrotasks();
        expect((h.calls[1].body, h.calls[1].version), ('x', 1));
        h.calls[1].saved(2);
        async.flushMicrotasks();
        expect(h.saver.state.status, AutosaveStatus.saved);
      });
    });

    test('a Deleted result is reported as an error, not a save', () {
      fakeAsync((async) {
        late Autosaver saver;
        saver = Autosaver(body: 'a', version: 1, save: (_, _) async => const Deleted());
        saver.edit('b');
        async.elapse(const Duration(seconds: 1));
        expect(saver.state.status, AutosaveStatus.error);
        expect(saver.state.version, 1);
      });
    });

    test('setVersion adopts a version produced elsewhere without saving', () {
      fakeAsync((async) {
        final h = Harness();
        h.saver.setVersion(9);
        expect(h.saver.state.version, 9);
        h.saver.edit('z');
        async.elapse(const Duration(seconds: 1));
        expect(h.calls.single.version, 9);
      });
    });

    test('dispose cancels a pending save', () {
      fakeAsync((async) {
        final h = Harness();
        h.saver.edit('x');
        h.saver.dispose();
        async.elapse(const Duration(seconds: 5));
        expect(h.calls, isEmpty);
      });
    });
  });

  group('Autosaver drafts (never lose unsaved text)', () {
    test('stashes every unacknowledged edit with the version it is based on', () {
      final h = Harness();
      h.saver.edit('ab');
      expect(h.stashed(), (body: 'ab', baseVersion: 1));
      h.saver.edit('abc');
      expect(h.stashed(), (body: 'abc', baseVersion: 1));
      h.saver.dispose();
    });

    test('clears the draft once a save succeeds with that exact text', () {
      fakeAsync((async) {
        final h = Harness();
        h.saver.edit('ab');
        async.elapse(const Duration(seconds: 1));
        h.calls[0].saved(2);
        async.flushMicrotasks();
        expect(h.stashed(), isNull);
        expect(h.drafts.last, ['clear']);
      });
    });

    test('keeps the newer text stashed when typing continued during the save', () {
      fakeAsync((async) {
        final h = Harness();
        h.saver.edit('ab');
        async.elapse(const Duration(seconds: 1));
        h.saver.edit('abc');
        h.calls[0].saved(2);
        async.flushMicrotasks();
        expect(h.stashed(), (body: 'abc', baseVersion: 2));
      });
    });

    test('recover() opens a conflict with the draft as yours; keepMine saves it and clears', () {
      fakeAsync((async) {
        final h = Harness(body: 'server text', version: 5);
        h.saver.recover('draft text', server('server text', 5));
        expect(h.saver.text, 'draft text');
        expect(h.saver.state.status, AutosaveStatus.conflict);
        expect(h.saver.state.conflict?.body, 'server text');
        h.saver.keepMine(5);
        async.flushMicrotasks();
        expect((h.calls[0].body, h.calls[0].version), ('draft text', 5));
        h.calls[0].saved(6);
        async.flushMicrotasks();
        expect(h.stashed(), isNull);
      });
    });

    test('touches storage no more after dispose', () {
      fakeAsync((async) {
        final h = Harness();
        h.saver.edit('x');
        async.elapse(const Duration(seconds: 1));
        h.saver.dispose();
        final n = h.drafts.length;
        h.calls[0].saved(2);
        async.flushMicrotasks();
        h.saver.edit('y');
        expect(h.drafts, hasLength(n));
      });
    });
  });
}

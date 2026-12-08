// M9 routes of HttpNotesApi (contract: "M9" section of packages/core/src/api.ts).
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:mocktail/mocktail.dart';
import 'package:notes_app/api/api.dart';
import 'package:notes_app/api/http_api.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/auth/auth.dart';

class MockAuth extends Mock implements AuthService {}

const config = AppConfig(apiBase: 'https://api.test', authDomain: 'auth.test', clientId: 'cid');

http.Response json(Object body, int status) =>
    http.Response(jsonEncode(body), status, headers: {'content-type': 'application/json'});

const noteMetaJson = {
  'id': 'n1',
  'path': 'a/b.md',
  'title': 'b',
  'tags': <String>[],
  'version': 2,
  'updatedAt': '',
  'updatedBy': '',
};
const fileJson = {
  'id': 'f1',
  'name': 'x.png',
  'size': 3,
  'contentType': 'image/png',
  'status': 'ready',
  'createdAt': '',
  'createdBy': '',
};
const trashFields = {'deletedAt': '2026-12-01T00:00:00Z', 'deletedBy': 'u1', 'expiresAt': '2026-12-31T00:00:00Z'};

void main() {
  late MockAuth auth;
  late List<http.BaseRequest> requests;

  setUp(() {
    auth = MockAuth();
    requests = [];
    when(() => auth.accessToken()).thenAnswer((_) async => 'tok');
    when(() => auth.refresh()).thenAnswer((_) async => false);
  });

  HttpNotesApi api(Future<http.Response> Function(http.Request r) handler) => HttpNotesApi(
        config,
        MockClient((r) {
          requests.add(r);
          return handler(r);
        }),
        auth,
      );

  String url(int i) => requests[i].url.toString();
  Object? body(int i) => jsonDecode((requests[i] as http.Request).body);

  group('models', () {
    test('VaultSummary reads settings and pins, with defaults when absent', () {
      final v = VaultSummary.fromJson({
        'id': 'v',
        'name': 'V',
        'role': 'owner',
        'settings': {'dailyFolder': '', 'dailyFormat': 'YYYY/MM', 'dailyTemplate': 'T/d.md', 'templatesFolder': 'T'},
        'pins': ['a', 'b'],
      });
      expect(v.settings.dailyFolder, '');
      expect(v.settings.dailyFormat, 'YYYY/MM');
      expect(v.settings.dailyTemplate, 'T/d.md');
      expect(v.settings.templatesFolder, 'T');
      expect(v.pins, ['a', 'b']);
      final old = VaultSummary.fromJson({'id': 'v', 'name': 'V', 'role': 'viewer'});
      expect(old.settings.dailyFolder, 'Journal');
      expect(old.pins, isEmpty);
    });

    test('NoteMeta.publicToken', () {
      expect(NoteMeta.fromJson({...noteMetaJson, 'publicToken': 'tk'}).publicToken, 'tk');
      expect(NoteMeta.fromJson(noteMetaJson).publicToken, isNull);
      expect(Note.fromJson({...noteMetaJson, 'publicToken': 'tk', 'body': ''}).withVersion(9).publicToken, 'tk');
    });
  });

  group('vault settings', () {
    test('PATCH /api/vaults/{id} with {settings}', () async {
      final a = api((r) async => json({
            'id': 'v1',
            'name': 'V',
            'role': 'owner',
            'settings': {'dailyFolder': 'D', 'dailyFormat': 'YYYY', 'templatesFolder': 'T'},
            'pins': <String>[],
          }, 200));
      final v = await a.updateVaultSettings(
        'v1',
        const VaultSettings(dailyFolder: 'D', dailyFormat: 'YYYY', templatesFolder: 'T'),
      );
      expect(v.settings.dailyFolder, 'D');
      expect(requests.single.method, 'PATCH');
      expect(url(0), 'https://api.test/api/vaults/v1');
      expect(body(0), {
        'settings': {'dailyFolder': 'D', 'dailyFormat': 'YYYY', 'dailyTemplate': '', 'templatesFolder': 'T'},
      });
    });

    test('sends the daily template when set', () async {
      final a = api((r) async => json({'id': 'v1', 'name': 'V', 'role': 'owner'}, 200));
      await a.updateVaultSettings(
        'v1',
        const VaultSettings(dailyFolder: '', dailyFormat: 'YYYY', dailyTemplate: 'T/x.md', templatesFolder: 'T'),
      );
      expect((body(0) as Map)['settings']['dailyTemplate'], 'T/x.md');
    });
  });

  group('trash', () {
    test('list', () async {
      final a = api((r) async => json({
            'notes': [
              {...noteMetaJson, ...trashFields},
            ],
            'files': [
              {...fileJson, ...trashFields},
            ],
          }, 200));
      final t = await a.trash('v1');
      expect(url(0), 'https://api.test/api/vaults/v1/trash');
      expect(t.notes.single.note.id, 'n1');
      expect(t.notes.single.trash.deletedBy, 'u1');
      expect(t.files.single.file.name, 'x.png');
      expect(t.files.single.trash.expiresAt, '2026-12-31T00:00:00Z');
    });

    test('restore, purge and empty hit their routes', () async {
      final a = api((r) async {
        if (r.method == 'DELETE') return http.Response('', 204);
        return r.url.path.contains('/files/') ? json(fileJson, 200) : json(noteMetaJson, 200);
      });
      expect((await a.restoreNote('v1', 'n 1')).id, 'n1');
      expect((await a.restoreFile('v1', 'f1')).name, 'x.png');
      await a.purgeNote('v1', 'n1');
      await a.purgeFile('v1', 'f1');
      await a.emptyTrash('v1');
      expect([for (final r in requests) '${r.method} ${r.url.path}'], [
        'POST /api/vaults/v1/trash/notes/n%201/restore',
        'POST /api/vaults/v1/trash/files/f1/restore',
        'DELETE /api/vaults/v1/trash/notes/n1',
        'DELETE /api/vaults/v1/trash/files/f1',
        'DELETE /api/vaults/v1/trash',
      ]);
    });

    test('trash_not_found -> NotFoundException', () async {
      final a = api((r) async => json({'error': 'trash_not_found'}, 404));
      await expectLater(a.restoreNote('v1', 'n1'), throwsA(isA<NotFoundException>()));
    });
  });

  group('tasks', () {
    test('GET with status, parsed', () async {
      final a = api((r) async => json({
            'tasks': [
              {'noteId': 'n1', 'path': 'a.md', 'title': 'a', 'line': 3, 'text': 'do', 'done': false},
            ],
          }, 200));
      final t = await a.tasks('v1');
      expect(url(0), 'https://api.test/api/vaults/v1/tasks?status=open');
      expect(t.single.line, 3);
      expect(t.single.done, isFalse);
      await a.tasks('v1', status: TaskStatus.all);
      expect(url(1), 'https://api.test/api/vaults/v1/tasks?status=all');
    });
  });

  group('pins', () {
    test('PUT {noteIds} -> noteIds', () async {
      final a = api((r) async => json({'noteIds': ['b']}, 200));
      expect(await a.setPins('v1', ['b', 'gone']), ['b']);
      expect(requests.single.method, 'PUT');
      expect(url(0), 'https://api.test/api/vaults/v1/pins');
      expect(body(0), {'noteIds': ['b', 'gone']});
    });
  });

  group('publish', () {
    test('publish and unpublish', () async {
      final a = api((r) async =>
          r.method == 'DELETE' ? http.Response('', 204) : json({'token': 'tk', 'url': 'https://n.test/p/tk'}, 200));
      final p = await a.publish('v1', 'n1');
      expect(p.url, 'https://n.test/p/tk');
      await a.unpublish('v1', 'n1');
      expect([for (final r in requests) '${r.method} ${r.url.path}'], [
        'POST /api/vaults/v1/notes/n1/publish',
        'DELETE /api/vaults/v1/notes/n1/publish',
      ]);
    });
  });

  group('export / import', () {
    Map<String, dynamic> job(String status, {String kind = 'export', Map<String, dynamic> extra = const {}}) =>
        {'id': 'j1', 'kind': kind, 'status': status, 'createdAt': '', ...extra};

    test('startExport -> Job, job() polls', () async {
      final a = api((r) async => r.method == 'POST'
          ? json({'job': job('queued')}, 202)
          : json(job('done', extra: {'url': 'https://s3.test/z.zip'}), 200));
      final j = await a.startExport('v1');
      expect(j.status, JobStatus.queued);
      expect(url(0), 'https://api.test/api/vaults/v1/export');
      final done = await a.job('v1', 'j1');
      expect(url(1), 'https://api.test/api/vaults/v1/jobs/j1');
      expect(done.status, JobStatus.done);
      expect(done.url, 'https://s3.test/z.zip');
    });

    test('a vault export sends no body', () async {
      final a = api((r) async => json({'job': job('queued')}, 202));
      await a.startExport('v1');
      expect((requests.single as http.Request).body, isEmpty);
    });

    test('folder export: the same route with { folder }', () async {
      final a = api((r) async => json({'job': job('queued')}, 202));
      final j = await a.startExport('v1', folder: 'Projects/Client A');
      expect(j.status, JobStatus.queued);
      final r = requests.single as http.Request;
      expect(r.method, 'POST');
      expect(url(0), 'https://api.test/api/vaults/v1/export');
      expect(jsonDecode(r.body), {'folder': 'Projects/Client A'});
    });

    test('job stats and error', () {
      final j = Job.fromJson(job('failed', kind: 'import', extra: {
        'error': 'invalid_archive',
        'stats': {'notes': 1, 'files': 2, 'skipped': 3, 'renamed': 4},
      }));
      expect(j.status.finished, isTrue);
      expect(j.error, 'invalid_archive');
      expect(j.stats!.renamed, 4);
    });

    test('startImport: presign {size}, multipart to S3 with fields first, then start', () async {
      final a = api((r) async {
        if (r.url.host == 's3.test') return http.Response('', 204);
        if (r.url.path.endsWith('/start')) return json({'job': job('queued', kind: 'import')}, 202);
        return json({
          'job': job('queued', kind: 'import'),
          'upload': {
            'url': 'https://s3.test/b',
            'fields': {'key': 'imports/v1/j1.zip', 'Policy': 'p'},
          },
        }, 201);
      });
      final j = await a.startImport('v1', 3, () => Stream.value([1, 2, 3]));
      expect(j.kind, 'import');
      expect(url(0), 'https://api.test/api/vaults/v1/import');
      expect(body(0), {'size': 3});
      final s3 = requests[1] as http.Request;
      expect(s3.url.toString(), 'https://s3.test/b');
      expect(s3.headers.containsKey('Authorization'), isFalse);
      final form = latin1.decode(s3.bodyBytes);
      expect(form.indexOf('name="key"'), lessThan(form.indexOf('name="file"')));
      expect(form.indexOf('name="Policy"'), lessThan(form.indexOf('name="file"')));
      expect(url(2), 'https://api.test/api/vaults/v1/import/j1/start');
      expect(requests[2].method, 'POST');
    });

    test('startImport over the limit is rejected before any request', () async {
      final a = api((r) async => json({}, 200));
      await expectLater(
        a.startImport('v1', maxImportBytes + 1, () => const Stream.empty()),
        throwsA(isA<ApiException>().having((e) => e.code, 'code', 'import_too_large')),
      );
      expect(requests, isEmpty);
    });

    test('startImport: S3 failure -> ApiException, no start', () async {
      final a = api((r) async {
        if (r.url.host == 's3.test') return http.Response('denied', 403);
        return json({
          'job': job('queued', kind: 'import'),
          'upload': {'url': 'https://s3.test/b', 'fields': <String, String>{}},
        }, 201);
      });
      await expectLater(a.startImport('v1', 1, () => Stream.value([1])), throwsA(isA<ApiException>()));
      expect(requests, hasLength(2));
    });
  });
}

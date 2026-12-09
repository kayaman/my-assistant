// M10 routes of HttpNotesApi (contract: "M10" section of packages/core/src/api.ts):
// GET tree with ETag / If-None-Match (304), and POST notes-batch.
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

http.Response json(Object body, int status, {Map<String, String> headers = const {}}) =>
    http.Response(jsonEncode(body), status, headers: {'content-type': 'application/json', ...headers});

Map<String, dynamic> noteJson(String id, {int version = 2, String body = 'text'}) => {
      'id': id,
      'path': '$id.md',
      'title': id,
      'tags': <String>[],
      'version': version,
      'updatedAt': '',
      'updatedBy': '',
      'body': body,
    };

void main() {
  late MockAuth auth;
  late List<http.Request> requests;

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

  group('treeSince', () {
    final treeBody = {
      'folders': ['a'],
      'notes': [noteJson('n1')..remove('body')],
    };

    test('without an etag: plain GET, returns the tree and the ETag', () async {
      final a = api((r) async => json(treeBody, 200, headers: {'etag': '"abc123"'}));
      final r = await a.treeSince('v/1');
      expect(requests.single.method, 'GET');
      expect(requests.single.url.toString(), 'https://api.test/api/vaults/v%2F1/tree');
      expect(requests.single.headers.containsKey('If-None-Match'), isFalse);
      final changed = r as TreeChanged;
      expect(changed.etag, '"abc123"');
      expect(changed.tree.folders, ['a']);
      expect(changed.tree.notes.single.id, 'n1');
    });

    test('sends If-None-Match and maps 304 to TreeNotModified', () async {
      final a = api((r) async => http.Response('', 304));
      final r = await a.treeSince('v1', ifNoneMatch: '"abc123"');
      expect(requests.single.headers['If-None-Match'], '"abc123"');
      expect(r, isA<TreeNotModified>());
    });

    test('a 200 without an ETag carries a null etag', () async {
      final a = api((r) async => json(treeBody, 200));
      final r = await a.treeSince('v1', ifNoneMatch: '"old"');
      expect((r as TreeChanged).etag, isNull);
    });

    test('errors map like any other call', () async {
      final a = api((r) async => json({'error': 'forbidden'}, 403));
      expect(a.treeSince('v1'), throwsA(isA<ForbiddenException>()));
    });
  });

  group('notesBatch', () {
    test('POSTs the ids and parses notes, missing and deferred', () async {
      final a = api((r) async => json({
            'notes': [noteJson('n1', version: 4, body: 'one')],
            'missing': ['gone'],
            'deferred': ['n3'],
          }, 200));
      final r = await a.notesBatch('v1', ['n1', 'gone', 'n3']);
      expect(requests.single.method, 'POST');
      expect(requests.single.url.toString(), 'https://api.test/api/vaults/v1/notes-batch');
      expect(jsonDecode(requests.single.body), {
        'ids': ['n1', 'gone', 'n3'],
      });
      expect(r.notes.single.body, 'one');
      expect(r.notes.single.version, 4);
      expect(r.missing, ['gone']);
      expect(r.deferred, ['n3']);
    });

    test('missing lists default to empty', () async {
      final a = api((r) async => json({'notes': <Object>[]}, 200));
      final r = await a.notesBatch('v1', ['x']);
      expect(r.notes, isEmpty);
      expect(r.missing, isEmpty);
      expect(r.deferred, isEmpty);
    });

    test('400 invalid_body surfaces as ApiException', () async {
      final a = api((r) async => json({'error': 'invalid_body'}, 400));
      expect(
        a.notesBatch('v1', ['x']),
        throwsA(isA<ApiException>().having((e) => e.code, 'code', 'invalid_body')),
      );
    });

    test('maxBatchNotes mirrors MAX_BATCH_NOTES', () {
      expect(maxBatchNotes, 100);
    });
  });
}

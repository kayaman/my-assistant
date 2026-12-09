// M11b routes and models of HttpNotesApi ("M5: attachments" in packages/core/src/api.ts):
// files in folders, tree files, PATCH files/{id}, streamed uploads up to 200 MiB.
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

Map<String, dynamic> fileJson({String folder = 'Trip', String status = 'ready'}) => {
      'id': 'f1',
      'name': 'a.png',
      'folder': folder,
      'size': 3,
      'contentType': 'image/png',
      'status': status,
      'createdAt': 't',
      'createdBy': 'u',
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

  group('models', () {
    test('the limit is 200 MiB', () => expect(maxFileBytes, 200 * 1024 * 1024));

    test('FileMeta.folder; missing = root', () {
      expect(FileMeta.fromJson(fileJson()).folder, 'Trip');
      expect(FileMeta.fromJson(fileJson()..remove('folder')).folder, '');
    });

    test('Tree.files, missing = [] and not listed', () {
      final t = Tree.fromJson({
        'folders': ['Trip'],
        'notes': <Object>[],
        'files': [
          {'id': 'f1', 'name': 'a.png', 'folder': 'Trip', 'size': 3, 'contentType': 'image/png'},
          {'id': 'f2', 'name': 'b.pdf', 'size': 9, 'contentType': 'application/pdf'},
        ],
      });
      expect(t.filesListed, isTrue);
      expect([for (final f in t.files) (f.id, f.folder, f.size)], [('f1', 'Trip', 3), ('f2', '', 9)]);
      final round = Tree.fromJson(jsonDecode(jsonEncode(t.toJson())) as Map<String, dynamic>);
      expect(round.files.map((f) => f.contentType), ['image/png', 'application/pdf']);
      expect(round.filesListed, isTrue);

      final old = Tree.fromJson({'folders': <Object>[], 'notes': <Object>[]});
      expect(old.files, isEmpty);
      expect(old.filesListed, isFalse);
    });
  });

  group('files', () {
    test('upload streams the bytes into the given folder', () async {
      final a = api((r) async {
        if (r.url.host == 's3.test') return http.Response('', 204);
        if (r.url.path.endsWith('/complete')) return json(fileJson(), 200);
        return json({
          'file': fileJson(status: 'pending'),
          'upload': {'url': 'https://s3.test/b', 'fields': {'key': 'k'}},
        }, 201);
      });
      var reads = 0;
      final f = await a.uploadFile('v1', 'a.png', 'image/png', 3, () {
        reads++;
        return Stream.fromIterable([
          [1],
          [2, 3],
        ]);
      }, folder: 'Trip');
      expect(f.folder, 'Trip');
      expect(reads, 1);
      expect(jsonDecode(requests[0].body), {'name': 'a.png', 'size': 3, 'contentType': 'image/png', 'folder': 'Trip'});
      final body = latin1.decode(requests[1].bodyBytes);
      expect(body, contains('\x01\x02\x03'));
    });

    test('upload at the root sends no folder', () async {
      final a = api((r) async {
        if (r.url.host == 's3.test') return http.Response('', 204);
        if (r.url.path.endsWith('/complete')) return json(fileJson(folder: ''), 200);
        return json({
          'file': fileJson(folder: '', status: 'pending'),
          'upload': {'url': 'https://s3.test/b', 'fields': <String, String>{}},
        }, 201);
      });
      await a.uploadFile('v1', 'a.png', 'image/png', 1, () => Stream.value([1]));
      expect(jsonDecode(requests[0].body), {'name': 'a.png', 'size': 1, 'contentType': 'image/png'});
    });

    test('upload: over 200 MiB or empty is refused before any request, without reading', () async {
      final a = api((r) async => http.Response('', 200));
      Stream<List<int>> never() => throw StateError('read');
      await expectLater(
        a.uploadFile('v1', 'big', 'video/mp4', maxFileBytes + 1, never),
        throwsA(isA<ApiException>().having((e) => e.code, 'code', 'too_large')),
      );
      await expectLater(a.uploadFile('v1', 'e', 'text/plain', 0, never), throwsA(isA<ApiException>()));
      expect(requests, isEmpty);
    });

    test('moveFile PATCHes the folder', () async {
      final a = api((r) async => json(fileJson(folder: 'Work'), 200));
      final f = await a.moveFile('v/1', 'f 1', 'Work');
      expect(f.folder, 'Work');
      expect(requests.single.method, 'PATCH');
      expect(requests.single.url.toString(), 'https://api.test/api/vaults/v%2F1/files/f%201');
      expect(jsonDecode(requests.single.body), {'folder': 'Work'});
    });

    test('moveFile errors: path_taken and folder_not_found', () async {
      final taken = api((r) async => json({'error': 'path_taken'}, 409));
      await expectLater(taken.moveFile('v1', 'f1', 'Work'), throwsA(isA<PathTakenException>()));
      final gone = api((r) async => json({'error': 'folder_not_found'}, 404));
      await expectLater(
        gone.moveFile('v1', 'f1', 'Nope'),
        throwsA(isA<NotFoundException>().having((e) => e.code, 'code', 'folder_not_found')),
      );
    });
  });
}

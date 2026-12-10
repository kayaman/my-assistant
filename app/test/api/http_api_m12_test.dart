// M12 routes of HttpNotesApi ("Folder move / rename" in packages/core/src/api.ts).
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

  Map<String, dynamic> moveJob(String status) =>
      {'id': 'j1', 'kind': 'move', 'status': status, 'createdAt': '', 'from': 'A/Old', 'to': 'B/Old'};

  test('moveFolder: POST folders/move {from, to} -> the move job', () async {
    final a = api((r) async => json({'job': moveJob('queued')}, 202));
    final j = await a.moveFolder('v1', 'A/Old', 'B/Old');
    final r = requests.single;
    expect(r.method, 'POST');
    expect(r.url.toString(), 'https://api.test/api/vaults/v1/folders/move');
    expect(jsonDecode(r.body), {'from': 'A/Old', 'to': 'B/Old'});
    expect(j.kind, 'move');
    expect(j.from, 'A/Old');
    expect(j.to, 'B/Old');
  });

  test('moveFolder errors: path_taken, folder_not_found, invalid_path, job_running', () async {
    Future<Object?> fail(int status, String code) async {
      final a = api((r) async => json({'error': code}, status));
      try {
        await a.moveFolder('v1', 'A', 'B');
      } catch (e) {
        return e;
      }
      return null;
    }

    expect(await fail(409, 'path_taken'), isA<PathTakenException>());
    expect(await fail(404, 'folder_not_found'), isA<NotFoundException>().having((e) => e.code, 'code', 'folder_not_found'));
    expect(await fail(400, 'invalid_path'), isA<ApiException>().having((e) => e.code, 'code', 'invalid_path'));
    expect(await fail(409, 'job_running'), isA<ApiException>().having((e) => e.code, 'code', 'job_running'));
  });

  test('Job.from/to are optional', () {
    final j = Job.fromJson({'id': 'j', 'kind': 'export', 'status': 'done', 'createdAt': ''});
    expect(j.from, isNull);
    expect(j.to, isNull);
  });
}

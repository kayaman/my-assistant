import 'dart:async';
import 'dart:collection';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:mocktail/mocktail.dart';
import 'package:notes_app/api/api.dart';
import 'package:notes_app/api/http_api.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/auth/auth.dart';
import 'package:notes_app/auth/oauth.dart';
import 'package:notes_app/auth/token_store.dart';
import 'package:notes_app/auth/tokens.dart';

import '../auth/helpers.dart';

class MockAuth extends Mock implements AuthService {}

/// The real token logic (refresh, sign-out rules) without a browser step.
class _NoBrowserAuth extends OAuthAuthService {
  _NoBrowserAuth(http.Client client, TokenStore store, DateTime Function() now)
      : super(config: config, client: client, store: store, now: now);
  @override
  Future<Tokens> authorize(IdentityProvider provider) => throw const AuthException('no browser in tests');
}

const config = AppConfig(apiBase: 'https://api.test', authDomain: 'auth.test', clientId: 'cid');

Map<String, dynamic> noteJson({int version = 3, String body = 'hello'}) => {
      'id': 'n1',
      'path': 'a/b.md',
      'title': 'b',
      'tags': ['x'],
      'version': version,
      'updatedAt': '2026-01-01T00:00:00Z',
      'updatedBy': 'u1',
      'body': body,
    };

http.Response json(Object body, int status, {Map<String, String> headers = const {}}) =>
    http.Response(jsonEncode(body), status, headers: {'content-type': 'application/json', ...headers});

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

  group('requests', () {
    test('sends Bearer token and hits /api under apiBase', () async {
      final a = api((r) async => json({
            'user': {'id': 'u', 'email': 'e@x', 'name': 'E'},
            'vaults': [
              {'id': 'v1', 'name': 'V', 'role': 'owner'},
            ],
          }, 200));
      final me = await a.me();
      expect(me.vaults.single.role, Role.owner);
      expect(requests.single.url.toString(), 'https://api.test/api/me');
      expect(requests.single.headers['Authorization'], 'Bearer tok');
    });

    test('createVault posts JSON', () async {
      final a = api((r) async => json({'id': 'v2', 'name': 'New', 'role': 'owner'}, 201));
      final v = await a.createVault('New');
      expect(v.id, 'v2');
      final r = requests.single as http.Request;
      expect(r.method, 'POST');
      expect(r.headers['Content-Type'], startsWith('application/json'));
      expect(jsonDecode(r.body), {'name': 'New'});
    });

    test('path segments are percent-encoded', () async {
      final a = api((r) async => http.Response('', 204));
      await a.deleteFolder('v 1', 'a b/c+d');
      expect(requests.single.url.toString(), 'https://api.test/api/vaults/v%201/folders?path=a%20b%2Fc%2Bd');
    });
  });

  group('error mapping', () {
    Future<Object?> errorFor(http.Response res) async {
      final a = api((r) async => res);
      try {
        await a.tree('v1');
      } catch (e) {
        return e;
      }
      return null;
    }

    test('403 -> ForbiddenException', () async {
      final e = await errorFor(json({'error': 'forbidden'}, 403));
      expect(e, isA<ForbiddenException>().having((e) => e.code, 'code', 'forbidden'));
    });
    test('404 -> NotFoundException', () async {
      final e = await errorFor(json({'error': 'note_not_found'}, 404));
      expect(e, isA<NotFoundException>().having((e) => e.code, 'code', 'note_not_found'));
    });
    test('409 path_taken -> PathTakenException', () async {
      final e = await errorFor(json({'error': 'path_taken'}, 409));
      expect(e, isA<PathTakenException>());
    });
    test('409 other -> plain ApiException', () async {
      final e = await errorFor(json({'error': 'folder_not_empty'}, 409));
      expect(e, isA<ApiException>().having((e) => e.code, 'code', 'folder_not_empty'));
      expect(e, isNot(isA<PathTakenException>()));
    });
    test('500 non-JSON body -> ApiException with reason phrase', () async {
      final e = await errorFor(http.Response('boom', 500, reasonPhrase: 'Internal Server Error'));
      expect(e, isA<ApiException>().having((e) => e.status, 'status', 500).having((e) => e.code, 'code', 'Internal Server Error'));
    });
    test('503 without reason phrase -> code "error"', () async {
      final e = await errorFor(http.Response('', 503));
      expect(e, isA<ApiException>().having((e) => e.code, 'code', 'error'));
    });
    test('400 code from body', () async {
      final e = await errorFor(json({'error': 'invalid_query'}, 400));
      expect(e, isA<ApiException>().having((e) => e.status, 's', 400).having((e) => e.code, 'c', 'invalid_query'));
    });
  });

  group('401 handling', () {
    test('401 -> refresh -> retry with the new token', () async {
      var token = 'old';
      when(() => auth.accessToken()).thenAnswer((_) async => token);
      when(() => auth.refresh()).thenAnswer((_) async {
        token = 'new';
        return true;
      });
      final a = api((r) async => r.headers['Authorization'] == 'Bearer new'
          ? json({'folders': <String>[], 'notes': <Object>[]}, 200)
          : http.Response('', 401));
      final t = await a.tree('v1');
      expect(t.folders, isEmpty);
      expect(requests, hasLength(2));
      verify(() => auth.refresh()).called(1);
    });

    test('401 twice -> UnauthorizedException, refresh only once, signs out as expired', () async {
      when(() => auth.refresh()).thenAnswer((_) async => true);
      when(() => auth.signOut(reason: SignOutReason.expired)).thenAnswer((_) async {});
      final a = api((r) async => http.Response('', 401));
      await expectLater(a.tree('v1'), throwsA(isA<UnauthorizedException>()));
      expect(requests, hasLength(2));
      verify(() => auth.refresh()).called(1);
      // Involuntary: the offline copy (unsent edits) must survive it.
      verify(() => auth.signOut(reason: SignOutReason.expired)).called(1);
    });

    test('401 and refresh fails -> UnauthorizedException without retry', () async {
      final a = api((r) async => http.Response('', 401));
      await expectLater(a.tree('v1'), throwsA(isA<UnauthorizedException>()));
      expect(requests, hasLength(1));
    });

    test('no token -> UnauthorizedException without a request', () async {
      when(() => auth.accessToken()).thenAnswer((_) async => null);
      final a = api((r) async => http.Response('', 200));
      await expectLater(a.tree('v1'), throwsA(isA<UnauthorizedException>()));
      expect(requests, isEmpty);
    });

    test('401 and refresh throws offline -> network error, no sign-out', () async {
      when(() => auth.refresh()).thenAnswer((_) async => throw const SocketException('offline'));
      when(() => auth.signOut()).thenAnswer((_) async {});
      final a = api((r) async => http.Response('', 401));
      await expectLater(a.tree('v1'), throwsA(isA<SocketException>()));
      verifyNever(() => auth.signOut());
    });

    group('with the real OAuth service', () {
      final idToken = fakeJwt({'email': 'ana@x.y', 'name': 'Ana'});
      final now = DateTime.utc(2026, 1, 1, 12);

      test('token endpoint offline near expiry -> ordinary error, still signed in', () async {
        final store = MemoryTokenStore()
          ..tokens = Tokens(accessToken: 'a1', refreshToken: 'r1', idToken: idToken, expiresAt: now.add(const Duration(hours: 1)));
        var t = now;
        final late = _NoBrowserAuth(MockClient((_) async => throw const SocketException('offline')), store, () => t);
        await late.restore();
        t = now.add(const Duration(minutes: 59, seconds: 30));
        final a = HttpNotesApi(config, MockClient((r) async => json({'folders': <String>[], 'notes': <Object>[]}, 200)), late);
        final e = await a.tree('v1').then<Object?>((_) => null, onError: (Object e) => e);
        expect(e, isNotNull);
        expect(e, isNot(isA<UnauthorizedException>()));
        expect(late.current, isA<SignedIn>());
        expect(store.tokens!.refreshToken, 'r1');
      });

      test('401 then token endpoint offline -> ordinary error, still signed in', () async {
        final store = MemoryTokenStore()
          ..tokens = Tokens(accessToken: 'a1', refreshToken: 'r1', idToken: idToken, expiresAt: now.add(const Duration(hours: 1)));
        final real = _NoBrowserAuth(MockClient((_) async => throw const SocketException('offline')), store, () => now);
        await real.restore();
        final a = HttpNotesApi(config, MockClient((r) async => http.Response('', 401)), real);
        final e = await a.tree('v1').then<Object?>((_) => null, onError: (Object e) => e);
        expect(e, isNotNull);
        expect(e, isNot(isA<UnauthorizedException>()));
        expect(real.current, isA<SignedIn>());
        expect(store.tokens, isNotNull);
      });

      test('401 then invalid_grant -> UnauthorizedException and signed out', () async {
        final store = MemoryTokenStore()
          ..tokens = Tokens(accessToken: 'a1', refreshToken: 'r1', idToken: idToken, expiresAt: now.add(const Duration(hours: 1)));
        final real = _NoBrowserAuth(MockClient((_) async => http.Response('{"error":"invalid_grant"}', 400)), store, () => now);
        await real.restore();
        final a = HttpNotesApi(config, MockClient((r) async => http.Response('', 401)), real);
        await expectLater(a.tree('v1'), throwsA(isA<UnauthorizedException>()));
        expect(real.current, isA<SignedOut>());
        expect(store.tokens, isNull);
      });
    });

    test('retried request resends the body', () async {
      var n = 0;
      when(() => auth.refresh()).thenAnswer((_) async => true);
      final a = api((r) async => n++ == 0 ? http.Response('', 401) : json({'id': 'v', 'name': 'N', 'role': 'owner'}, 201));
      await a.createVault('N');
      expect(jsonDecode((requests[1] as http.Request).body), {'name': 'N'});
    });
  });

  group('account deletion', () {
    test('deleteAccount sends DELETE /api/me with {confirm} and returns deletedVaults', () async {
      final a = api((r) async => json({
            'deletedVaults': ['v1', 'v2'],
          }, 200));
      final deleted = await a.deleteAccount('Ana@X.y');
      expect(deleted, ['v1', 'v2']);
      final r = requests.single as http.Request;
      expect(r.method, 'DELETE');
      expect(r.url.toString(), 'https://api.test/api/me');
      expect(r.headers['Content-Type'], startsWith('application/json'));
      expect(jsonDecode(r.body), {'confirm': 'Ana@X.y'});
    });

    test('400 confirm_mismatch -> ApiException(400, confirm_mismatch)', () async {
      final a = api((r) async => json({'error': 'confirm_mismatch'}, 400));
      await expectLater(
        a.deleteAccount('nope'),
        throwsA(isA<ApiException>().having((e) => e.status, 'status', 400).having((e) => e.code, 'code', 'confirm_mismatch')),
      );
    });

    test('401 account_deleted skips refresh, signs out with the notice, throws AccountDeletedException', () async {
      when(() => auth.refresh()).thenAnswer((_) async => true);
      when(() => auth.signOut(accountDeleted: true)).thenAnswer((_) async {});
      final a = api((r) async => json({'error': 'account_deleted'}, 401));
      await expectLater(a.tree('v1'), throwsA(isA<AccountDeletedException>()));
      expect(requests, hasLength(1));
      verifyNever(() => auth.refresh());
      verify(() => auth.signOut(accountDeleted: true)).called(1);
    });

    test('AccountDeletedException is still an UnauthorizedException (existing catch sites)', () {
      final e = AccountDeletedException();
      expect(e, isA<UnauthorizedException>());
      expect(e.status, 401);
      expect(e.code, 'account_deleted');
    });

    test('account_deleted on the retried request also throws AccountDeletedException', () async {
      var n = 0;
      when(() => auth.refresh()).thenAnswer((_) async => true);
      when(() => auth.signOut(accountDeleted: true)).thenAnswer((_) async {});
      final a = api((r) async => n++ == 0 ? http.Response('', 401) : json({'error': 'account_deleted'}, 401));
      await expectLater(a.tree('v1'), throwsA(isA<AccountDeletedException>()));
      verify(() => auth.signOut(accountDeleted: true)).called(1);
    });

    test('other 401 bodies still refresh and retry', () async {
      when(() => auth.refresh()).thenAnswer((_) async => true);
      when(() => auth.signOut(reason: SignOutReason.expired)).thenAnswer((_) async {});
      final a = api((r) async => json({'error': 'unauthorized'}, 401));
      final e = await a.tree('v1').then<Object?>((_) => null, onError: (Object e) => e);
      expect(e, isA<UnauthorizedException>());
      expect(e, isNot(isA<AccountDeletedException>()));
      expect(requests, hasLength(2));
      verify(() => auth.refresh()).called(1);
      verify(() => auth.signOut(reason: SignOutReason.expired)).called(1);
    });

    test('with the real OAuth service: account_deleted clears tokens and emits SignedOut(accountDeleted)', () async {
      final idToken = fakeJwt({'email': 'ana@x.y', 'name': 'Ana'});
      final now = DateTime.utc(2026, 1, 1, 12);
      final store = MemoryTokenStore()
        ..tokens = Tokens(accessToken: 'a1', refreshToken: 'r1', idToken: idToken, expiresAt: now.add(const Duration(hours: 1)));
      final real = _NoBrowserAuth(MockClient((_) async => throw StateError('no refresh expected')), store, () => now);
      await real.restore();
      final a = HttpNotesApi(config, MockClient((r) async => json({'error': 'account_deleted'}, 401)), real);
      await expectLater(a.me(), throwsA(isA<AccountDeletedException>()));
      expect(store.tokens, isNull);
      expect(real.current, isA<SignedOut>().having((s) => s.accountDeleted, 'accountDeleted', isTrue));
    });
  });

  group('notes', () {
    test('getNote: ETag version overrides body', () async {
      final a = api((r) async => json(noteJson(version: 3), 200, headers: {'etag': '"7"'}));
      expect((await a.getNote('v1', 'n1')).version, 7);
    });
    test('getNote: weak ETag', () async {
      final a = api((r) async => json(noteJson(version: 3), 200, headers: {'etag': 'W/"9"'}));
      expect((await a.getNote('v1', 'n1')).version, 9);
    });
    test('getNote: no/garbage ETag keeps body version', () async {
      final a = api((r) async => json(noteJson(version: 3), 200, headers: {'etag': 'abc'}));
      expect((await a.getNote('v1', 'n1')).version, 3);
    });

    test('saveNote sends If-Match and body; returns Saved', () async {
      final meta = Map.of(noteJson(version: 4))..remove('body');
      final a = api((r) async => json(meta, 200));
      final res = await a.saveNote('v1', 'n1', 3, 'text', path: 'c.md');
      expect(res, isA<Saved>().having((s) => s.meta.version, 'version', 4));
      final r = requests.single as http.Request;
      expect(r.method, 'PUT');
      expect(r.url.path, '/api/vaults/v1/notes/n1');
      expect(r.headers['If-Match'], '"3"');
      expect(jsonDecode(r.body), {'body': 'text', 'path': 'c.md'});
    });

    test('saveNote without path omits it', () async {
      final meta = Map.of(noteJson(version: 4))..remove('body');
      final a = api((r) async => json(meta, 200));
      await a.saveNote('v1', 'n1', 3, 'text');
      expect(jsonDecode((requests.single as http.Request).body), {'body': 'text'});
    });

    test('saveNote version_conflict -> Conflict(current)', () async {
      final a = api((r) async => json({'error': 'version_conflict', 'current': noteJson(version: 5, body: 'theirs')}, 409));
      final res = await a.saveNote('v1', 'n1', 3, 'mine');
      expect(res, isA<Conflict>().having((c) => c.current.body, 'body', 'theirs').having((c) => c.current.version, 'v', 5));
    });

    test('saveNote path_taken -> PathTakenException', () async {
      final a = api((r) async => json({'error': 'path_taken'}, 409));
      await expectLater(a.saveNote('v1', 'n1', 3, 'b', path: 'x.md'), throwsA(isA<PathTakenException>()));
    });

    test('saveNote version_conflict without current -> ApiException', () async {
      final a = api((r) async => json({'error': 'version_conflict'}, 409));
      await expectLater(
          a.saveNote('v1', 'n1', 3, 'b'), throwsA(isA<ApiException>().having((e) => e.code, 'c', 'version_conflict')));
    });

    test('restore posts version with If-Match currentVersion; conflict parsed', () async {
      final a = api((r) async => json({'error': 'version_conflict', 'current': noteJson(version: 8)}, 409));
      final res = await a.restore('v1', 'n1', 6, 2);
      expect(res, isA<Conflict>());
      final r = requests.single as http.Request;
      expect(r.method, 'POST');
      expect(r.url.path, '/api/vaults/v1/notes/n1/restore');
      expect(r.headers['If-Match'], '"6"');
      expect(jsonDecode(r.body), {'version': 2});
    });

    test('restore success -> Saved', () async {
      final meta = Map.of(noteJson(version: 7))..remove('body');
      final a = api((r) async => json(meta, 200));
      expect(await a.restore('v1', 'n1', 6, 2), isA<Saved>());
    });

    test('deleteNote with version: If-Match; 204 -> Deleted', () async {
      final a = api((r) async => http.Response('', 204));
      expect(await a.deleteNote('v1', 'n1', version: 2), isA<Deleted>());
      expect(requests.single.headers['If-Match'], '"2"');
      expect(requests.single.method, 'DELETE');
    });

    test('deleteNote without version sends no If-Match', () async {
      final a = api((r) async => http.Response('', 204));
      await a.deleteNote('v1', 'n1');
      expect(requests.single.headers.containsKey('If-Match'), isFalse);
    });

    test('deleteNote conflict -> Conflict', () async {
      final a = api((r) async => json({'error': 'version_conflict', 'current': noteJson(version: 9)}, 409));
      final res = await a.deleteNote('v1', 'n1', version: 2);
      expect(res, isA<Conflict>().having((c) => c.current.version, 'v', 9));
    });

    test('createNote path_taken', () async {
      final a = api((r) async => json({'error': 'path_taken'}, 409));
      await expectLater(a.createNote('v1', 'x.md'), throwsA(isA<PathTakenException>()));
    });

    test('history, tags, backlinks unwrap their envelopes', () async {
      final a = api((r) async {
        if (r.url.path.endsWith('/history')) {
          return json({
            'versions': [
              {'version': 2, 'updatedAt': 't', 'updatedBy': 'u'},
            ],
          }, 200);
        }
        if (r.url.path.endsWith('/tags')) {
          return json({
            'tags': [
              {'tag': 'a', 'count': 2},
            ],
          }, 200);
        }
        return json({
          'notes': [Map.of(noteJson())..remove('body')],
        }, 200);
      });
      expect((await a.history('v', 'n')).single.version, 2);
      expect((await a.tags('v')).single.count, 2);
      expect((await a.backlinks('v', 'n')).single.id, 'n1');
    });
  });

  group('search', () {
    test('q is encodeURIComponent-style: space %20, + %2B', () async {
      final a = api((r) async => json({'hits': <Object>[]}, 200));
      await a.search('v1', 'a b+c', limit: 5);
      final url = requests.single.url.toString();
      expect(url, 'https://api.test/api/vaults/v1/search?q=a%20b%2Bc&limit=5');
    });
    test('without limit', () async {
      final a = api((r) async => json({
            'hits': [
              {
                'note': Map.of(noteJson())..remove('body'),
                'snippet': 'hello',
                'highlights': [
                  [0, 5],
                ],
                'score': 1.5,
              },
            ],
          }, 200));
      final hits = await a.search('v1', 'hello');
      expect(requests.single.url.toString(), endsWith('/search?q=hello'));
      expect(hits.single.highlights.single, (0, 5));
    });
  });

  group('timeouts', () {
    const short = Duration(milliseconds: 50);

    HttpNotesApi timed(MockClient client, {Duration request = short, Duration upload = short}) =>
        HttpNotesApi(config, client, auth, requestTimeout: request, uploadTimeout: upload);

    test('a request that never answers times out as an ordinary error', () async {
      final a = timed(MockClient((r) => Completer<http.Response>().future));
      await expectLater(a.saveNote('v1', 'n1', 3, 'x'), throwsA(isA<TimeoutException>()));
    });

    test('a body that never finishes streaming times out', () async {
      final a = timed(MockClient.streaming((r, _) async {
        final body = StreamController<List<int>>()..add(utf8.encode('{"folders":'));
        return http.StreamedResponse(body.stream, 200, headers: {'content-type': 'application/json'});
      }));
      await expectLater(a.tree('v1'), throwsA(isA<TimeoutException>()));
    });

    test('the S3 upload uses its own (longer) timeout', () async {
      final a = timed(
        MockClient((r) async {
          if (r.url.host == 's3.test') {
            await Future<void>.delayed(const Duration(milliseconds: 150));
            return http.Response('', 204);
          }
          if (r.url.path.endsWith('/complete')) {
            return json({'id': 'f1', 'name': 'a', 'size': 1, 'contentType': 'x/y', 'status': 'ready', 'createdAt': 't', 'createdBy': 'u'}, 200);
          }
          return json({
            'file': {'id': 'f1', 'name': 'a', 'size': 1, 'contentType': 'x/y', 'status': 'pending', 'createdAt': 't', 'createdBy': 'u'},
            'upload': {'url': 'https://s3.test/b', 'fields': <String, String>{}},
          }, 201);
        }),
        request: const Duration(milliseconds: 100),
        upload: const Duration(seconds: 5),
      );
      expect((await a.uploadFile('v1', 'a', 'x/y', [1])).ready, isTrue);
    });

    test('an S3 upload that never answers times out', () async {
      final a = timed(MockClient((r) {
        if (r.url.host == 's3.test') return Completer<http.Response>().future;
        return Future.value(json({
          'file': {'id': 'f1', 'name': 'a', 'size': 1, 'contentType': 'x/y', 'status': 'pending', 'createdAt': 't', 'createdBy': 'u'},
          'upload': {'url': 'https://s3.test/b', 'fields': <String, String>{}},
        }, 201));
      }), request: const Duration(seconds: 5));
      await expectLater(a.uploadFile('v1', 'a', 'x/y', [1]), throwsA(isA<TimeoutException>()));
    });

    test('defaults: 30 s for API calls, 10 min for uploads', () {
      final a = HttpNotesApi(config, MockClient((r) async => http.Response('', 200)), auth);
      expect(a.requestTimeout, const Duration(seconds: 30));
      expect(a.uploadTimeout, const Duration(minutes: 10));
    });
  });

  group('files', () {
    final fileMeta = {
      'id': 'f1',
      'name': 'a.png',
      'size': 3,
      'contentType': 'image/png',
      'status': 'pending',
      'createdAt': 't',
      'createdBy': 'u',
    };

    test('upload: presign, multipart with fields first then file, complete', () async {
      final a = api((r) async {
        if (r.url.host == 's3.test') return http.Response('', 204);
        if (r.url.path.endsWith('/complete')) return json({...fileMeta, 'status': 'ready'}, 200);
        return json({
          'file': fileMeta,
          'upload': {
            'url': 'https://s3.test/bucket',
            'fields': {'key': 'k1', 'policy': 'p', 'x-amz-signature': 's'},
          },
        }, 201);
      });
      final f = await a.uploadFile('v1', 'a.png', 'image/png', [1, 2, 3]);
      expect(f.ready, isTrue);
      expect(requests, hasLength(3));

      final create = requests[0] as http.Request;
      expect(create.url.path, '/api/vaults/v1/files');
      expect(jsonDecode(create.body), {'name': 'a.png', 'size': 3, 'contentType': 'image/png'});

      final s3 = requests[1] as http.Request;
      expect(s3.method, 'POST');
      expect(s3.url.toString(), 'https://s3.test/bucket');
      expect(s3.headers.containsKey('Authorization'), isFalse);
      final body = latin1.decode(s3.bodyBytes);
      final order = ['name="key"', 'name="policy"', 'name="x-amz-signature"', 'name="file"']
          .map(body.indexOf)
          .toList();
      expect(order.every((i) => i >= 0), isTrue, reason: body);
      expect(order, orderedEquals([...order]..sort()));
      expect(body.toLowerCase(), contains('content-type: image/png'));

      expect(requests[2].url.path, '/api/vaults/v1/files/f1/complete');
      expect(requests[2].method, 'POST');
    });

    test('upload: S3 failure -> ApiException, no complete', () async {
      final a = api((r) async {
        if (r.url.host == 's3.test') return http.Response('denied', 403);
        return json({
          'file': fileMeta,
          'upload': {'url': 'https://s3.test/b', 'fields': <String, String>{}},
        }, 201);
      });
      await expectLater(a.uploadFile('v1', 'a.png', 'image/png', [1]), throwsA(isA<ApiException>()));
      expect(requests, hasLength(2));
    });

    test('upload: >maxFileBytes rejected before any request', () async {
      final a = api((r) async => http.Response('', 200));
      await expectLater(
        a.uploadFile('v1', 'big', 'application/octet-stream', _FakeLengthList(maxFileBytes + 1)),
        throwsA(isA<ApiException>().having((e) => e.status, 's', 413).having((e) => e.code, 'c', 'too_large')),
      );
      expect(requests, isEmpty);
    });

    test('upload: 0 bytes rejected before any request', () async {
      final a = api((r) async => http.Response('', 200));
      await expectLater(a.uploadFile('v1', 'e', 'text/plain', const []), throwsA(isA<ApiException>()));
      expect(requests, isEmpty);
    });

    test('fileUrl with download flag', () async {
      final a = api((r) async => json({'url': 'https://s3.test/get?sig=1', 'expiresAt': 't'}, 200));
      final u = await a.fileUrl('v1', 'f1', download: true);
      expect(u.toString(), 'https://s3.test/get?sig=1');
      expect(requests.single.url.toString(), 'https://api.test/api/vaults/v1/files/f1/url?download=1');
    });

    test('listFiles', () async {
      final a = api((r) async => json({
            'files': [fileMeta],
          }, 200));
      expect((await a.listFiles('v1')).single.name, 'a.png');
    });
  });

  group('members', () {
    test('invite / changeRole / remove encode the memberKey', () async {
      final m = {'memberKey': 'invite:a@b.c', 'email': 'a@b.c', 'role': 'editor', 'status': 'invited'};
      final a = api((r) async => r.method == 'DELETE' ? http.Response('', 204) : json(m, 200));
      await a.invite('v1', 'a@b.c', Role.editor);
      expect(jsonDecode((requests[0] as http.Request).body), {'email': 'a@b.c', 'role': 'editor'});
      await a.changeRole('v1', 'invite:a@b.c', Role.viewer);
      expect(requests[1].url.toString(), 'https://api.test/api/vaults/v1/members/invite%3Aa%40b.c');
      expect(requests[1].method, 'PATCH');
      await a.removeMember('v1', 'invite:a@b.c');
      expect(requests[2].method, 'DELETE');
    });
  });
}

/// A `List<int>` that reports a huge length without allocating it.
class _FakeLengthList extends ListBase<int> {
  _FakeLengthList(this._length);
  final int _length;
  @override
  int get length => _length;
  @override
  set length(int _) => throw UnsupportedError('fixed');
  @override
  int operator [](int i) => 0;
  @override
  void operator []=(int i, int v) => throw UnsupportedError('fixed');
}

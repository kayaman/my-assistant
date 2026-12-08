import 'dart:io';
import 'dart:math';

import 'package:flutter_test/flutter_test.dart';
import 'package:notes_app/auth/pkce.dart';
import 'package:notes_app/auth/token_store.dart';
import 'package:notes_app/auth/tokens.dart';

import 'helpers.dart';

void main() {
  group('PKCE', () {
    test('S256 challenge matches RFC 7636 Appendix B', () {
      expect(codeChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'), 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
    });

    test('verifier is 43..128 url-safe chars and random', () {
      final a = codeVerifier(Random.secure());
      final b = codeVerifier(Random.secure());
      expect(a.length, inInclusiveRange(43, 128));
      expect(RegExp(r'^[A-Za-z0-9\-._~]+$').hasMatch(a), isTrue);
      expect(a, isNot(b));
    });

    test('state is url-safe', () {
      expect(RegExp(r'^[A-Za-z0-9\-_]{20,}$').hasMatch(randomState(Random.secure())), isTrue);
    });
  });

  group('id token claims', () {
    test('name and email from payload', () {
      final c = IdClaims.parse(fakeJwt({'email': 'a@b.c', 'name': 'Ana B', 'sub': 'x'}));
      expect(c.email, 'a@b.c');
      expect(c.name, 'Ana B');
    });
    test('unicode name, unpadded base64url', () {
      final c = IdClaims.parse(fakeJwt({'email': 'j@x.y', 'name': 'João Ü'}));
      expect(c.name, 'João Ü');
    });
    test('falls back to given/family name, then email', () {
      expect(IdClaims.parse(fakeJwt({'email': 'e@x', 'given_name': 'G', 'family_name': 'F'})).name, 'G F');
      expect(IdClaims.parse(fakeJwt({'email': 'e@x'})).name, 'e@x');
    });
    test('garbage token -> empty claims', () {
      final c = IdClaims.parse('not-a-jwt');
      expect(c.email, '');
      expect(c.name, '');
    });
  });

  group('Tokens', () {
    test('from token endpoint response, JSON round trip', () {
      final now = DateTime.utc(2026, 1, 1);
      final t = Tokens.fromTokenResponse(
          {'access_token': 'a', 'id_token': 'i', 'refresh_token': 'r', 'expires_in': 3600}, now);
      expect(t.expiresAt, now.add(const Duration(hours: 1)));
      final back = Tokens.fromJson(t.toJson());
      expect(back.refreshToken, 'r');
      expect(back.expiresAt, t.expiresAt);
    });
  });

  group('FileTokenStore', () {
    late Directory dir;
    setUp(() async => dir = await Directory.systemTemp.createTemp('tok'));
    tearDown(() => dir.delete(recursive: true));

    test('round trip, mode 0600, clear', () async {
      final store = FileTokenStore(() async => dir);
      expect(await store.read(), isNull);
      final t = Tokens(accessToken: 'a', refreshToken: 'r', idToken: 'i', expiresAt: DateTime.utc(2026));
      await store.write(t);
      expect((await store.read())!.accessToken, 'a');
      final f = File('${dir.path}/${FileTokenStore.fileName}');
      if (!Platform.isWindows) expect(f.statSync().mode & 0x1ff, 0x180);
      await store.clear();
      expect(await store.read(), isNull);
      expect(f.existsSync(), isFalse);
    });

    test('corrupt file reads as null', () async {
      File('${dir.path}/${FileTokenStore.fileName}').writeAsStringSync('{nope');
      expect(await FileTokenStore(() async => dir).read(), isNull);
    });
  });
}

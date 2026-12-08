import 'dart:convert';

import 'package:notes_app/auth/token_store.dart';
import 'package:notes_app/auth/tokens.dart';

String _b64(Object o) => base64Url.encode(utf8.encode(jsonEncode(o))).replaceAll('=', '');

/// An unsigned JWT-shaped string carrying [claims]; the client never verifies signatures.
String fakeJwt(Map<String, Object?> claims) => '${_b64({'alg': 'RS256'})}.${_b64(claims)}.sig';

class MemoryTokenStore implements TokenStore {
  Tokens? tokens;
  @override
  Future<Tokens?> read() async => tokens;
  @override
  Future<void> write(Tokens t) async => tokens = t;
  @override
  Future<void> clear() async => tokens = null;
}

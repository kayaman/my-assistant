// PKCE (RFC 7636) helpers for the public-client authorization code flow.
import 'dart:convert';
import 'dart:math';

import 'package:crypto/crypto.dart';

String _b64url(List<int> bytes) => base64Url.encode(bytes).replaceAll('=', '');

List<int> _randomBytes(Random random, int n) => [for (var i = 0; i < n; i++) random.nextInt(256)];

/// 32 random bytes, base64url without padding: 43 chars from the unreserved set.
String codeVerifier(Random random) => _b64url(_randomBytes(random, 32));

/// BASE64URL(SHA256(ASCII(verifier))), the S256 method.
String codeChallenge(String verifier) => _b64url(sha256.convert(ascii.encode(verifier)).bytes);

/// Opaque anti-CSRF value echoed back on the redirect.
String randomState(Random random) => _b64url(_randomBytes(random, 24));

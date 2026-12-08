// Dart port of web/src/safeHref.ts.

const _allowed = {'http', 'https', 'mailto'};
final _control = RegExp(r'[\x00-\x1f\x7f]');

/// The URL a markdown link may open, or null when it must not be clickable.
///
/// Only http:, https: and mailto: pass. Anything with whitespace or control characters at
/// the edges, or control characters inside, is rejected outright rather than normalised.
/// Relative links resolve against [base]; without one (the app has no page origin) they
/// are rejected.
String? safeHref(String raw, {String? base}) {
  if (raw.isEmpty || raw.trim() != raw || _control.hasMatch(raw)) return null;
  Uri url;
  try {
    url = Uri.parse(raw);
    if (!url.hasScheme) {
      if (base == null) return null;
      url = Uri.parse(base).resolveUri(url);
    }
  } on FormatException {
    return null;
  }
  if (!_allowed.contains(url.scheme.toLowerCase())) return null;
  // Match WHATWG URL serialisation: an http(s) URL with an empty path gets '/'.
  if (url.scheme != 'mailto' && url.hasAuthority && url.path.isEmpty) url = url.replace(path: '/');
  return url.toString();
}

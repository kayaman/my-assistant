import 'dart:async';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:notes_app/api/api.dart';
import 'package:notes_app/auth/oauth.dart' show AuthException;
import 'package:notes_app/core/paths.dart';
import 'package:notes_app/offline/attachment_sync.dart' show DownloadFailed;
import 'package:notes_app/workspace/error_text.dart';

void main() {
  group('friendlyError', () {
    test('network failures say to check the connection', () {
      for (final e in [
        const SocketException('Connection refused'),
        TimeoutException('slow'),
        http.ClientException('Failed host lookup: api.example'),
      ]) {
        final text = friendlyError(e);
        expect(text, contains('connection'), reason: '$e');
        expect(text, contains('Try again'), reason: '$e');
      }
    });

    test('API errors map to plain sentences', () {
      expect(friendlyError(PathTakenException(409, 'path_taken')), contains('name is taken'));
      expect(friendlyError(ForbiddenException(403, 'forbidden')), contains('permission'));
      expect(friendlyError(NotFoundException(404, 'folder_not_found')), contains('folder no longer exists'));
      expect(friendlyError(NotFoundException(404, 'not_found')), contains('no longer exists'));
      expect(friendlyError(UnauthorizedException()), contains('Sign in again'));
      expect(friendlyError(AccountDeletedException()), contains('deleted'));
      expect(friendlyError(ApiException(503, 'busy')), contains('busy'));
      expect(friendlyError(ApiException(413, 'too_large')), contains('too large'));
      expect(friendlyError(ApiException(413, 'import_too_large')), contains('too large'));
      expect(friendlyError(ApiException(409, 'folder_not_empty')), contains('isn’t empty'));
      expect(friendlyError(ApiException(400, 'too_many_pins')), contains('pin'));
      expect(friendlyError(ApiException(409, 'job_running')), contains('already running'));
      expect(friendlyError(ApiException(500, 'internal')), contains('server'));
      expect(friendlyError(ApiException(502, 'Bad Gateway')), contains('Try again'));
      expect(friendlyError(ApiException(400, 'invalid_path')), contains('name'));
    });

    test('anything else is a generic sentence that offers Try again', () {
      expect(friendlyError(StateError('Bad state: x')), 'Something went wrong. Try again.');
      expect(friendlyError(const FormatException('Unexpected character')), contains('Try again'));
      expect(friendlyError(const InvalidPathException()), contains('name'));
      expect(friendlyError(const AuthException('Sign-in was cancelled.')), 'Sign-in was cancelled.');
      expect(friendlyError(const DownloadFailed(403)), contains('download'));
    });

    test('never contains raw exception text', () {
      final cases = <Object>[
        const SocketException('Connection refused', osError: OSError('errno 111')),
        ApiException(418, 'teapot_code'),
        ApiException(400, 'weird_code'),
        StateError('Bad state: internal detail'),
        Exception('Exception: internal detail'),
        const FormatException('Unexpected character at 3'),
      ];
      for (final e in cases) {
        final text = friendlyError(e);
        for (final raw in ['Exception', 'errno', 'teapot', 'weird_code', 'internal detail', 'Bad state', 'Unexpected character']) {
          expect(text, isNot(contains(raw)), reason: '$e -> $text');
        }
        expect(text, isNot(contains('Retry')));
      }
    });

    test('couldnt puts what failed in front', () {
      expect(couldnt('create the note', const SocketException('x')),
          startsWith('Couldn’t create the note. '));
    });
  });
}

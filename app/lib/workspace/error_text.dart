// M13: what went wrong, in plain words. Raw exception text (status codes, error codes,
// socket messages) is never shown to people: every message says what happened and what
// to do, and offers "Try again" where trying again can help.
import 'dart:async';
import 'dart:io';

import 'package:http/http.dart' as http;

import '../api/api.dart';
import '../auth/oauth.dart' show AuthException;
import '../core/paths.dart' show InvalidPathException;
import '../offline/attachment_sync.dart' show DownloadFailed;

const _generic = 'Something went wrong. Try again.';
const _network = 'The server can’t be reached. Check your connection. Try again when you are back online.';

/// A plain sentence for [e]: what happened and what to do.
String friendlyError(Object e) {
  if (e is IOException || e is TimeoutException || e is http.ClientException) return _network;
  // Our own sign-in messages are written for people already.
  if (e is AuthException) return e.message;
  if (e is InvalidPathException) return 'That isn’t a valid name. Choose another name.';
  if (e is DownloadFailed) return 'The download didn’t start. Try again.';
  if (e is AccountDeletedException) return 'This account was deleted. Sign in with another account.';
  if (e is UnauthorizedException) return 'You were signed out. Sign in again.';
  if (e is ForbiddenException) return 'You don’t have permission to do that in this library.';
  if (e is PathTakenException) return 'That name is taken. Choose another name.';
  if (e is NotFoundException) {
    return switch (e.code) {
      'folder_not_found' => 'That folder no longer exists. It may have been moved or deleted.',
      _ => 'It no longer exists. It may have been deleted on another device.',
    };
  }
  if (e is ApiException) return _apiError(e);
  return _generic;
}

String _apiError(ApiException e) {
  switch (e.code) {
    case 'busy':
      return 'The library is busy right now. Try again in a moment.';
    case 'too_large':
      return 'That file is too large to upload.';
    case 'import_too_large':
      return 'That archive is too large to import.';
    case 'folder_not_empty':
      return 'That folder isn’t empty. Move or delete what is in it first.';
    case 'too_many_pins':
      return 'You have pinned as many notes as you can. Unpin one first.';
    case 'job_running':
      return 'Another move or import is already running in this library. Try again when it has finished.';
    case 'invalid_path' || 'invalid_name':
      return 'That isn’t a valid name. Choose another name.';
    case 'upload_failed' || 'upload_missing':
      return 'The upload didn’t finish. Try again.';
    case 'version_conflict':
      return 'This changed meanwhile on another device. Try again.';
  }
  if (e.status == 413) return 'That is too large.';
  if (e.status == 429) return 'Too many requests right now. Try again in a moment.';
  if (e.status >= 500) return 'The server had a problem. Try again in a moment.';
  return _generic;
}

/// "Couldn’t [what]." and the friendly sentence, for toasts and error lines.
String couldnt(String what, Object e) => 'Couldn’t $what. ${friendlyError(e)}';

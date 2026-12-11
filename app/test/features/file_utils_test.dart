// Attachment helpers and the folder menu's "Upload here…" and "Take a photo…"
// (features/files/file_utils.dart): uploads go into a folder, Files/ when there is none, and a
// missing folder is created.
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:notes_app/api/api.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/features/files/file_utils.dart';
import 'package:notes_app/providers.dart';

import 'helpers.dart';

FileMeta stored(String name, String folder) => FileMeta(
    id: 'f9', name: name, folder: folder, size: 3, contentType: 'image/jpeg', status: 'ready', createdAt: '', createdBy: '');

void main() {
  late MockApi api;

  setUpAll(registerFallbacks);
  setUp(() => api = MockApi());

  ProviderContainer container(PickedFile? picked, {PickedFile? photo}) {
    final c = ProviderContainer(overrides: [
      apiProvider.overrideWithValue(api),
      pickFileProvider.overrideWithValue(() async => picked),
      takePhotoProvider.overrideWithValue(() async => photo),
    ]);
    addTearDown(c.dispose);
    return c;
  }

  final pic = PickedFile(name: 'pic.jpg', size: 3, read: () => Stream.value([1, 2, 3]));

  test('helpers', () {
    expect(formatBytes(512), '512 B');
    expect(formatBytes(2048), '2.0 KB');
    expect(formatBytes(maxFileBytes), '200 MB');
    expect(contentTypeFor('a.PNG'), 'image/png');
    expect(contentTypeFor('notes.weird'), 'application/octet-stream');
    expect(contentTypeFor('.env'), 'application/octet-stream');
    expect(cleanFileName('a/b[1]|#.png'), 'a-b-1---.png');
    expect(checkFileSize(maxFileBytes), isNull);
    expect(checkFileSize(maxFileBytes + 1), contains('up to 200 MB'));
    expect(checkFileSize(0), 'That file is empty.');
  });

  group('photoName', () {
    final at = DateTime(2026, 12, 11, 15, 4, 5);

    test('a .jpg whose name is already clean (no characters the folder tree refuses)', () {
      final name = photoName(at);
      expect(name, endsWith('.jpg'));
      expect(cleanFileName(name), name);
      expect(contentTypeFor(name), 'image/jpeg');
    });

    test('the date and time it was taken, with dots in the time (no colons: Windows)', () {
      expect(photoName(at), 'Photo 2026-12-11 15.04.05.jpg');
    });

    test('two photos a second apart get different names; the same moment the same name', () {
      expect(photoName(at), isNot(photoName(at.add(const Duration(seconds: 1)))));
      expect(photoName(at), photoName(DateTime(2026, 12, 11, 15, 4, 5)));
    });
  });

  group('Take a photo', () {
    final shot = PickedFile(name: 'Photo.jpg', size: 3, read: () => Stream.value([1, 2, 3]));

    test('the camera’s picture uploads into the folder', () async {
      when(() => api.uploadFile('v1', 'Photo.jpg', 'image/jpeg', 3, any(), folder: 'Trip'))
          .thenAnswer((_) async => stored('Photo.jpg', 'Trip'));
      final c = container(null, photo: shot);
      expect(await pickAndUpload(c, 'v1', 'Trip', camera: true), 'Uploaded “Photo.jpg” to Trip.');
    });

    test('the camera closed without a picture: nothing to say, nothing sent', () async {
      expect(await pickAndUpload(container(pic), 'v1', 'Trip', camera: true), isNull);
      verifyNever(() => api.uploadFile(any(), any(), any(), any(), any(), folder: any(named: 'folder')));
    });

    test('a camera that won’t open says so', () async {
      final c = ProviderContainer(overrides: [
        apiProvider.overrideWithValue(api),
        takePhotoProvider.overrideWithValue(() async => throw Exception('no camera')),
      ]);
      addTearDown(c.dispose);
      expect(await pickAndUpload(c, 'v1', 'Trip', camera: true), contains('open the camera'));
    });
  });

  group('pickAndUpload', () {
    test('uploads into the folder, with a content type from the extension', () async {
      when(() => api.uploadFile('v1', 'pic.jpg', 'image/jpeg', 3, any(), folder: 'Trip'))
          .thenAnswer((_) async => stored('pic.jpg', 'Trip'));
      expect(await pickAndUpload(container(pic), 'v1', 'Trip'), 'Uploaded “pic.jpg” to Trip.');
      verifyNever(() => api.createFolder(any(), any()));
    });

    test('no folder: into Files/, created first when missing', () async {
      var made = false;
      when(() => api.createFolder('v1', 'Files')).thenAnswer((_) async {
        made = true;
        return 'Files';
      });
      when(() => api.uploadFile('v1', 'pic.jpg', 'image/jpeg', 3, any(), folder: 'Files')).thenAnswer((_) async {
        if (!made) throw NotFoundException(404, 'folder_not_found');
        return stored('pic.jpg', 'Files');
      });
      expect(await pickAndUpload(container(pic), 'v1', ''), 'Uploaded “pic.jpg” to Files.');
      verify(() => api.createFolder('v1', 'Files')).called(1);
      verify(() => api.uploadFile('v1', 'pic.jpg', 'image/jpeg', 3, any(), folder: 'Files')).called(2);
      verifyNever(() => api.uploadFile(any(), any(), any(), any(), any(), folder: ''));
    });

    test('a file over 200 MB is refused before any request', () async {
      final huge = PickedFile(name: 'huge.mov', size: maxFileBytes + 1, read: () => throw StateError('read'));
      expect(await pickAndUpload(container(huge), 'v1', 'Trip'), contains('up to 200 MB'));
      verifyNever(() => api.uploadFile(any(), any(), any(), any(), any(), folder: any(named: 'folder')));
    });

    test('a name taken in the folder, and a cancelled picker', () async {
      when(() => api.uploadFile(any(), any(), any(), any(), any(), folder: any(named: 'folder')))
          .thenThrow(PathTakenException(409, 'path_taken'));
      expect(await pickAndUpload(container(pic), 'v1', 'Trip'), 'Trip already has a file named “pic.jpg”.');
      expect(await pickAndUpload(container(null), 'v1', 'Trip'), isNull);
    });
  });
}

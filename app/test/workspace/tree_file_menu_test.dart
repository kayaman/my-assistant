// An attachment row's menu in the tree (web/src/files/fileMenu.ts, plus Copy embed): the
// menu itself (roles, offline, long press), then the actions through the workspace.
import 'package:flutter/gestures.dart' show kLongPressTimeout;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:notes_app/api/api.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/core/tree.dart';
import 'package:notes_app/features/download/file_saver.dart';
import 'package:notes_app/features/files/attachment_open.dart';
import 'package:notes_app/offline/attachment_sync.dart';
import 'package:notes_app/providers.dart';
import 'package:notes_app/workspace/note_tree.dart';
import 'package:notes_app/workspace/trail/trail_state.dart' show rowMenuButtonsProvider;
import 'package:notes_app/workspace/workspace_screen.dart';

class MockApi extends Mock implements NotesApi {}

const pic = TreeFile(id: 'f1', name: 'pic.png', folder: 'Trip', size: 10, contentType: 'image/png');
const twin = TreeFile(id: 'f2', name: 'pic.png', folder: 'Work', size: 10, contentType: 'image/png');
const doc = TreeFile(id: 'f3', name: 'doc.pdf', folder: 'Trip', size: 10, contentType: 'application/pdf');

FileMeta metaOf(TreeFile f, {String? name, String? folder}) => FileMeta(
    id: f.id,
    name: name ?? f.name,
    folder: folder ?? f.folder,
    size: f.size,
    contentType: f.contentType,
    status: 'ready',
    createdAt: '',
    createdBy: '');

void main() {
  group('the menu', () {
    final picked = <(String, FileAction)>[];
    setUp(picked.clear);

    Future<void> pump(
      WidgetTester tester, {
      bool canEdit = true,
      bool online = true,
      bool menuButtons = true,
      AttachmentState? attachments,
    }) async {
      tester.view.physicalSize = const Size(600, 1200);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(tester.view.reset);
      await tester.pumpWidget(MaterialApp(
        home: Scaffold(
          body: NoteTreeView(
            nodes: buildTree(const ['Trip'], const [], files: const [pic]),
            selectedId: null,
            canEdit: canEdit,
            online: online,
            expandAll: true,
            menuButtons: menuButtons,
            attachments: attachments,
            onOpen: (_) {},
            onNewNote: (_) {},
            onNewFolder: (_) {},
            onDeleteFolder: (_) {},
            onDownloadFolder: (_) {},
            onDrop: (_, _) {},
            onFileAction: (f, a) => picked.add((f.id, a)),
            noteMenu: (_) => const SizedBox(),
          ),
        ),
      ));
      await tester.pumpAndSettle();
    }

    Future<void> openMenu(WidgetTester tester) async {
      await tester.tap(find.byTooltip('Actions for pic.png'));
      await tester.pumpAndSettle();
    }

    PopupMenuItem<FileAction> item(WidgetTester tester, String text) => tester.widget<PopupMenuItem<FileAction>>(
        find.ancestor(of: find.textContaining(text), matching: find.byType(PopupMenuItem<FileAction>)));

    testWidgets('editors: open, download, share, copy embed, move and trash; each reaches the workspace',
        (tester) async {
      await pump(tester);
      await openMenu(tester);
      final labels = tester
          .widgetList<PopupMenuItem<FileAction>>(find.byType(PopupMenuItem<FileAction>))
          .map((i) => i.value)
          .toList();
      expect(labels, FileAction.values);
      for (final (text, action) in [
        ('Open', FileAction.open),
        ('Download', FileAction.download),
        ('Share…', FileAction.share),
        ('Copy embed', FileAction.copyEmbed),
        ('Move to folder…', FileAction.move),
        ('Move to trash', FileAction.trash),
      ]) {
        if (find.byType(PopupMenuItem<FileAction>).evaluate().isEmpty) await openMenu(tester);
        await tester.tap(find.text(text));
        await tester.pumpAndSettle();
        expect(picked.last, ('f1', action));
      }
    });

    testWidgets('viewers: no move or trash', (tester) async {
      await pump(tester, canEdit: false);
      await openMenu(tester);
      expect(find.text('Copy embed'), findsOneWidget);
      expect(find.textContaining('Move to folder'), findsNothing);
      expect(find.textContaining('Move to trash'), findsNothing);
    });

    testWidgets('offline: a file not kept here only copies its embed; a kept one opens too', (tester) async {
      await pump(tester, online: false);
      await openMenu(tester);
      for (final t in ['Open', 'Download', 'Share…', 'Move to folder…', 'Move to trash']) {
        expect(item(tester, t).enabled, isFalse, reason: t);
      }
      expect(item(tester, 'Copy embed').enabled, isTrue);
      expect(find.text('Open ($onlineOnlyHint)'), findsOneWidget);
      await tester.tapAt(Offset.zero);
      await tester.pumpAndSettle();

      await pump(tester, online: false, attachments: const AttachmentState(held: {'f1': '/local/f1'}));
      await openMenu(tester);
      expect(item(tester, 'Open').enabled, isTrue);
      expect(item(tester, 'Share…').enabled, isTrue);
      expect(item(tester, 'Move to trash').enabled, isFalse);
    });

    testWidgets('touch: no menu button; a long press that doesn’t move opens the menu', (tester) async {
      await pump(tester, menuButtons: false);
      expect(find.byTooltip('Actions for pic.png'), findsNothing);
      final g = await tester.startGesture(tester.getCenter(find.byKey(const ValueKey('file:f1'))));
      await tester.pump(kLongPressTimeout + const Duration(milliseconds: 100));
      await g.up();
      await tester.pumpAndSettle();
      await tester.tap(find.text('Copy embed'));
      await tester.pumpAndSettle();
      expect(picked, [('f1', FileAction.copyEmbed)]);
    });
  });

  group('the actions', () {
    late MockApi api;
    late List<({String? path, Uint8List? bytes, String name})> shared;
    const editorVault = VaultSummary(id: 'v1', name: 'Work', role: Role.editor);

    setUp(() {
      api = MockApi();
      shared = [];
      when(() => api.tree('v1')).thenAnswer((_) async => const Tree(
            folders: ['Trip', 'Work', 'Trip/Day'],
            notes: [],
            files: [pic, twin, doc],
            filesListed: true,
          ));
      when(() => api.listFiles('v1')).thenAnswer((_) async => [metaOf(pic), metaOf(twin), metaOf(doc)]);
    });

    Future<void> pump(WidgetTester tester, {List<String> expand = const ['Trip', 'Work']}) async {
      tester.view.physicalSize = const Size(1400, 900);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(tester.view.reset);
      await tester.pumpWidget(ProviderScope(
        overrides: [
          apiProvider.overrideWithValue(api),
          rowMenuButtonsProvider.overrideWithValue(true),
          fetchBytesProvider.overrideWithValue((u) async => Uint8List.fromList([7, 7])),
          shareAttachmentProvider.overrideWithValue(
              ({path, bytes, required name, required contentType}) async => shared.add((path: path, bytes: bytes, name: name))),
        ],
        retry: (_, _) => null,
        child: const MaterialApp(home: WorkspaceScreen(vault: editorVault)),
      ));
      await tester.pumpAndSettle();
      for (final folder in expand) {
        await tester.tap(find.byKey(ValueKey('folder-row:$folder')));
        await tester.pumpAndSettle();
      }
    }

    Future<void> pick(WidgetTester tester, TreeFile f, String label) async {
      await tester.tap(find.byKey(ValueKey('file-menu:${f.id}')));
      await tester.pumpAndSettle();
      await tester.tap(find.text(label));
      await tester.pumpAndSettle();
    }

    testWidgets('copy embed: the name, or the path when another folder has that name', (tester) async {
      final clips = <String>[];
      tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform, (call) async {
        if (call.method == 'Clipboard.setData') clips.add((call.arguments as Map)['text'] as String);
        return null;
      });
      await pump(tester);
      await pick(tester, doc, 'Copy embed');
      await pick(tester, pic, 'Copy embed');
      expect(clips, ['![[doc.pdf]]', '![[Trip/pic.png]]']);
      expect(find.text('Copied ![[doc.pdf]]'), findsOneWidget); // the next one waits its turn
    });

    testWidgets('move to folder…: every folder but the vault root and its own', (tester) async {
      when(() => api.moveFile('v1', 'f3', 'Trip/Day')).thenAnswer((_) async => metaOf(doc, folder: 'Trip/Day'));
      await pump(tester);
      await pick(tester, doc, 'Move to folder…');
      expect(find.byKey(const ValueKey('pick-folder:')), findsNothing);
      expect(find.byKey(const ValueKey('pick-folder:Trip')), findsNothing);
      expect(find.byKey(const ValueKey('pick-folder:Work')), findsOneWidget);
      await tester.tap(find.byKey(const ValueKey('pick-folder:Trip/Day')));
      await tester.pumpAndSettle();
      verify(() => api.moveFile('v1', 'f3', 'Trip/Day')).called(1);
      expect(find.text('Moved “doc.pdf” to Trip/Day.'), findsOneWidget);
    });

    testWidgets('move to folder…: with no other folder it says so instead of an empty list', (tester) async {
      when(() => api.tree('v1')).thenAnswer(
          (_) async => const Tree(folders: ['Trip'], notes: [], files: [doc], filesListed: true));
      await pump(tester, expand: const ['Trip']);
      await pick(tester, doc, 'Move to folder…');
      expect(find.byType(SimpleDialog), findsNothing);
      expect(find.text('There is no other folder to move “doc.pdf” to.'), findsOneWidget);
    });

    testWidgets('move to trash; Undo restores it', (tester) async {
      when(() => api.deleteFile('v1', 'f3')).thenAnswer((_) async {});
      when(() => api.restoreFile('v1', 'f3')).thenAnswer((_) async => metaOf(doc));
      await pump(tester);
      await pick(tester, doc, 'Move to trash');
      verify(() => api.deleteFile('v1', 'f3')).called(1);
      expect(find.text('Moved “doc.pdf” to the trash.'), findsOneWidget);
      await tester.tap(find.text('Undo'));
      await tester.pumpAndSettle();
      verify(() => api.restoreFile('v1', 'f3')).called(1);
    });

    testWidgets('share: the file’s bytes go to the share sheet under its name', (tester) async {
      when(() => api.fileUrl('v1', 'f3', download: any(named: 'download')))
          .thenAnswer((_) async => Uri.parse('https://s3/f3'));
      await pump(tester);
      await pick(tester, doc, 'Share…');
      expect(shared.single.name, 'doc.pdf');
      expect(shared.single.bytes, [7, 7]);
      expect(shared.single.path, isNull);
    });
  });
}

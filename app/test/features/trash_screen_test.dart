import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/features/trash/trash_screen.dart';

import 'helpers.dart';

const info = TrashInfo(deletedAt: '2026-12-01T10:00:00Z', deletedBy: 'u1', expiresAt: '2026-12-31T10:00:00Z');
const pdf = FileMeta(
  id: 'f1',
  name: 'r.pdf',
  size: 2048,
  contentType: 'application/pdf',
  status: 'ready',
  createdAt: '',
  createdBy: '',
);

void main() {
  late MockApi api;
  setUpAll(registerFallbacks);
  setUp(() {
    api = MockApi();
    when(() => api.trash('v1')).thenAnswer((_) async => Trash(
          notes: [TrashedNote(meta('n1', title: 'Old', path: 'A/Old.md'), info)],
          files: const [TrashedFile(pdf, info)],
        ));
  });

  Future<void> pump(WidgetTester tester, VaultSummary vault) async {
    await pumpScreen(tester, api, TrashScreen(vault: vault));
    await tester.pumpAndSettle();
  }

  testWidgets('lists trashed notes and files with dates', (tester) async {
    await pump(tester, editorVault);
    expect(find.text('Old'), findsOneWidget);
    expect(find.textContaining('A/Old.md'), findsOneWidget);
    expect(find.textContaining('Deleted 1 Dec 2026'), findsNWidgets(2));
    expect(find.text('r.pdf'), findsOneWidget);
  });

  testWidgets('viewer sees the trash read-only', (tester) async {
    await pump(tester, viewerVault);
    expect(find.text('Old'), findsOneWidget);
    expect(find.text('Empty trash'), findsNothing);
    expect(find.byType(PopupMenuButton<Object?>), findsNothing);
    expect(find.byTooltip('Actions for Old'), findsNothing);
  });

  testWidgets('restore a note; a renamed restore says where it went', (tester) async {
    when(() => api.restoreNote('v1', 'n1'))
        .thenAnswer((_) async => meta('n1', title: 'Old (restored)', path: 'A/Old (restored).md'));
    await pump(tester, editorVault);
    await tester.tap(find.byTooltip('Actions for Old'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Restore'));
    await tester.pumpAndSettle();
    verify(() => api.restoreNote('v1', 'n1')).called(1);
    expect(find.text('Restored as “A/Old (restored).md”.'), findsOneWidget);
    verify(() => api.trash('v1')).called(2); // reloaded
  });

  testWidgets('delete forever asks first', (tester) async {
    when(() => api.purgeFile('v1', 'f1')).thenAnswer((_) async {});
    await pump(tester, editorVault);
    await tester.tap(find.byTooltip('Actions for r.pdf'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Delete forever'));
    await tester.pumpAndSettle();
    expect(find.text('Delete forever?'), findsOneWidget);
    await tester.tap(find.widgetWithText(FilledButton, 'Delete forever'));
    await tester.pumpAndSettle();
    verify(() => api.purgeFile('v1', 'f1')).called(1);
  });

  testWidgets('empty trash asks, then empties', (tester) async {
    when(() => api.emptyTrash('v1')).thenAnswer((_) async {});
    await pump(tester, editorVault);
    await tester.tap(find.text('Empty trash'));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, 'Empty trash'));
    await tester.pumpAndSettle();
    verify(() => api.emptyTrash('v1')).called(1);
  });

  testWidgets('an empty trash says so', (tester) async {
    when(() => api.trash('v1')).thenAnswer((_) async => const Trash(notes: [], files: []));
    await pump(tester, editorVault);
    expect(find.textContaining('The trash is empty.'), findsOneWidget);
  });
}

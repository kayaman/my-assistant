import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:notes_app/api/api.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/features/prompts/prompt_library.dart';
import 'package:notes_app/providers.dart';
import 'package:notes_app/workspace/note_preview.dart';

class MockApi extends Mock implements NotesApi {}

const vault = VaultSummary(id: 'v1', name: 'Work', role: Role.editor);

FileMeta file(String id, String name, String type, {String status = 'ready'}) => FileMeta(
      id: id,
      name: name,
      size: 10,
      contentType: type,
      status: status,
      createdAt: '',
      createdBy: '',
    );

Future<List<String>> pumpPreview(WidgetTester tester, String body, MockApi api, {String folder = ''}) async {
  final tapped = <String>[];
  await tester.pumpWidget(ProviderScope(
    overrides: [apiProvider.overrideWithValue(api)],
    retry: (_, _) => null,
    child: MaterialApp(
      home: Scaffold(
        body: NotePreview(
          vault: vault,
          noteFolder: folder,
          body: body,
          isResolved: (raw) => raw.startsWith('Known'),
          onWikilink: tapped.add,
        ),
      ),
    ),
  ));
  await tester.pumpAndSettle();
  return tapped;
}

Future<void> unmount(WidgetTester tester) async {
  await tester.pumpWidget(const SizedBox());
  await tester.pump(const Duration(seconds: 1));
}

void main() {
  late MockApi api;
  setUp(() {
    api = MockApi();
    when(() => api.listFiles('v1')).thenAnswer((_) async => [
          file('f1', 'Report.PDF', 'application/pdf'),
          file('f2', 'pending.png', 'image/png', status: 'pending'),
        ]);
  });

  testWidgets('wikilinks render alias or target and report the raw link on tap', (tester) async {
    final tapped = await pumpPreview(tester, 'A [[Known#Top|alias]] and [[Other]].', api);
    expect(find.text('alias'), findsOneWidget);
    expect(find.text('Other'), findsOneWidget);
    await tester.tap(find.text('alias'));
    await tester.tap(find.text('Other'));
    expect(tapped, ['Known#Top|alias', 'Other']);
    await unmount(tester);
  });

  testWidgets('wikilinks inside code are left as text', (tester) async {
    await pumpPreview(tester, 'Use `[[Known]]` here.\n\n```\n[[Other]]\n```\n', api);
    expect(find.byKey(const ValueKey('wikilink:Known')), findsNothing);
    expect(find.byKey(const ValueKey('wikilink:Other')), findsNothing);
    await unmount(tester);
  });

  testWidgets('embeds resolve files by name case-insensitively', (tester) async {
    await pumpPreview(tester, '![[report.pdf]]\n\n![[pending.png]]\n\n![[missing.png]]', api);
    expect(find.widgetWithText(ActionChip, 'Report.PDF'), findsOneWidget);
    expect(find.byTooltip('“pending.png” hasn’t finished uploading'), findsOneWidget);
    expect(find.byTooltip('No attachment named “missing.png”'), findsOneWidget);
    await unmount(tester);
  });

  Iterable<String> networkUrls(WidgetTester tester) => tester
      .widgetList<Image>(find.byType(Image))
      .map((i) => i.image)
      .whereType<NetworkImage>()
      .map((n) => n.url);

  testWidgets('external https images load only after a tap', (tester) async {
    await pumpPreview(tester, 'Look: ![pic](https://cdn.example.com/p.png)', api);
    expect(networkUrls(tester), isEmpty);
    expect(find.text('Remote image — tap to load'), findsOneWidget);
    expect(find.text('cdn.example.com'), findsOneWidget);
    await tester.tap(find.text('Remote image — tap to load'));
    await tester.pump();
    expect(networkUrls(tester), ['https://cdn.example.com/p.png']);
    await unmount(tester);
  });

  testWidgets('http and other image schemes are never loaded', (tester) async {
    await pumpPreview(
      tester,
      '![a](http://192.168.1.1/p.png)\n\n![b](file:///etc/passwd)\n\n![c](assets/x.png)',
      api,
    );
    expect(find.text('Remote image — tap to load'), findsNothing);
    for (final t in ['192.168.1.1', 'Image not loaded']) {
      expect(find.textContaining(t), findsWidgets);
    }
    await tester.tap(find.textContaining('192.168.1.1').first);
    await tester.pump();
    expect(find.byType(Image), findsNothing);
    await unmount(tester);
  });

  List<(String, bool)> chips(WidgetTester tester) => [
    for (final c in tester.widgetList<PlaceholderChip>(find.byType(PlaceholderChip))) (c.name, c.builtin),
  ];

  testWidgets('a prompt shows its {{arguments}} as blanks and built-ins apart', (tester) async {
    await pumpPreview(tester, 'Write to {{company}} on {{date:YYYY}} as {{ role }}.', api, folder: 'Prompts');
    expect(chips(tester), [('{{company}}', false), ('{{date:YYYY}}', true), ('{{ role }}', false)]);
    await unmount(tester);
  });

  testWidgets('other notes mark only the built-ins; code is left alone', (tester) async {
    await pumpPreview(tester, '# {{title}}\nMet {{someone}} at {{time}}. `{{date}}`', api, folder: 'Journal');
    expect(chips(tester), [('{{title}}', true), ('{{time}}', true)]);
    expect(find.textContaining('{{someone}}'), findsOneWidget);
    await unmount(tester);
  });

  testWidgets('an empty [[]] or [[ ]] stays plain text', (tester) async {
    await pumpPreview(tester, 'a [[]] b [[ ]] c', api);
    expect(find.textContaining('[[]]'), findsOneWidget);
    await unmount(tester);
  });
}

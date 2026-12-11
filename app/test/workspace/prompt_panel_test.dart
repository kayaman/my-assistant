// "Use this prompt" on Android: fields per placeholder, attached files, Copy / Open in
// Claude / Share (text plus the files themselves).
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/features/files/attachment_open.dart';
import 'package:notes_app/features/share/share_out.dart';
import 'package:notes_app/providers.dart';
import 'package:notes_app/workspace/prompt_panel.dart';

FileMeta fm(String id, String name, {String folder = 'Prompts'}) => FileMeta(
  id: id,
  name: name,
  folder: folder,
  size: 3,
  contentType: 'application/pdf',
  status: 'ready',
  createdAt: '',
  createdBy: 'u1',
);

const body =
    '---\ndescription: Cover letter\n---\n'
    'Write a cover letter for {{company}} as {{role}} on {{date}}. My CV: ![[cv.pdf]] ![[gone.png]]';

void main() {
  late List<String> copied;
  late List<Uri> opened;
  late List<(String, String, List<SharedPromptFile>)> shared;

  Future<void> pump(WidgetTester t, {String text = body}) async {
    copied = [];
    opened = [];
    shared = [];
    await t.pumpWidget(
      ProviderScope(
        overrides: [
          embedFilesProvider('v1').overrideWith((ref) async => [fm('f1', 'cv.pdf')]),
          copyTextProvider.overrideWithValue((s) async => copied.add(s)),
          openUrlProvider.overrideWithValue((u) async => opened.add(u)),
          promptFileProvider.overrideWithValue(
            (v, f) async => (path: '/tmp/${f.name}', name: f.name, contentType: f.contentType),
          ),
          sharePromptProvider.overrideWithValue((text, title, files) async => shared.add((text, title, files))),
        ],
        child: MaterialApp(
          home: Scaffold(
            body: SingleChildScrollView(
              child: PromptPanel(
                vaultId: 'v1',
                title: 'Apply',
                body: text,
                noteFolder: 'Prompts',
                now: () => DateTime(2026, 12, 8),
              ),
            ),
          ),
        ),
      ),
    );
    await t.pumpAndSettle();
  }

  testWidgets('a field per placeholder, the files, and a summary', (t) async {
    await pump(t);
    expect(find.byKey(const Key('prompt-field-company')), findsOneWidget);
    expect(find.byKey(const Key('prompt-field-role')), findsOneWidget);
    expect(find.text('cv.pdf'), findsOneWidget);
    expect(find.text('gone.png (not in this library)'), findsOneWidget);
    expect(find.text('0 of 2 filled, 2 files'), findsOneWidget);
  });

  testWidgets('copies the filled-in text without frontmatter, files named', (t) async {
    await pump(t);
    await t.enterText(find.byKey(const Key('prompt-field-company')), 'Acme');
    await t.pump();
    expect(find.text('1 of 2 filled, 2 files'), findsOneWidget);
    await t.tap(find.byKey(const Key('prompt-copy')));
    await t.pump();
    expect(copied, [
      'Write a cover letter for Acme as {{role}} on 2026-12-08. My CV: (attached file: cv.pdf) (attached file: gone.png)',
    ]);
    expect(find.text('Prompt copied. Attach its file yourself.'), findsOneWidget);
  });

  testWidgets('opens claude.ai with the prompt; a long one is copied instead', (t) async {
    await pump(t, text: 'Hi {{who}}');
    await t.enterText(find.byKey(const Key('prompt-field-who')), 'there');
    await t.tap(find.byKey(const Key('prompt-open')));
    await t.pump();
    expect(opened, [claudeUrl('Hi there')]);

    await pump(t, text: 'x' * (maxClaudeUrlText + 1));
    await t.tap(find.byKey(const Key('prompt-open')));
    await t.pump();
    expect(copied, hasLength(1));
    expect(opened, [Uri.parse('https://claude.ai/new')]);
  });

  testWidgets('shares the text with the files that exist', (t) async {
    await pump(t);
    await t.tap(find.byKey(const Key('prompt-share')));
    await t.pumpAndSettle();
    expect(shared, hasLength(1));
    expect(shared.single.$2, 'Apply');
    expect([for (final f in shared.single.$3) f.name], ['cv.pdf']);
  });
}

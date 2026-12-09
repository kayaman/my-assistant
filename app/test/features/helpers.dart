import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/misc.dart' show Override;
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:notes_app/api/api.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/providers.dart';

class MockApi extends Mock implements NotesApi {}

const ownerVault = VaultSummary(id: 'v1', name: 'Work', role: Role.owner);
const editorVault = VaultSummary(id: 'v1', name: 'Work', role: Role.editor);
const viewerVault = VaultSummary(id: 'v1', name: 'Work', role: Role.viewer);

NoteMeta meta(String id, {String? title, String? path}) => NoteMeta(
      id: id,
      path: path ?? '${title ?? id}.md',
      title: title ?? id,
      tags: const [],
      version: 1,
      updatedAt: '',
      updatedBy: '',
    );

void registerFallbacks() {
  registerFallbackValue(Role.viewer);
  registerFallbackValue(<int>[]);
  registerFallbackValue(() => const Stream<List<int>>.empty());
}

/// Pumps [child] inside a ProviderScope with [api]. With [pushed], [child] is pushed over a
/// launcher route so the screen can pop (the launcher shows the text 'launch').
Future<void> pumpScreen(
  WidgetTester tester,
  NotesApi api,
  Widget child, {
  List<Override> overrides = const [],
  bool pushed = false,
}) async {
  await tester.pumpWidget(ProviderScope(
    overrides: [apiProvider.overrideWithValue(api), ...overrides],
    retry: (_, _) => null,
    child: MaterialApp(
      home: pushed
          ? Builder(
              builder: (context) => Scaffold(
                body: Center(
                  child: TextButton(
                    onPressed: () =>
                        Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => child)),
                    child: const Text('launch'),
                  ),
                ),
              ),
            )
          : Scaffold(body: child),
    ),
  ));
  if (pushed) {
    await tester.tap(find.text('launch'));
    await tester.pumpAndSettle();
  }
}

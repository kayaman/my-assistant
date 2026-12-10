import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:notes_app/workspace/trail/spine.dart';
import 'package:notes_app/workspace/trail/trail_strip.dart';

void main() {
  Future<void> pump(WidgetTester tester, Widget child) async {
    tester.view.physicalSize = const Size(390, 300);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(MaterialApp(home: Scaffold(body: child)));
    await tester.pumpAndSettle();
  }

  testWidgets('the strip keeps the active pill in view and reports taps', (tester) async {
    int? picked;
    var menu = 0;
    await pump(
      tester,
      TrailStrip(
        titles: const ['Reading list', 'Architecture', 'Buildings', 'Brutalism'],
        active: 3,
        onSelect: (i) => picked = i,
        onMenu: () => menu++,
        onSearch: () {},
      ),
    );
    final pill = tester.getRect(find.byKey(const ValueKey('pill:3')));
    expect(pill.right, lessThanOrEqualTo(390 - 48));
    expect(pill.left, greaterThanOrEqualTo(48));
    await tester.tap(find.byKey(const ValueKey('pill:3')));
    expect(picked, 3);
    await tester.tap(find.byTooltip('Open navigation menu'));
    expect(menu, 1);
    expect(tester.getSemantics(find.byKey(const ValueKey('pill:3'))), isNotNull);
  });

  testWidgets('a Back button only when the shell gives one', (tester) async {
    var back = 0;
    Widget strip({VoidCallback? onBack}) => TrailStrip(
      titles: const ['Reading list'],
      active: 0,
      onSelect: (_) {},
      onMenu: () {},
      onSearch: () {},
      onBack: onBack,
    );
    await pump(tester, strip());
    expect(find.byTooltip('Back'), findsNothing);
    await pump(tester, strip(onBack: () => back++));
    await tester.tap(find.byTooltip('Back'));
    expect(back, 1);
  });

  testWidgets('a spine shows its number and title and activates on tap', (tester) async {
    var tapped = 0;
    await pump(
      tester,
      Row(
        children: [TrailSpine(number: 2, title: 'Architecture', onTap: () => tapped++)],
      ),
    );
    expect(find.text('2'), findsOneWidget);
    expect(find.text('Architecture'), findsOneWidget);
    expect(tester.getSize(find.byKey(const ValueKey('spine:2'))).width, 52);
    await tester.tap(find.byKey(const ValueKey('spine:2')));
    expect(tapped, 1);
  });
}

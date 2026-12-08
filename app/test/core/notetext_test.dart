// Same cases as packages/core/test/m9.test.ts (rewriteWikilinks is server-side only).
import 'package:flutter_test/flutter_test.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/core/notetext.dart';

void main() {
  group('extractTasks', () {
    test('finds open and done tasks with 1-based lines, skipping fenced code', () {
      final body = [
        '# List', //            1
        '- [ ] buy milk', //    2
        '  * [x] call mom', //  3
        '1. [X] numbered', //   4
        '```', //               5
        '- [ ] not a task', //  6
        '```', //               7
        '- [] nope', //         8
        '+ [ ]   spaced  ', //  9
      ].join('\n');
      expect(extractTasks(body), const [
        TaskLine(line: 2, text: 'buy milk', done: false),
        TaskLine(line: 3, text: 'call mom', done: true),
        TaskLine(line: 4, text: 'numbered', done: true),
        TaskLine(line: 9, text: 'spaced', done: false),
      ]);
    });

    test('handles CRLF and an unclosed fence', () {
      expect(extractTasks('- [ ] a\r\n```\r\n- [ ] b'), const [TaskLine(line: 1, text: 'a', done: false)]);
    });
  });

  group('toggleTaskLine', () {
    test('flips the box on that line only and preserves line endings', () {
      const body = '- [ ] a\r\n- [x] b\r\n';
      expect(toggleTaskLine(body, 1), (body: '- [x] a\r\n- [x] b\r\n', done: true));
      expect(toggleTaskLine(body, 2), (body: '- [ ] a\r\n- [ ] b\r\n', done: false));
    });

    test('returns null when the line is not a task or its text changed', () {
      expect(toggleTaskLine('# x\n- [ ] a', 1), isNull);
      expect(toggleTaskLine('- [ ] a', 5), isNull);
      expect(toggleTaskLine('- [ ] a', 0), isNull);
      expect(toggleTaskLine('- [ ] renamed', 1, expectedText: 'a'), isNull);
      expect(toggleTaskLine('- [ ] a', 1, expectedText: 'a')?.done, true);
    });

    test('refuses a task-looking line inside a code fence', () {
      expect(toggleTaskLine('```\n- [ ] a\n```', 2), isNull);
    });

    test('tilde fences and longer closing runs', () {
      expect(extractTasks('~~~~\n- [ ] a\n~~~\n- [ ] b\n~~~~~\n- [ ] c'), const [TaskLine(line: 6, text: 'c', done: false)]);
      // A backtick "fence" whose info string holds a backtick is not a fence.
      expect(extractTasks('``` a`b\n- [ ] x'), const [TaskLine(line: 2, text: 'x', done: false)]);
    });
  });

  group('formatDate / applyTemplate / dailyNotePath', () {
    final d = DateTime(2026, 1, 5, 9, 7, 3); // Mon 5 Jan 2026 09:07:03 local

    test('formats tokens', () {
      expect(formatDate(d, 'YYYY-MM-DD'), '2026-01-05');
      expect(formatDate(d, 'D/M/YY HH:mm:ss'), '5/1/26 09:07:03');
      expect(formatDate(d, 'dddd, MMMM D'), 'Monday, January 5');
      expect(formatDate(d, 'ddd MMM'), 'Mon Jan');
      expect(formatDate(d, '[week] YYYY'), 'week 2026');
    });

    test('substitutes template variables and keeps unknown ones', () {
      const tpl = '# {{title}}\nCreated {{date}} {{time}}\n{{date:dddd}} {{unknown}}';
      expect(applyTemplate(tpl, now: d, title: 'Plan'), '# Plan\nCreated 2026-01-05 09:07\nMonday {{unknown}}');
    });

    test('builds the daily note path from vault settings', () {
      expect(dailyNotePath(VaultSettings.defaults, d), 'Journal/2026-01-05.md');
      expect(
        dailyNotePath(const VaultSettings(dailyFolder: '', dailyFormat: 'YYYY/MM/DD', templatesFolder: 'Templates'), d),
        '2026/01/05.md',
      );
    });

    test('defaults match DEFAULT_VAULT_SETTINGS', () {
      expect(VaultSettings.defaults.dailyFolder, 'Journal');
      expect(VaultSettings.defaults.dailyFormat, 'YYYY-MM-DD');
      expect(VaultSettings.defaults.templatesFolder, 'Templates');
      expect(VaultSettings.defaults.dailyTemplate, isNull);
    });
  });
}

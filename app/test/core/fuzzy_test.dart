import 'package:flutter_test/flutter_test.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/core/fuzzy.dart';

NoteMeta n(String id, String path) => NoteMeta(
      id: id,
      path: path,
      title: path.split('/').last.replaceAll('.md', ''),
      tags: const [],
      version: 1,
      updatedAt: '',
      updatedBy: '',
    );

void main() {
  test('fuzzyScore: subsequence, case-insensitive; -1 when it is not one', () {
    expect(fuzzyScore('arc', 'Architecture'), greaterThan(0));
    expect(fuzzyScore('ARC', 'architecture'), greaterThan(0));
    expect(fuzzyScore('xyz', 'Architecture'), -1);
    expect(fuzzyScore('', 'anything'), 0);
  });

  test('fuzzyScore prefers starts, word starts and runs', () {
    expect(fuzzyScore('re', 'Reading list'), greaterThan(fuzzyScore('re', 'Architecture')));
    expect(fuzzyScore('rl', 'Reading list'), greaterThan(fuzzyScore('rl', 'Rural')));
  });

  final notes = [n('1', 'Projects/Architecture.md'), n('2', 'Reading list.md'), n('3', 'Arcade.md'), n('4', 'Zoo.md')];

  test('noteMatches: an empty query lists recent notes first, then the rest by path', () {
    expect(noteMatches('', notes, recent: ['4', '2']).map((x) => x.id), ['4', '2', '3', '1']);
  });

  test('noteMatches: a query ranks by score; recent notes win ties', () {
    final hits = noteMatches('arc', notes, recent: const []);
    expect(hits.map((x) => x.id), ['3', '1']);
    expect(noteMatches('zzz', notes, recent: const []), isEmpty);
  });

  test('noteMatches: among equal scores the recently opened note comes first', () {
    final twins = [n('a', 'A/Plan.md'), n('b', 'B/Plan.md')];
    expect(noteMatches('plan', twins, recent: ['b']).map((x) => x.id), ['b', 'a']);
  });
}

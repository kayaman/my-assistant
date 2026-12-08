// Port of web/test/conflict.test.ts.
import 'package:flutter_test/flutter_test.dart';
import 'package:notes_app/api/models.dart';
import 'package:notes_app/workspace/conflict_policy.dart';

void main() {
  const server = Note(
    id: 'n1',
    path: 'a.md',
    title: 'a',
    tags: [],
    version: 3,
    updatedAt: '',
    updatedBy: 'other',
    body: 'theirs',
  );

  test('resolveConflict baseline asks the user', () {
    expect(resolveConflict('mine', server), isA<AskChoice>());
  });
}

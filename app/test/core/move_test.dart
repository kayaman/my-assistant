// Port of packages/core/test/move.test.ts.
import 'package:flutter_test/flutter_test.dart';
import 'package:notes_app/core/paths.dart';

void main() {
  group('isUnderFolder', () {
    test('matches the folder itself and anything below it, case-insensitively', () {
      expect(isUnderFolder('A/b', 'a/B'), isTrue);
      expect(isUnderFolder('A/b/c.md', 'a/b'), isTrue);
      expect(isUnderFolder('A/bc/d.md', 'A/b'), isFalse);
      expect(isUnderFolder('A', 'A/b'), isFalse);
    });
    test('treats the root as containing everything', () {
      expect(isUnderFolder('x.md', ''), isTrue);
    });
  });

  group('remapPath', () {
    test('swaps the folder prefix and keeps the rest as written', () {
      expect(remapPath('Projects/Old/Plan.md', 'projects/old', 'Archive/Old'), 'Archive/Old/Plan.md');
      expect(remapPath('Projects/Old', 'Projects/Old', 'Done'), 'Done');
      expect(remapPath('Projects/Old/sub/x.md', 'Projects/Old', 'Old'), 'Old/sub/x.md');
    });
    test('leaves paths outside the folder alone', () {
      expect(remapPath('Projects/Older/x.md', 'Projects/Old', 'Done'), 'Projects/Older/x.md');
    });
  });

  group('checkFolderMove', () {
    test('accepts a move or a rename', () {
      expect(checkFolderMove('a/b', 'c/b'), isNull);
      expect(checkFolderMove('a/b', 'a/B'), isNull); // case-only rename
    });
    test('refuses the same path and moving into itself', () {
      expect(checkFolderMove('a/b', 'a/b'), 'invalid_path');
      expect(checkFolderMove('a/b', 'a/b/c'), 'invalid_path');
      expect(checkFolderMove('a/b', 'A/B/c'), 'invalid_path');
    });
  });
}

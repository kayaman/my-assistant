// Port of packages/core/test/embed-resolve.test.ts: the same table of cases.
import 'package:flutter_test/flutter_test.dart';
import 'package:notes_app/core/links.dart';

class Cand implements EmbedCandidate {
  const Cand(this.id, this.name, this.folder);
  @override
  final String id;
  @override
  final String name;
  @override
  final String folder;
}

Cand f(String folder, String name) => Cand('$folder/$name', name, folder);

final files = [
  f('', 'photo.jpg'),
  f('Trip', 'photo.jpg'),
  f('Trip/Day 1', 'map.png'),
  f('Work', 'map.png'),
  f('Work/Deep/Er', 'only.pdf'),
  f('A', 'dup.png'),
  f('B/C', 'dup.png'),
  f('Z', 'dup2.png'),
  f('Y', 'dup2.png'),
];

String? r(String target, String noteFolder) => resolveEmbed(target, noteFolder, files)?.id;

void main() {
  group('resolveEmbed', () {
    test('same folder first', () => expect(r('photo.jpg', 'Trip'), 'Trip/photo.jpg'));
    test('then the nearest ancestor', () => expect(r('photo.jpg', 'Trip/Day 1'), 'Trip/photo.jpg'));
    test('then the root, so pre-M11b embeds keep working', () => expect(r('photo.jpg', 'Home'), '/photo.jpg'));
    test('then a unique match elsewhere', () => expect(r('only.pdf', 'Trip'), 'Work/Deep/Er/only.pdf'));
    test('several elsewhere: shortest path wins', () => expect(r('dup.png', 'Q'), 'A/dup.png'));
    test('same depth: alphabetical', () => expect(r('dup2.png', 'Q'), 'Y/dup2.png'));
    test('ancestor beats a nearer-looking sibling', () => expect(r('map.png', 'Trip/Day 1/Sub'), 'Trip/Day 1/map.png'));
    test('case-insensitive', () => expect(r('PHOTO.JPG', 'trip'), 'Trip/photo.jpg'));
    test('a path is exact from the vault root', () {
      expect(r('Work/map.png', 'Trip/Day 1'), 'Work/map.png');
      expect(r('/Work/map.png', ''), 'Work/map.png');
      expect(r('Work/photo.jpg', ''), isNull);
    });
    test('drops |alias and #fragment', () {
      expect(r('photo.jpg|300', 'Trip'), 'Trip/photo.jpg');
      expect(r('photo.jpg#page=2', 'Trip'), 'Trip/photo.jpg');
    });
    test('unknown and empty', () {
      expect(r('nope.png', ''), isNull);
      expect(r('  ', ''), isNull);
    });
    test('a file without folder counts as root', () {
      expect(resolveEmbed('x.png', 'A', const [Cand('1', 'x.png', '')])?.id, '1');
    });
  });
}

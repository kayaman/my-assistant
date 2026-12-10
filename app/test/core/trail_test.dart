// Port of packages/core/test/trail.test.ts.
import 'package:flutter_test/flutter_test.dart';
import 'package:notes_app/core/trail.dart';

Trail T(String ids, int active, int win) =>
    Trail(ids.split(''), active, win);

void main() {
  group('trail', () {
    test('starts fresh with one active column', () {
      expect(trailFresh('a'), T('a', 0, 0));
    });

    test('follows a link into a new column beside the one it came from', () {
      expect(trailFollow(T('a', 0, 0), 0, 'b'), T('ab', 1, 0));
      expect(trailFollow(T('ab', 1, 0), 1, 'c'), T('abc', 2, 1));
    });

    test('drops the columns after the one the link was followed from', () {
      expect(trailFollow(T('abcd', 3, 2), 1, 'x'), T('abx', 2, 1));
    });

    test('activates a note that is already in the trail instead of opening it twice', () {
      expect(trailFollow(T('abcd', 3, 2), 3, 'a'), T('abcd', 0, 0));
      expect(trailFollow(T('abcd', 3, 2), 3, 'c'), T('abcd', 2, 2));
    });

    test('keeps the open pair still when the other open column is activated', () {
      expect(trailActivate(T('abcd', 3, 2), 2), T('abcd', 2, 2));
      expect(trailActivate(T('abcd', 2, 2), 3), T('abcd', 3, 2));
    });

    test('moves the open pair only as far as needed to show the active column', () {
      expect(trailActivate(T('abcd', 3, 2), 0), T('abcd', 0, 0));
      expect(trailActivate(T('abcd', 0, 0), 2), T('abcd', 2, 1));
      expect(trailActivate(T('abcd', 1, 1), 9), T('abcd', 1, 1));
    });

    test('appends beside without dropping anything', () {
      expect(trailAppend(T('ab', 0, 0), 'c'), T('abc', 2, 1));
      expect(trailAppend(T('abc', 2, 1), 'a'), T('abc', 0, 0));
      expect(trailAppend(Trail.empty, 'a'), T('a', 0, 0));
    });

    test('never grows past the maximum; the oldest column goes', () {
      var t = trailFresh('0');
      for (var i = 1; i <= trailMax + 2; i++) {
        t = trailFollow(t, t.active, '$i');
      }
      expect(t.ids, hasLength(trailMax));
      expect(t.ids[0], '3');
      expect(t.active, trailMax - 1);
      expect(t.win, trailMax - 2);
    });

    test('replaces a column and drops what came after it', () {
      expect(trailReplace(T('abcd', 1, 1), 1, 'x'), T('ax', 1, 0));
      expect(trailReplace(T('a', 0, 0), 0, 'x'), T('x', 0, 0));
      expect(trailReplace(T('abc', 2, 1), 2, 'a'), T('abc', 0, 0));
    });

    test('closes a column and keeps the active note active', () {
      expect(trailClose(T('abcd', 3, 2), 3), T('abc', 2, 1));
      expect(trailClose(T('abcd', 3, 2), 0), T('bcd', 2, 1));
      expect(trailClose(T('abcd', 1, 1), 1), T('acd', 0, 0));
      expect(trailClose(T('abc', 0, 0), 0), T('bc', 0, 0));
      expect(trailClose(T('a', 0, 0), 0), Trail.empty);
    });

    test('removes a trashed note and swaps a temporary id', () {
      expect(trailRemove(T('abc', 2, 1), 'b'), T('ac', 1, 0));
      expect(trailRemove(T('abc', 2, 1), 'z'), T('abc', 2, 1));
      expect(trailSwapId(T('abc', 2, 1), 'c', 'x'), T('abx', 2, 1));
      expect(trailSwapId(T('abc', 2, 1), 'c', 'a'), T('ab', 1, 0));
    });

    test('follows the route: known notes are activated, unknown ones start over', () {
      expect(trailSync(T('abc', 2, 1), 'a'), T('abc', 0, 0));
      expect(trailSync(T('abc', 2, 1), 'z'), T('z', 0, 0));
      expect(trailSync(T('abc', 2, 1), null), Trail.empty);
    });

    test('lays out one column on phones and tablets and two on desktops', () {
      expect(trailLayout(390), TrailLayout.phone);
      expect(trailLayout(700), TrailLayout.tablet);
      expect(trailLayout(1199), TrailLayout.tablet);
      expect(trailLayout(1200), TrailLayout.desktop);
      expect(trailOpen(T('abcd', 3, 2), TrailLayout.phone), [3]);
      expect(trailOpen(T('abcd', 3, 2), TrailLayout.tablet), [3]);
      expect(trailOpen(T('abcd', 3, 2), TrailLayout.desktop), [2, 3]);
      expect(trailOpen(T('a', 0, 0), TrailLayout.desktop), [0]);
      expect(trailOpen(Trail.empty, TrailLayout.desktop), <int>[]);
    });

    test('parses stored trails defensively', () {
      expect(
        trailParse({'ids': ['a', 'b', 'a', 3, ''], 'active': 7, 'win': -2}),
        T('ab', 1, 0),
      );
      expect(trailParse(null), Trail.empty);
      expect(trailParse({'ids': 'ab'}), Trail.empty);
      expect(trailParse({'ids': ['a', 'b', 'c'], 'active': 0, 'win': 1}), T('abc', 0, 0));
    });

    test('never mutates its argument', () {
      final t = T('ab', 1, 0);
      trailFollow(t, 0, 'x');
      trailClose(t, 0);
      expect(t, T('ab', 1, 0));
    });
  });
}

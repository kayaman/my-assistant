// Dart port of packages/core/src/trail.ts. Keep the two in step.
//
// The trail (M13): the notes a reader walked through by following links, in order, shown as
// columns. Client-only state. Every function returns a new trail and never mutates its argument.
//
// `ids` are note ids in the order they were opened. `active` is the column being edited. `win`
// is the index of the first of the (up to) two columns shown open on a wide screen; the window
// only moves as far as it must to keep the active column inside it, so clicking between the two
// open columns never reshuffles the layout.

import 'package:flutter/foundation.dart';

/// Longest trail kept; opening one more drops the oldest column.
const trailMax = 12;

@immutable
class Trail {
  Trail(List<String> ids, this.active, this.win) : ids = List.unmodifiable(ids);

  final List<String> ids;
  final int active;
  final int win;

  static final Trail empty = Trail(const [], -1, 0);

  bool get isEmpty => ids.isEmpty;

  /// The active note id, or null for an empty trail.
  String? get activeId => ids.isEmpty ? null : ids[active];

  @override
  bool operator ==(Object other) =>
      other is Trail && other.active == active && other.win == win && listEquals(other.ids, ids);

  @override
  int get hashCode => Object.hash(Object.hashAll(ids), active, win);

  @override
  String toString() => 'Trail(${ids.join(',')}, active: $active, win: $win)';
}

Trail _settle(List<String> ids, int active, int win) {
  if (ids.isEmpty) return Trail.empty;
  final a = active.clamp(0, ids.length - 1);
  var w = win;
  if (a < w) w = a;
  if (a > w + 1) w = a - 1;
  w = w.clamp(0, ids.length - 2 < 0 ? 0 : ids.length - 2);
  return Trail(ids, a, w);
}

List<String> _cap(List<String> ids) =>
    ids.length > trailMax ? ids.sublist(ids.length - trailMax) : ids;

/// Opening from outside a column (tree, palette, search, tasks): a new trail of one note.
Trail trailFresh(String id) => Trail([id], 0, 0);

/// Make column [index] the active one. Out-of-range indexes leave the trail as it is.
Trail trailActivate(Trail t, int index) {
  if (index < 0 || index >= t.ids.length) return t;
  return _settle(t.ids, index, t.win);
}

/// Follow a link to [id] from column [from]. A note already in the trail is activated where it
/// stands. Otherwise the columns after [from] are dropped and [id] opens right after it.
Trail trailFollow(Trail t, int from, String id) {
  final at = t.ids.indexOf(id);
  if (at >= 0) return trailActivate(t, at);
  if (from < 0 || from >= t.ids.length) return trailAppend(t, id);
  final ids = _cap([...t.ids.sublist(0, from + 1), id]);
  return _settle(ids, ids.length - 1, ids.length - 2);
}

/// Open [id] beside the trail as its last column, keeping every column ("Open beside").
Trail trailAppend(Trail t, String id) {
  final at = t.ids.indexOf(id);
  if (at >= 0) return trailActivate(t, at);
  final ids = _cap([...t.ids, id]);
  return _settle(ids, ids.length - 1, ids.length - 2);
}

/// Put [id] in place of column [index] and drop the columns after it (shift-click on a link).
/// A note already earlier in the trail is activated instead, so no note appears twice.
Trail trailReplace(Trail t, int index, String id) {
  if (index < 0 || index >= t.ids.length) return trailFollow(t, t.active, id);
  final at = t.ids.indexOf(id);
  if (at >= 0 && at != index) return trailActivate(t, at);
  return _settle([...t.ids.sublist(0, index), id], index, t.win);
}

/// Close one column. The active column stays active; closing it activates the one before.
Trail trailClose(Trail t, int index) {
  if (index < 0 || index >= t.ids.length) return t;
  final ids = [...t.ids]..removeAt(index);
  final active =
      index < t.active || (index == t.active && index > 0) ? t.active - 1 : t.active;
  final win = index < t.win ? t.win - 1 : t.win;
  return _settle(ids, active, win);
}

/// Drop a note wherever it is (it was trashed or is no longer readable).
Trail trailRemove(Trail t, String id) {
  final at = t.ids.indexOf(id);
  return at < 0 ? t : trailClose(t, at);
}

/// A note created offline got its real id: keep its column.
Trail trailSwapId(Trail t, String from, String to) {
  if (!t.ids.contains(from)) return t;
  if (t.ids.contains(to)) return trailRemove(t, from);
  return Trail([for (final x in t.ids) x == from ? to : x], t.active, t.win);
}

/// The route changed to [id]: activate it if the trail has it, otherwise start a new trail
/// there. No id means no trail.
Trail trailSync(Trail t, String? id) {
  if (id == null || id.isEmpty) return Trail.empty;
  final at = t.ids.indexOf(id);
  return at >= 0 ? trailActivate(t, at) : trailFresh(id);
}

enum TrailLayout { phone, tablet, desktop }

/// Layout tiers, by width in logical pixels: one column, one column + spines, two columns.
TrailLayout trailLayout(double width) => width < 700
    ? TrailLayout.phone
    : width < 1200
        ? TrailLayout.tablet
        : TrailLayout.desktop;

/// Which columns are open (not folded into spines): only the active one on a phone or tablet,
/// the window of two on a desktop.
List<int> trailOpen(Trail t, TrailLayout layout) {
  if (t.ids.isEmpty) return const [];
  if (layout != TrailLayout.desktop || t.ids.length == 1) return [t.active];
  return [t.win, t.win + 1];
}

/// Read a stored trail back, dropping anything malformed.
Trail trailParse(Object? raw) {
  if (raw is! Map) return Trail.empty;
  final rawIds = raw['ids'];
  if (rawIds is! List) return Trail.empty;
  final ids = <String>[];
  for (final x in rawIds) {
    if (x is String && x.isNotEmpty && !ids.contains(x)) ids.add(x);
  }
  int num(Object? v) => v is int ? v : 0;
  return _settle(_cap(ids), num(raw['active']), num(raw['win']));
}

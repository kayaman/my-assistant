/**
 * The trail (M13): the notes a reader walked through by following links, in order, shown as
 * columns. Client-only state, kept here so the web app and the Flutter app (lib/core/trail.dart)
 * apply the same rules. Every function returns a new trail and never mutates its argument.
 *
 * `ids` are note ids in the order they were opened. `active` is the column being edited.
 * `win` is the index of the first of the (up to) two columns shown open on a wide screen; the
 * window only moves as far as it must to keep the active column inside it, so clicking between
 * the two open columns never reshuffles the layout.
 */
export type Trail = { ids: string[]; active: number; win: number };

/** Longest trail kept; opening one more drops the oldest column. */
export const TRAIL_MAX = 12;

export const emptyTrail: Trail = { ids: [], active: -1, win: 0 };

function settle(ids: string[], active: number, win: number): Trail {
  if (ids.length === 0) return { ...emptyTrail };
  const a = Math.min(Math.max(active, 0), ids.length - 1);
  let w = win;
  if (a < w) w = a;
  if (a > w + 1) w = a - 1;
  w = Math.min(Math.max(w, 0), Math.max(ids.length - 2, 0));
  return { ids, active: a, win: w };
}

/** Opening from outside a column (tree, palette, search, tasks): a new trail of one note. */
export function trailFresh(id: string): Trail {
  return { ids: [id], active: 0, win: 0 };
}

/** Make column `index` the active one. Out-of-range indexes leave the trail as it is. */
export function trailActivate(t: Trail, index: number): Trail {
  if (index < 0 || index >= t.ids.length) return t;
  return settle(t.ids, index, t.win);
}

/**
 * Follow a link to `id` from column `from`. A note already in the trail is activated where it
 * stands. Otherwise the columns after `from` are dropped and `id` opens right after it, with
 * `from` and the new column as the open pair.
 */
export function trailFollow(t: Trail, from: number, id: string): Trail {
  const at = t.ids.indexOf(id);
  if (at >= 0) return trailActivate(t, at);
  if (from < 0 || from >= t.ids.length) return trailAppend(t, id);
  let ids = [...t.ids.slice(0, from + 1), id];
  if (ids.length > TRAIL_MAX) ids = ids.slice(ids.length - TRAIL_MAX);
  return settle(ids, ids.length - 1, ids.length - 2);
}

/** Open `id` beside the trail as its last column, keeping every column ("Open beside"). */
export function trailAppend(t: Trail, id: string): Trail {
  const at = t.ids.indexOf(id);
  if (at >= 0) return trailActivate(t, at);
  let ids = [...t.ids, id];
  if (ids.length > TRAIL_MAX) ids = ids.slice(ids.length - TRAIL_MAX);
  return settle(ids, ids.length - 1, ids.length - 2);
}

/**
 * Put `id` in place of column `index` and drop the columns after it (shift-click on a link).
 * A note already earlier in the trail is activated instead, so no note appears twice.
 */
export function trailReplace(t: Trail, index: number, id: string): Trail {
  if (index < 0 || index >= t.ids.length) return trailFollow(t, t.active, id);
  const at = t.ids.indexOf(id);
  if (at >= 0 && at !== index) return trailActivate(t, at);
  const ids = [...t.ids.slice(0, index), id];
  return settle(ids, index, t.win);
}

/** Close one column. The active column stays active; closing it activates the one before. */
export function trailClose(t: Trail, index: number): Trail {
  if (index < 0 || index >= t.ids.length) return t;
  const ids = t.ids.filter((_, i) => i !== index);
  const active = index < t.active || (index === t.active && index > 0) ? t.active - 1 : t.active;
  const win = index < t.win ? t.win - 1 : t.win;
  return settle(ids, active, win);
}

/** Drop a note wherever it is (it was trashed or is no longer readable). */
export function trailRemove(t: Trail, id: string): Trail {
  const at = t.ids.indexOf(id);
  return at < 0 ? t : trailClose(t, at);
}

/** A note created offline got its real id: keep its column. */
export function trailSwapId(t: Trail, from: string, to: string): Trail {
  if (!t.ids.includes(from)) return t;
  if (t.ids.includes(to)) return trailRemove(t, from);
  return { ...t, ids: t.ids.map((x) => (x === from ? to : x)) };
}

/**
 * The route changed to `id` (a deep link, or the browser's back and forward buttons): activate
 * it if the trail has it, otherwise start a new trail there. No id means no trail.
 */
export function trailSync(t: Trail, id: string | undefined): Trail {
  if (!id) return { ...emptyTrail };
  const at = t.ids.indexOf(id);
  return at >= 0 ? trailActivate(t, at) : trailFresh(id);
}

export type TrailLayout = 'phone' | 'tablet' | 'desktop';

/** Layout tiers, by viewport width in CSS pixels: one column, one column + spines, two columns. */
export function trailLayout(width: number): TrailLayout {
  return width < 700 ? 'phone' : width < 1200 ? 'tablet' : 'desktop';
}

/**
 * Which columns are open (not folded into spines): only the active one on a phone or tablet,
 * the window of two on a desktop.
 */
export function trailOpen(t: Trail, layout: TrailLayout): number[] {
  if (t.ids.length === 0) return [];
  if (layout !== 'desktop' || t.ids.length === 1) return [t.active];
  return [t.win, t.win + 1];
}

/** Read a stored trail back, dropping anything malformed. */
export function trailParse(raw: unknown): Trail {
  if (!raw || typeof raw !== 'object') return { ...emptyTrail };
  const o = raw as { ids?: unknown; active?: unknown; win?: unknown };
  if (!Array.isArray(o.ids)) return { ...emptyTrail };
  const ids = [...new Set(o.ids.filter((x): x is string => typeof x === 'string' && x !== ''))];
  const num = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) ? v : 0);
  return settle(ids.slice(-TRAIL_MAX), num(o.active), num(o.win));
}

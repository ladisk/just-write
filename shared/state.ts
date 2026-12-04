// The note-state reducer: the current note is what we get by applying all ops.
//
// Ops from different devices may arrive in any order and more than once, so
// the result must not depend on order:
// - an item (stroke or image) is visible when it was added and its del count minus undel
//   count is not positive. Counting commutes.
// - a move adds its offset to the item; sums commute (kept in whole 0.01 pt, so exact).
// - an xform (affine matrix) does not commute with other xforms and moves, so the moves and
//   xforms of an item are applied in `idOrder`, whatever order they arrive in. Items with moves
//   only are computed as before (the sum of the offsets).
// - recolour, style (width, line type) and page settings: the op that is last in `idOrder` wins,
//   whatever order they arrive in.
// Ops of an unknown type are recorded as seen and otherwise ignored, so an older app keeps
// working when a newer one writes new kinds of ops.

import {
  Layout, applyM, idOrder, mulM, parseId, round2,
  type Dash, type Have, type Img, type Matrix, type Op, type PageBg, type Stroke,
} from './ops.ts';

export interface StrokeEntry {
  id: string;
  /** Exactly one of stroke and img is set; both include the moves and recolours. */
  stroke?: Stroke;
  img?: Img;
  /** Order of arrival; used as drawing order. */
  seq: number;
}

/** An item whose visibility or shape changed, or a page whose settings changed. */
export type Change = { id: string; visible: boolean } | { page: number };

interface Base { stroke?: Stroke; img?: Img; seq: number }
interface Lww<T> { op: string; v: T }
/** A move (offset in 0.01 pt) or an xform of an item, with the id of its op. */
interface Xf { op: string; dx: number; dy: number; m?: Matrix }

export interface PageInfo { h?: number; bg?: PageBg }

export class NoteState {
  private applied = new Set<string>();
  private items = new Map<string, Base>();
  private dels = new Map<string, number>();
  /** Moves and xforms of each item. */
  private xfs = new Map<string, Xf[]>();
  private colors = new Map<string, Lww<string>>();
  private widths = new Map<string, Lww<number>>();
  private dashes = new Map<string, Lww<Dash | null>>();
  private gaps = new Map<string, Lww<number | null>>();
  private pageH = new Map<number, Lww<number | null>>();
  private pageBg = new Map<number, Lww<PageBg | null>>();
  private cache = new Map<string, StrokeEntry>();
  private haveMap: Have = {};
  private seq = 0;

  /** Applies one op; returns what changed. Re-applying an op does nothing. */
  apply(op: Op): Change[] {
    if (this.applied.has(op.id)) return [];
    this.applied.add(op.id);
    const pid = parseId(op.id);
    if (pid && (this.haveMap[pid.device] ?? 0) < pid.n) this.haveMap[pid.device] = pid.n;
    switch (op.t) {
      case 'add': case 'img': {
        if (this.items.has(op.id)) return [];
        this.items.set(op.id, op.t === 'add' ? { stroke: op.stroke, seq: this.seq++ } : { img: op.img, seq: this.seq++ });
        return this.isVisible(op.id) ? [{ id: op.id, visible: true }] : [];
      }
      case 'del': case 'undel': {
        const d = op.t === 'del' ? 1 : -1;
        const out: Change[] = [];
        for (const id of op.ids) {
          const before = this.isVisible(id);
          this.dels.set(id, (this.dels.get(id) ?? 0) + d);
          const after = this.isVisible(id);
          if (before !== after) out.push({ id, visible: after });
        }
        return out;
      }
      case 'move': case 'xform': {
        const xf: Xf = op.t === 'move'
          ? { op: op.id, dx: Math.round(op.dx * 100), dy: Math.round(op.dy * 100) }
          : { op: op.id, dx: 0, dy: 0, m: op.m };
        for (const id of op.ids) {
          const list = this.xfs.get(id);
          if (list) list.push(xf); else this.xfs.set(id, [xf]);
        }
        return this.changed(op.ids);
      }
      case 'recolor': {
        const ids = op.ids.filter(id => this.setLww(this.colors, id, op.id, op.color));
        return this.changed(ids);
      }
      case 'style': {
        const ids = op.ids.filter(id => {
          let ch = false;
          if (op.w !== undefined) ch = this.setLww(this.widths, id, op.id, op.w) || ch;
          if (op.dash !== undefined) ch = this.setLww(this.dashes, id, op.id, op.dash) || ch;
          if (op.gap !== undefined) ch = this.setLww(this.gaps, id, op.id, op.gap) || ch;
          return ch;
        });
        return this.changed(ids);
      }
      case 'page': {
        let ch = false;
        if (op.h !== undefined) ch = this.setLww(this.pageH, op.page, op.id, op.h) || ch;
        if (op.bg !== undefined) ch = this.setLww(this.pageBg, op.page, op.id, op.bg) || ch;
        return ch ? [{ page: op.page }] : [];
      }
      default:
        return [];
    }
  }

  private setLww<K, T>(map: Map<K, Lww<T>>, key: K, op: string, v: T) {
    const old = map.get(key);
    if (old && idOrder(old.op, op) > 0) return false;
    map.set(key, { op, v });
    return true;
  }

  private changed(ids: string[]): Change[] {
    const out: Change[] = [];
    for (const id of ids) {
      this.cache.delete(id);
      if (this.isVisible(id)) out.push({ id, visible: true });
    }
    return out;
  }

  applyAll(ops: Iterable<Op>): Change[] {
    const out: Change[] = [];
    for (const op of ops) for (const c of this.apply(op)) out.push(c);
    return out;
  }

  has(opId: string) { return this.applied.has(opId); }
  isVisible(id: string) { return this.items.has(id) && (this.dels.get(id) ?? 0) <= 0; }

  /** The transform of an item: a matrix (null = none) and then an offset in 0.01 pt. */
  private transform(id: string): { m: Matrix | null; tx: number; ty: number } {
    const list = this.xfs.get(id);
    let m: Matrix | null = null, tx = 0, ty = 0;
    if (!list) return { m, tx, ty };
    if (!list.some(x => x.m)) {
      for (const x of list) { tx += x.dx; ty += x.dy; }
      return { m, tx, ty };
    }
    m = [1, 0, 0, 1, 0, 0];
    for (const x of [...list].sort((a, b) => idOrder(a.op, b.op))) {
      if (!x.m) { tx += x.dx; ty += x.dy; continue; }
      m[4] += tx / 100; m[5] += ty / 100; tx = ty = 0;
      m = mulM(x.m, m);
    }
    return { m, tx, ty };
  }

  /** The item as it is now (moved, transformed, recoloured and restyled). */
  get(id: string): StrokeEntry | undefined {
    const hit = this.cache.get(id);
    if (hit) return hit;
    const b = this.items.get(id);
    if (!b) return undefined;
    const { m, tx, ty } = this.transform(id), dx = tx / 100, dy = ty / 100;
    const e: StrokeEntry = { id, seq: b.seq };
    if (b.stroke) {
      const color = this.colors.get(id)?.v ?? b.stroke.color;
      let p = b.stroke.p;
      if (m) {
        p = new Array(p.length);
        for (let i = 0; i < p.length; i += 2) {
          const [x, y] = applyM(m, b.stroke.p[i], b.stroke.p[i + 1]);
          p[i] = round2(x + dx); p[i + 1] = round2(y + dy);
        }
      } else if (dx || dy) p = p.map((v, i) => round2(v + (i & 1 ? dy : dx)));
      const s: Stroke = { ...b.stroke, color, p };
      const w = this.widths.get(id)?.v, dash = this.dashes.get(id);
      if (w !== undefined) s.w = w;
      if (dash) { if (dash.v) s.dash = dash.v; else delete s.dash; }
      const gap = this.gaps.get(id);
      if (gap) { if (gap.v) s.gap = gap.v; else delete s.gap; }
      e.stroke = s;
    } else if (b.img) {
      const g = b.img;
      if (m) {
        // an image stays upright: it takes the bounds of its transformed corners
        const cs = [applyM(m, g.x, g.y), applyM(m, g.x + g.w, g.y), applyM(m, g.x, g.y + g.h), applyM(m, g.x + g.w, g.y + g.h)];
        const xs = cs.map(c => c[0]), ys = cs.map(c => c[1]);
        const x0 = Math.min(...xs), y0 = Math.min(...ys);
        e.img = { ...g, x: round2(x0 + dx), y: round2(y0 + dy), w: round2(Math.max(...xs) - x0), h: round2(Math.max(...ys) - y0) };
      } else e.img = { ...g, x: round2(g.x + dx), y: round2(g.y + dy) };
    }
    this.cache.set(id, e);
    return e;
  }

  /** Visible items in drawing order. */
  visible(): StrokeEntry[] {
    const out: StrokeEntry[] = [];
    for (const id of this.items.keys()) if (this.isVisible(id)) out.push(this.get(id)!);
    return out.sort((a, b) => a.seq - b.seq);
  }

  /** Height and background of a page, when ops set them. */
  page(i: number): PageInfo {
    const h = this.pageH.get(i)?.v, bg = this.pageBg.get(i)?.v;
    return { ...(h != null && { h }), ...(bg && { bg }) };
  }
  /** Number of pages that have their own settings (highest index + 1). */
  pagesSet(): number {
    let n = 0;
    for (const m of [this.pageH, this.pageBg]) for (const [i, e] of m) if (e.v != null) n = Math.max(n, i + 1);
    return n;
  }

  /** Highest op counter seen from each device, for the `have` of an `open`. */
  have(): Have { return { ...this.haveMap }; }
}

/**
 * Pages of an A4-style note: every page with its own settings, and always one empty page after
 * the last page with ink. `maxY` is the lowest ink point (-Infinity for none).
 */
export function pageLayout(state: NoteState, maxY: number): Layout {
  const set = state.pagesSet(), h = (i: number) => state.page(i).h;
  const known = new Layout(set, h);
  const ink = maxY === -Infinity ? 1 : known.pageAt(maxY) + 2;
  return new Layout(Math.max(set, ink, 1), h);
}

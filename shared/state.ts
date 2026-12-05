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
// - pages: a page made by `pgins` goes after the page it names; pages inserted after the same
//   page are ordered newest first. A page is gone while its pgdel count minus pgundel count is
//   positive. Strokes keep their own coordinates (their "frame"); the reducer shifts each item
//   down by the offset of the page it is on, so the result does not depend on order either.
// Ops of an unknown type are recorded as seen and otherwise ignored, so an older app keeps
// working when a newer one writes new kinds of ops.

import {
  GAP, INS_TOP, Layout, MAX_PAGES, PAGE_H, applyM, idOrder, mulM, parseId, parseSlot, round2, slotId,
  type Dash, type Have, type Img, type Matrix, type Op, type PageBg, type PageId, type Stroke,
} from './ops.ts';

/** The pages of a note as shown: ids in order and their tops in doc coordinates. */
export class PageLayout extends Layout {
  readonly ids: PageId[];
  constructor(ids: PageId[], heights: number[]) {
    super(ids.length, i => heights[i]);
    this.ids = ids;
  }
}

/** Where a page puts its items: display y = frame y + off. */
interface Struct {
  /** Base pages with the heights of `page` ops; any index. */
  base: Layout;
  /** Base pages 0..ns-1 are placed in the order (named by ops or with settings); later ones follow at the end. */
  ns: number;
  ids: PageId[];
  heights: number[];
  tops: number[];
  off: Map<PageId, number>;
  /** Display y after the last placed page (its gap included). */
  end: number;
  /** Offset of base pages >= ns. */
  voff: number;
}

export interface StrokeEntry {
  id: string;
  /** Exactly one of stroke and img is set; both include the moves and recolours. */
  stroke?: Stroke;
  img?: Img;
  /** Order of arrival; used as drawing order. */
  seq: number;
}

/**
 * An item whose visibility or shape changed, a page whose settings changed, or `layout`: pages
 * were inserted, deleted or resized, so every item may have moved (redraw all).
 */
export type Change = { id: string; visible: boolean } | { page: number } | { layout: true };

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
  /** Items in their own coordinates, and as shown (shifted by their page's offset). */
  private cache = new Map<string, StrokeEntry>();
  private disp = new Map<string, StrokeEntry>();
  private y1s = new Map<string, number>();
  /** Page of each item added with `pg`. */
  private pgs = new Map<string, string>();
  /** Inserted pages: page id (the pgins op id) -> the page it goes after. */
  private ins = new Map<string, PageId>();
  private pdels = new Map<PageId, number>();
  private st: Struct | null = null;
  private lay: { L: PageLayout; lowest: number } | null = null;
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
        if (op.pg) this.pgs.set(op.id, op.pg);
        this.lay = null;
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
        if (out.length) this.lay = null;
        return out;
      }
      case 'pgins':
        if (this.ins.has(op.id)) return [];
        this.ins.set(op.id, op.after);
        return this.restructure();
      case 'pgdel': case 'pgundel': {
        const d = op.t === 'pgdel' ? 1 : -1;
        for (const id of op.pages) this.pdels.set(id, (this.pdels.get(id) ?? 0) + d);
        return this.restructure();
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
        const h = op.h !== undefined && this.setLww(this.pageH, op.page, op.id, op.h);
        const bg = op.bg !== undefined && this.setLww(this.pageBg, op.page, op.id, op.bg);
        // a new height moves the pages below it and the items on them; a new page with settings adds pages
        return h || bg ? [{ page: op.page }, ...this.restructure()] : [];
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

  /** Items that moved or changed look; a move may also take an item onto a deleted page. */
  private changed(ids: string[]): Change[] {
    const out: Change[] = [];
    for (const id of ids) {
      this.cache.delete(id); this.disp.delete(id); this.y1s.delete(id);
      if (this.items.has(id)) out.push({ id, visible: this.isVisible(id) });
    }
    if (out.length) this.lay = null;
    return out;
  }

  /** Pages were inserted, deleted or resized: every page offset is computed again. */
  private restructure(): Change[] {
    this.st = null; this.lay = null; this.disp.clear(); this.y1s.clear();
    return [{ layout: true }];
  }

  applyAll(ops: Iterable<Op>): Change[] {
    const out: Change[] = [];
    for (const op of ops) for (const c of this.apply(op)) out.push(c);
    return out;
  }

  has(opId: string) { return this.applied.has(opId); }
  /** Added, not deleted, and on a page that is there. */
  isVisible(id: string) { return this.items.has(id) && (this.dels.get(id) ?? 0) <= 0 && this.itemOffset(id) !== null; }

  // ---------- pages ----------
  private struct(): Struct {
    if (this.st) return this.st;
    const set = this.pagesSet();
    const base = new Layout(set, i => this.page(i).h);
    let ns = Math.max(set, 1);
    const named = (id: PageId) => { const k = parseSlot(id); if (k !== null) ns = Math.max(ns, k + 1); };
    for (const after of this.ins.values()) named(after);
    for (const id of this.pdels.keys()) named(id);
    const kids = new Map<PageId, string[]>();
    for (const [id, after] of this.ins) { const l = kids.get(after); if (l) l.push(id); else kids.set(after, [id]); }
    for (const l of kids.values()) l.sort((a, b) => idOrder(b, a));   // newest first, right after the page
    const ids: PageId[] = [], heights: number[] = [], tops: number[] = [], off = new Map<PageId, number>();
    const seen = new Set<PageId>();
    let y = GAP;
    // depth first: each page, then the pages inserted after it
    const stack: PageId[] = [];
    for (let k = ns - 1; k >= 0; k--) stack.push(slotId(k));
    while (stack.length && ids.length < MAX_PAGES) {
      const id = stack.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      if ((this.pdels.get(id) ?? 0) <= 0) {
        const k = parseSlot(id), h = (k !== null ? this.page(k).h : undefined) ?? PAGE_H;
        ids.push(id); heights.push(h); tops.push(y);
        off.set(id, y - (k !== null ? base.top(k) : INS_TOP));
        y += h + GAP;
      }
      const l = kids.get(id);
      if (l) for (let i = l.length - 1; i >= 0; i--) stack.push(l[i]);
    }
    return this.st = { base, ns, ids, heights, tops, off, end: y, voff: y - base.top(ns) };
  }

  /** The page an item is on: its `pg`, or the base page of its first point. */
  ownerOf(id: string): PageId | undefined {
    const pg = this.pgs.get(id);
    if (pg) return pg;
    const f = this.frame(id);
    if (!f) return undefined;
    const y = f.stroke ? f.stroke.p[1] : f.img!.y;
    return slotId(Math.min(MAX_PAGES, this.struct().base.pageAt(y)));
  }
  private pageOffset(page: PageId): number | null {
    const st = this.struct(), o = st.off.get(page);
    if (o !== undefined) return o;
    const k = parseSlot(page);
    return k !== null && k >= st.ns ? st.voff : null;
  }
  /** Display y minus frame y of an item; null if its page is deleted or not known yet. */
  itemOffset(id: string): number | null {
    const owner = this.ownerOf(id);
    return owner === undefined ? null : this.pageOffset(owner);
  }
  /** True if any page was inserted or deleted (else items are shown in their own coordinates). */
  restructured() { return this.ins.size > 0 || this.pdels.size > 0; }

  /** The pages as shown: every placed page, and always one empty page after the last page with ink or inserted. */
  layout(): PageLayout { return this.lowest().L; }
  private lowest() {
    if (this.lay) return this.lay;
    const st = this.struct(), ids = [...st.ids], hs = [...st.heights];
    let lowest = -Infinity;
    for (const id of this.items.keys()) if (this.isVisible(id)) lowest = Math.max(lowest, this.y1(id));
    // an inserted page counts as written on: the empty page at the end stays after it
    st.ids.forEach((id, i) => { if (parseSlot(id) === null) lowest = Math.max(lowest, st.tops[i]); });
    let k = st.ns, end = st.end, lastTop = st.tops.length ? st.tops[st.tops.length - 1] : -Infinity;
    while ((!ids.length || lowest >= lastTop) && ids.length < MAX_PAGES) {
      const h = this.page(k).h ?? PAGE_H;
      ids.push(slotId(k)); hs.push(h);
      lastTop = end; end += h + GAP; k++;
    }
    return this.lay = { L: new PageLayout(ids, hs), lowest };
  }
  /** Lowest point of an item as shown (stroke points without the width; the bottom of an image). */
  private y1(id: string) {
    let v = this.y1s.get(id);
    if (v === undefined) {
      const e = this.get(id)!;
      if (e.img) v = e.img.y + e.img.h;
      else { v = -Infinity; const p = e.stroke!.p; for (let i = 1; i < p.length; i += 2) if (p[i] > v) v = p[i]; }
      this.y1s.set(id, v);
    }
    return v;
  }
  /** Pages a PDF export has: up to the last page with ink, and every page placed by ops. */
  exportCount(): number {
    const { L, lowest } = this.lowest();
    return Math.max(1, this.struct().ids.length, lowest === -Infinity ? 0 : Math.min(L.count, L.pageAt(lowest) + 1));
  }
  /**
   * Where a new item whose first point is at display y goes: the page there, its `pg` (for an
   * inserted page) and the offset to take off the item's y.
   */
  placeAt(y: number): { page: PageId; pg?: string; off: number } {
    const L = this.layout(), st = this.struct(), i = Math.min(L.pageAt(y), MAX_PAGES);
    if (i >= L.count) return { page: slotId(Math.min(MAX_PAGES, st.ns + (i - st.ids.length))), off: st.voff };
    const page = L.ids[i], off = this.pageOffset(page) ?? 0;
    return parseSlot(page) === null ? { page, pg: page, off } : { page, off };
  }
  /** Settings of a page by id (inserted pages have none). */
  pageInfo(page: PageId): PageInfo { const k = parseSlot(page); return k === null ? {} : this.page(k); }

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

  /** The item as shown: moved, transformed, recoloured, restyled and placed on its page. */
  get(id: string): StrokeEntry | undefined {
    const hit = this.disp.get(id);
    if (hit) return hit;
    const f = this.frame(id);
    if (!f) return undefined;
    const o = this.itemOffset(id) ?? 0;
    let e = f;
    if (o) {
      e = { ...f };
      if (f.stroke) e.stroke = { ...f.stroke, p: f.stroke.p.map((v, i) => i & 1 ? round2(v + o) : v) };
      else e.img = { ...f.img!, y: round2(f.img!.y + o) };
    }
    this.disp.set(id, e);
    return e;
  }

  /** The item in its own coordinates (as its ops write them), without its page's offset. */
  frame(id: string): StrokeEntry | undefined {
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
      const tint = b.img.tint && this.colors.get(id)?.v;   // a recolour of a tinted image
      const g = tint ? { ...b.img, tint } : b.img;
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
 * Pages of an A4-style note as the app made them before pages could be inserted or deleted:
 * every page with its own settings, and always one empty page after the last page with ink.
 * `maxY` is the lowest ink point (-Infinity for none). Kept to check that `layout()` gives the
 * same pages for such notes.
 */
export function pageLayout(state: NoteState, maxY: number): Layout {
  const set = state.pagesSet(), h = (i: number) => state.page(i).h;
  const known = new Layout(set, h);
  const ink = maxY === -Infinity ? 1 : known.pageAt(maxY) + 2;
  return new Layout(Math.max(set, ink, 1), h);
}

// The note-state reducer: the current note is what we get by applying all ops.
//
// Ops from different devices may arrive in any order and more than once, so
// the result must not depend on order:
// - an item (stroke or image) is visible when it was added and its del count minus undel
//   count is not positive. Counting commutes.
// - a move adds its offset to the item; sums commute (kept in whole 0.01 pt, so exact).
// - recolour and page settings: the op that is last in `idOrder` wins, whatever order they arrive in.
// Ops of an unknown type are recorded as seen and otherwise ignored, so an older app keeps
// working when a newer one writes new kinds of ops.

import { Layout, idOrder, parseId, round2, type Have, type Img, type Op, type PageBg, type Stroke } from './ops.ts';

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

export interface PageInfo { h?: number; bg?: PageBg }

export class NoteState {
  private applied = new Set<string>();
  private items = new Map<string, Base>();
  private dels = new Map<string, number>();
  /** Offsets of moves, in 0.01 pt. */
  private offsets = new Map<string, [number, number]>();
  private colors = new Map<string, Lww<string>>();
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
      case 'move': {
        const dx = Math.round(op.dx * 100), dy = Math.round(op.dy * 100);
        for (const id of op.ids) {
          const o = this.offsets.get(id) ?? [0, 0];
          this.offsets.set(id, [o[0] + dx, o[1] + dy]);
        }
        return this.changed(op.ids);
      }
      case 'recolor': {
        const ids = op.ids.filter(id => this.setLww(this.colors, id, op.id, op.color));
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

  /** The item as it is now (moved and recoloured). */
  get(id: string): StrokeEntry | undefined {
    const hit = this.cache.get(id);
    if (hit) return hit;
    const b = this.items.get(id);
    if (!b) return undefined;
    const o = this.offsets.get(id), dx = o ? o[0] / 100 : 0, dy = o ? o[1] / 100 : 0;
    const e: StrokeEntry = { id, seq: b.seq };
    if (b.stroke) {
      const color = this.colors.get(id)?.v ?? b.stroke.color;
      const p = dx || dy ? b.stroke.p.map((v, i) => round2(v + (i & 1 ? dy : dx))) : b.stroke.p;
      e.stroke = { ...b.stroke, color, p };
    } else if (b.img) e.img = { ...b.img, x: round2(b.img.x + dx), y: round2(b.img.y + dy) };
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

// Smooth handwriting: the pen's points are cleaned as they come, thinned when the stroke ends, and
// every stroke is drawn as a smooth curve through its points.
//
// Safari gives a pen's coalesced points on whole CSS pixels and repeats some of them (A, B, A, B),
// so a raw stroke is a staircase with spikes, and the hand's tremor shows as wobble. The points are
// smoothed along the stroke with a Gaussian a few screen pixels wide; the window is cut to the same length on both sides, so the ends
// stay where the pen touched and lifted. A point settles once the pen is a window further on; until
// then the tail is drawn from the points smoothed as if the stroke ended there, so the ink stays
// at the tip, and is replaced as the points settle. When the pen lifts, Ramer–Douglas–Peucker keeps
// only the points needed to stay within a fraction of a pixel, and the curve fills in between.

/** Gaussian width and its window, and the thinning tolerance, in screen px (divided by the scale). */
export const SMOOTH_PX = 2.5, WINDOW = 2, SIMPLIFY_PX = 0.5;
/** A turn sharper than this (cosine of the turning angle) stays a corner: shapes, arrow heads, cusps. */
const CORNER_COS = Math.cos(80 * Math.PI / 180);

/** Cleans and smooths the points of one stroke as they come; sizes in doc units. */
export class Smoother {
  private raw: number[] = [];
  private arc: number[] = [];   // arc length at each raw point
  /** Smoothed points that will not change any more. */
  readonly out: number[] = [];
  private readonly sigma: number;
  private readonly reach: number;
  /** `raw`: pass-through, every point goes to `out` as it is and there is no tail ("Smooth handwriting" off). */
  private readonly passThrough: boolean;
  constructor(sigma: number, passThrough = false) { this.sigma = sigma; this.reach = WINDOW * sigma; this.passThrough = passThrough; }

  /** Adds a point (doc units); points that settle are appended to `out`. */
  push(x: number, y: number) {
    if (this.passThrough) { this.out.push(x, y); return; }
    const r = this.raw, n = r.length, eps = this.sigma * 0.01;
    if (n >= 2 && Math.abs(r[n - 2] - x) < eps && Math.abs(r[n - 1] - y) < eps) return;   // a repeat
    if (n >= 4 && Math.abs(r[n - 4] - x) < eps && Math.abs(r[n - 3] - y) < eps && this.out.length <= n - 2) {
      r.length -= 2; this.arc.length -= 1;   // A, B, A: back to A, B goes
      return;
    }
    this.arc.push(n ? this.arc[this.arc.length - 1] + Math.hypot(x - r[n - 2], y - r[n - 1]) : 0);
    r.push(x, y);
    this.settle(false);
  }

  /** The stroke ended: settles the rest. */
  finish() { if (!this.passThrough) this.settle(true); return this.out; }

  /**
   * The points not settled yet, smoothed as if the stroke ended now (the window cut short like at
   * an end), after the last settled point: drawn at once so the ink stays at the tip, and replaced
   * as the points settle. Its last point is the latest raw point.
   */
  tail(): number[] {
    if (this.passThrough) return [];
    const a = this.arc, last = a[a.length - 1], n = this.out.length;
    const t = n ? [this.out[n - 2], this.out[n - 1]] : [];
    for (let i = n / 2; i < a.length; i++) t.push(...this.at(i, last));
    return t;
  }

  private settle(end: boolean) {
    const a = this.arc, last = a[a.length - 1];
    for (let i = this.out.length / 2; i < a.length; i++) {
      if (!end && last - a[i] < Math.min(this.reach, a[i])) break;   // its window is not all there yet
      this.out.push(...this.at(i, last));
    }
  }

  /** Raw point i smoothed with the window that fits on both sides when the stroke so far ends at `last`. */
  private at(i: number, last: number): [number, number] {
    const r = this.raw, a = this.arc;
    const w = Math.min(this.reach, a[i], last - a[i]);
    if (w <= 0) return [r[2 * i], r[2 * i + 1]];
    let sx = 0, sy = 0, sw = 0;
    const k2 = -1 / (2 * this.sigma * this.sigma);
    for (let j = i; j >= 0 && a[i] - a[j] <= w; j--) {
      const g = Math.exp((a[i] - a[j]) ** 2 * k2) * (j === i ? 0.5 : 1);
      sx += g * r[2 * j]; sy += g * r[2 * j + 1]; sw += g;
    }
    for (let j = i; j < a.length && a[j] - a[i] <= w; j++) {
      const g = Math.exp((a[j] - a[i]) ** 2 * k2) * (j === i ? 0.5 : 1);
      sx += g * r[2 * j]; sy += g * r[2 * j + 1]; sw += g;
    }
    return [sx / sw, sy / sw];
  }
}

/** Ramer–Douglas–Peucker: the points of p needed to stay within `tol` of it. */
export function simplify(p: number[], tol: number): number[] {
  const n = p.length / 2;
  if (n <= 2) return p.slice();
  const keep = new Uint8Array(n); keep[0] = keep[n - 1] = 1;
  const stack = [0, n - 1], t2 = tol * tol;
  while (stack.length) {
    const b = stack.pop()!, a = stack.pop()!;
    const ax = p[2 * a], ay = p[2 * a + 1], dx = p[2 * b] - ax, dy = p[2 * b + 1] - ay, l2 = dx * dx + dy * dy;
    let worst = -1, far = t2;
    for (let i = a + 1; i < b; i++) {
      const px = p[2 * i] - ax, py = p[2 * i + 1] - ay;
      let d2: number;
      if (l2 === 0) d2 = px * px + py * py;
      else {
        const t = Math.max(0, Math.min(1, (px * dx + py * dy) / l2));
        d2 = (px - t * dx) ** 2 + (py - t * dy) ** 2;
      }
      if (d2 > far) { far = d2; worst = i; }
    }
    if (worst >= 0) { keep[worst] = 1; stack.push(a, worst, worst, b); }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(p[2 * i], p[2 * i + 1]);
  return out;
}

/** Where a path goes: a canvas context, a Path2D, or the PDF writer. */
export interface PathSink {
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  bezierCurveTo(c1x: number, c1y: number, c2x: number, c2y: number, x: number, y: number): void;
}

/**
 * A smooth curve through the points of p (flat [x, y, …]): each piece is a cubic whose ends follow
 * the line through the neighbours (Catmull–Rom directions, handles a third of the piece long), so a
 * long straight piece stays straight. A sharp turn is a corner: both pieces go straight into it.
 * One point is a dot (a tiny line, as engines draw nothing for a line of length 0).
 */
export function tracePath(g: PathSink, p: ArrayLike<number>) {
  const n = p.length / 2;
  g.moveTo(p[0], p[1]);
  if (n === 1) { g.lineTo(p[0] + 0.01, p[1]); return; }
  if (n === 2) { g.lineTo(p[2], p[3]); return; }
  // unit direction leaving point i towards i+1 (tOut) and arriving at i (tIn)
  const tx = new Float64Array(2 * n), ty = new Float64Array(2 * n);   // [2i] = arriving, [2i+1] = leaving
  for (let i = 0; i < n; i++) {
    const hasIn = i > 0, hasOut = i < n - 1;
    let ix = 0, iy = 0, ux = 0, uy = 0;
    if (hasIn) { ix = p[2 * i] - p[2 * i - 2]; iy = p[2 * i + 1] - p[2 * i - 1]; const l = Math.hypot(ix, iy) || 1; ix /= l; iy /= l; }
    if (hasOut) { ux = p[2 * i + 2] - p[2 * i]; uy = p[2 * i + 3] - p[2 * i + 1]; const l = Math.hypot(ux, uy) || 1; ux /= l; uy /= l; }
    if (hasIn && hasOut && ix * ux + iy * uy > CORNER_COS) {
      let cx = p[2 * i + 2] - p[2 * i - 2], cy = p[2 * i + 3] - p[2 * i - 1];
      const l = Math.hypot(cx, cy) || 1; cx /= l; cy /= l;
      tx[2 * i] = tx[2 * i + 1] = cx; ty[2 * i] = ty[2 * i + 1] = cy;
    } else {
      tx[2 * i] = ix; ty[2 * i] = iy; tx[2 * i + 1] = ux; ty[2 * i + 1] = uy;
    }
  }
  for (let i = 0; i < n - 1; i++) {
    const x0 = p[2 * i], y0 = p[2 * i + 1], x1 = p[2 * i + 2], y1 = p[2 * i + 3];
    const h = Math.hypot(x1 - x0, y1 - y0) / 3;
    g.bezierCurveTo(x0 + tx[2 * i + 1] * h, y0 + ty[2 * i + 1] * h, x1 - tx[2 * i + 2] * h, y1 - ty[2 * i + 2] * h, x1, y1);
  }
}

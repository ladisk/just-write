// Smooth handwriting: the pen's points are cleaned as they come, thinned when the stroke ends, and
// every stroke is drawn as a smooth curve through its points.
//
// Safari gives a pen's coalesced points on whole CSS pixels and repeats some of them (A, B, A, B),
// so a raw stroke is a staircase with spikes, and the hand's tremor shows as wobble. The points are
// smoothed along the stroke with a Gaussian a few screen pixels wide; the window is cut to the same length on both sides, so the ends
// stay where the pen touched and lifted. A sharp turn (over 60° between lines fitted to the 5 px
// before and after it) is a corner and is kept like an end: its point stays raw and no window
// crosses it. A point settles once the pen is a window and an arm further on; until
// then the tail is drawn from the points smoothed as if the stroke ended there, so the ink stays
// at the tip, and is replaced as the points settle. When the pen lifts, Ramer–Douglas–Peucker keeps
// only the points needed to stay within a fraction of a pixel, and the curve fills in between.

/** Gaussian width and its window, and the thinning tolerance, in screen px (divided by the scale). */
export const SMOOTH_PX = 2.5, WINDOW = 2, SIMPLIFY_PX = 0.5;
/** A turn sharper than this (cosine of the turning angle) stays a corner: shapes, arrow heads, cusps. */
const CORNER_COS = Math.cos(80 * Math.PI / 180);

/**
 * A corner: the stroke turns at least this much between a line fitted to the arm in (one window,
 * 5 screen px, back along the stroke) and one fitted to the arm out. Fitted arms that long keep the
 * whole-pixel staircase and tremor of a straight stroke under about 30°, read a box corner (90°) as
 * 75° or more, and read a circle of radius r as turning about arm / r; at 60° boxes, V tips and
 * letter cusps are corners while a circle or loop over about 12 px across is not split.
 */
const KINK_COS = Math.cos(60 * Math.PI / 180);

/** Cleans and smooths the points of one stroke as they come; sizes in doc units. */
export class Smoother {
  private raw: number[] = [];
  private arc: number[] = [];   // arc length at each raw point
  /** Cosine of the turn at each raw point whose arms are all there (1: no arm in yet). */
  private turn: number[] = [];
  /** Corners found (raw point indices) and where each was found; the points before `decided` are known to be corners or not. */
  private corners: number[] = [];
  private foundAt: number[] = [];
  private decided = 0;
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
      this.forget();
      return;
    }
    this.arc.push(n ? this.arc[this.arc.length - 1] + Math.hypot(x - r[n - 2], y - r[n - 1]) : 0);
    r.push(x, y);
    this.findCorners();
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
    const a = this.arc, last = a[a.length - 1], n = this.out.length, more = this.cornersIfEnded();
    const t = n ? [this.out[n - 2], this.out[n - 1]] : [];
    for (let i = n / 2; i < a.length; i++) t.push(...this.at(i, last, more));
    return t;
  }

  /** Turns for the points whose arms are now there, and the corners decided by them. */
  private findCorners() {
    const a = this.arc, t = this.turn, L = this.reach, last = a[a.length - 1];
    while (t.length < a.length && (a[t.length] < L || a[t.length] + L <= last)) t.push(this.turnAt(t.length));
    // a sharp point is a corner if no turn within an arm on either side is sharper (one per corner)
    for (let k = this.decided; k < t.length; k = ++this.decided) {
      if (t[k] > KINK_COS) continue;
      if (a[k] + 2 * L > last) break;   // the turns an arm on are not all there yet
      if (this.isMax(k)) { this.corners.push(this.apex(k)); this.foundAt.push(k); }
    }
  }

  /** A back-step removed the last point: forgets what was measured with it. */
  private forget() {
    const a = this.arc, t = this.turn, L = this.reach, last = a[a.length - 1];
    while (t.length && a[t.length - 1] >= L && a[t.length - 1] + L > last) t.pop();
    while (this.decided > 0 && (this.decided > t.length || a[this.decided - 1] + 2 * L > last)) this.decided--;
    while (this.foundAt.length && this.foundAt[this.foundAt.length - 1] >= this.decided) { this.foundAt.pop(); this.corners.pop(); }
  }

  /** Point k turns sharper than every point within an arm of it whose turn is known. */
  private isMax(k: number): boolean {
    const a = this.arc, t = this.turn, L = this.reach;
    for (let m = k - 1; m >= 0 && a[k] - a[m] <= L; m--) if (t[m] <= t[k]) return false;
    for (let m = k + 1; m < t.length && a[m] - a[k] <= L; m++) if (t[m] < t[k]) return false;
    return true;
  }

  /**
   * Where the pen turned at the corner found at k: the point within a third of an arm of it that sticks
   * out farthest the way the corner points (arm in minus arm out). The turn alone is about as sharp
   * at the 3 or 4 pixels of a tip; this picks the tip.
   */
  private apex(k: number): number {
    const r = this.raw, a = this.arc, L = this.reach;
    const [ux, uy] = this.dir(k, -L), [vx, vy] = this.dir(k, L), cx = ux - vx, cy = uy - vy;
    let m = k, best = k, far = -Infinity;
    while (m > 0 && a[k] - a[m - 1] <= L / 3) m--;
    for (; m < a.length && a[m] - a[k] <= L / 3; m++) {
      const d = cx * r[2 * m] + cy * r[2 * m + 1];
      if (d > far) { far = d; best = m; }
    }
    return best;
  }

  /** The corners the not yet decided points would be if the stroke ended now. */
  private cornersIfEnded(): number[] {
    const more: number[] = [];
    for (let k = this.decided; k < this.turn.length; k++) if (this.turn[k] <= KINK_COS && this.isMax(k)) more.push(this.apex(k));
    return more;
  }

  /** Cosine of the turn at raw point m between the arms in and out, one reach long (1 without an arm in). */
  private turnAt(m: number): number {
    const L = this.reach;
    if (this.arc[m] < L) return 1;
    const [ux, uy] = this.dir(m, -L), [vx, vy] = this.dir(m, L);
    return ux * vx + uy * vy;
  }

  /**
   * Direction of travel of the line fitted (principal axis) to the raw stroke between point m and
   * arc length a[m] + s, sampled evenly along it; s < 0 is the arm in, s > 0 the arm out.
   */
  private dir(m: number, s: number): [number, number] {
    const K = 8, a0 = this.arc[m], d = s < 0 ? -1 : 1;
    let mx = 0, my = 0, xx = 0, yy = 0, xy = 0;
    for (let q = 0; q <= K; q++) {
      const [x, y] = this.along(m, a0 + s * q / K, d);
      mx += x; my += y; xx += x * x; yy += y * y; xy += x * y;
    }
    const n = K + 1, sxx = xx - mx * mx / n, syy = yy - my * my / n, sxy = xy - mx * my / n;
    const th = 0.5 * Math.atan2(2 * sxy, sxx - syy);
    const [ex, ey] = this.along(m, a0 + s, d), r = this.raw;
    const tx = d * (ex - r[2 * m]), ty = d * (ey - r[2 * m + 1]);   // roughly the direction of travel
    const c = Math.cos(th), sn = Math.sin(th), sg = c * tx + sn * ty < 0 ? -1 : 1;
    return [sg * c, sg * sn];
  }

  /** The point at arc length s on the raw stroke, looking from point m in direction d (±1). */
  private along(m: number, s: number, d: number): [number, number] {
    const r = this.raw, a = this.arc;
    let j = m;
    while (d < 0 ? a[j] > s : a[j] < s) j += d;
    if (a[j] === s) return [r[2 * j], r[2 * j + 1]];
    const k = j - d, f = (s - a[k]) / (a[j] - a[k]);
    return [r[2 * k] + f * (r[2 * j] - r[2 * k]), r[2 * k + 1] + f * (r[2 * j + 1] - r[2 * k + 1])];
  }

  /**
   * The arc lengths of the corners before and after raw point i (equal when i is a corner): the
   * start and the stroke's end when there is none. `more`: corners not decided yet, after `corners`.
   */
  private bounds(i: number, last: number, more?: number[]): [number, number] {
    const a = this.arc;
    let lo = 0, hi = last;
    for (let q = 0; q < 2; q++) {
      const c = q ? more ?? [] : this.corners;
      for (let k = c.length - 1; k >= 0; k--) {
        if (c[k] >= i) hi = Math.min(hi, a[c[k]]);
        if (c[k] <= i) { lo = Math.max(lo, a[c[k]]); break; }
      }
    }
    return [lo, hi];
  }

  /**
   * Point i can settle when its window is known: the points up to its reach (or up to a corner
   * within it), and a third of an arm on (where a corner's apex can be), are decided, so no corner
   * can still turn up there.
   */
  private ready(i: number, last: number): boolean {
    const a = this.arc, [lo, hi] = this.bounds(i, last);
    const w = Math.min(this.reach, a[i] - lo);
    if (hi < last && hi - a[i] <= w) return true;   // a corner ends the window
    return this.decided < a.length && a[this.decided] > a[i] + w + this.reach / 3;
  }

  private settle(end: boolean) {
    const a = this.arc, last = a[a.length - 1], more = end ? this.cornersIfEnded() : [];
    for (let i = this.out.length / 2; i < a.length; i++) {
      if (!end && !this.ready(i, last)) break;
      this.out.push(...this.at(i, last, more));
    }
  }

  /**
   * Raw point i smoothed with the window that fits on both sides when the stroke so far ends at
   * `last`, and does not cross a corner (a corner stays where the pen turned).
   */
  private at(i: number, last: number, more?: number[]): [number, number] {
    const r = this.raw, a = this.arc, [lo, hi] = this.bounds(i, last, more);
    const w = Math.min(this.reach, a[i] - lo, hi - a[i]);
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

// Smooth handwriting: cleaning and smoothing the pen's points, thinning them, and the curve through them.
import { describe, expect, it } from 'vitest';
import { Smoother, simplify, tracePath, type PathSink } from '../client/curve.ts';

function smooth(p: number[], sigma = 1) {
  const sm = new Smoother(sigma);
  for (let i = 0; i < p.length; i += 2) sm.push(p[i], p[i + 1]);
  return sm.finish();
}
type Op = [string, ...number[]];
function trace(p: number[]) {
  const ops: Op[] = [];
  const g: PathSink = {
    moveTo: (x, y) => ops.push(['M', x, y]), lineTo: (x, y) => ops.push(['L', x, y]),
    bezierCurveTo: (a, b, c, d, x, y) => ops.push(['C', a, b, c, d, x, y]),
  };
  tracePath(g, p);
  return ops;
}

describe('Smoother', () => {
  it('drops repeats and A, B, A back-steps, and keeps both ends where the pen was', () => {
    const out = smooth([0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 2, 0, 3, 0, 3, 0], 0.5);
    expect(out.length).toBe(8);
    expect(out.slice(0, 2)).toEqual([0, 0]);
    expect(out.slice(-2)).toEqual([3, 0]);
  });
  it('draws the unsettled tail up to the pen, and it becomes the settled end when the pen lifts', () => {
    const sm = new Smoother(1);
    for (let i = 0; i <= 20; i++) sm.push(i, Math.sin(i / 3) * 2);
    const settled = sm.out.length, t = sm.tail();
    expect(settled).toBeLessThan(42);
    expect(t.slice(0, 2)).toEqual(sm.out.slice(settled - 2, settled));   // starts at the last settled point
    expect(t.slice(-2)).toEqual([20, Math.sin(20 / 3) * 2]);             // ends at the tip
    const out = sm.finish();
    expect(out.slice(settled)).toEqual(t.slice(2));
  });
  it('takes the staircase out of a diagonal on whole pixels', () => {
    const p: number[] = [];
    for (let i = 0; i < 40; i++) p.push(i, i, i + 1, i);   // steps along y = x
    p.push(40, 40);
    const out = smooth(p, 1.5);
    // the smoothed points lie on one line parallel to y = x (half a step beside it): spread of x - y
    let lo = Infinity, hi = -Infinity;
    for (let i = 10; i < out.length - 10; i += 2) { lo = Math.min(lo, out[i] - out[i + 1]); hi = Math.max(hi, out[i] - out[i + 1]); }
    expect(hi - lo).toBeLessThan(0.1);   // the raw steps spread 1
  });
  it('settles points while the pen moves on, so the live stroke follows the pen', () => {
    const sm = new Smoother(1);
    for (let i = 0; i <= 20; i++) sm.push(i, 0);
    expect(sm.out.length / 2).toBeGreaterThanOrEqual(18);
    expect(sm.out.length / 2).toBeLessThan(21);
    expect(sm.finish().length / 2).toBe(21);
  });
});

describe('Smoother pass-through', () => {
  it('keeps every raw point, repeats too, and has no tail', () => {
    const sm = new Smoother(1, true);
    const pts = [0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 2, 3];
    for (let i = 0; i < pts.length; i += 2) { sm.push(pts[i], pts[i + 1]); expect(sm.tail()).toEqual([]); }
    expect(sm.out).toEqual(pts);
    expect(sm.finish()).toEqual(pts);
  });
});

describe('simplify', () => {
  it('keeps the two ends of a straight line and the points that bend it', () => {
    const line: number[] = [];
    for (let i = 0; i <= 10; i++) line.push(i, 0);
    expect(simplify(line, 0.1)).toEqual([0, 0, 10, 0]);
    expect(simplify([0, 0, 5, 3, 10, 0], 0.1)).toEqual([0, 0, 5, 3, 10, 0]);
    expect(simplify([2, 2], 1)).toEqual([2, 2]);
  });
});

describe('tracePath', () => {
  it('draws a dot as a tiny line and two points as a line', () => {
    expect(trace([1, 2])).toEqual([['M', 1, 2], ['L', 1.01, 2]]);
    expect(trace([0, 0, 4, 0])).toEqual([['M', 0, 0], ['L', 4, 0]]);
  });
  it('keeps the corners of a rectangle: every piece is straight', () => {
    const ops = trace([0, 0, 10, 0, 10, 5, 0, 5, 0, 0]);
    expect(ops.length).toBe(5);
    ops.slice(1).forEach(([k, a, b, c, d, x, y], i) => {
      expect(k).toBe('C');
      // both handles lie on the side from the previous corner to (x, y): sides go across, down, across, up
      if (i % 2 === 0) { expect(b).toBeCloseTo(y); expect(d).toBeCloseTo(y); }
      else { expect(a).toBeCloseTo(x); expect(c).toBeCloseTo(x); }
    });
  });
  it('goes smoothly through a gentle bend: the same direction out of a point as into it', () => {
    const ops = trace([0, 0, 10, 2, 20, 0]);
    const [, , , c2x, c2y, x, y] = ops[1], [, c1x, c1y] = ops[2];
    const inDir = Math.atan2(y - c2y, x - c2x), outDir = Math.atan2(c1y - y, c1x - x);
    expect(inDir).toBeCloseTo(outDir);
    expect(inDir).toBeCloseTo(0);
  });
});

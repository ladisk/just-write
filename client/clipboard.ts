// The app's own clipboard for copy and paste between notes. Kept in localStorage, so it
// survives opening another note and reaches other tabs; the system clipboard is not used.

import { round2, type Img, type Stroke } from '../shared/ops.ts';

export const KEY = 'jw-clip';

/** Items with coordinates relative to the middle of their bounds. */
export interface Clip { items: { stroke?: Stroke; img?: Img }[] }

export function copy(items: { stroke?: Stroke; img?: Img }[]) {
  if (!items.length) return;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const it of items) {
    if (it.stroke) {
      const p = it.stroke.p;
      for (let i = 0; i < p.length; i += 2) { x0 = Math.min(x0, p[i]); x1 = Math.max(x1, p[i]); y0 = Math.min(y0, p[i + 1]); y1 = Math.max(y1, p[i + 1]); }
    } else if (it.img) {
      const g = it.img;
      x0 = Math.min(x0, g.x); y0 = Math.min(y0, g.y); x1 = Math.max(x1, g.x + g.w); y1 = Math.max(y1, g.y + g.h);
    }
  }
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const clip: Clip = { items: items.map(it => it.stroke
    ? { stroke: { ...it.stroke, p: it.stroke.p.map((v, i) => round2(v - (i & 1 ? cy : cx))) } }
    : { img: { ...it.img!, x: round2(it.img!.x - cx), y: round2(it.img!.y - cy) } }) };
  try { localStorage.setItem(KEY, JSON.stringify(clip)); } catch (err) { console.warn('selection too big to copy', err); }
}

export function get(): Clip | null {
  try {
    const c = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    return c && Array.isArray(c.items) && c.items.length ? c : null;
  } catch { return null; }
}

// Ink view, ported from spike/index.html. Pen draws, one finger scrolls (with momentum), two
// fingers pan and zoom. Taps, the double tap, swipes and the pen's side button are reported to the
// host as gestures (gestures.ts picks the action). A mouse draws too; the wheel scrolls, Ctrl +
// wheel zooms. Fingers never draw, unless the host says so.
//
// Speed: the live stroke is drawn straight onto the screen canvas in the pointer event (only the
// new segments), and finished content is kept as cached 512 px tiles, so a scroll only copies
// bitmaps. Strokes are found through a grid index, so tiles of full notes render fast.
// Page backgrounds (lines, grid, PDF pages) and images are drawn into the tiles too.
// Everything else that comes and goes (lasso loop, selection box, shape preview, laser trail) is
// drawn onto the screen canvas in the frame, without blending and without an extra layer.

import {
  PAGE_H, PAGE_W, PEN_WIDTH, applyM, bgStep, cleanGap, dashPattern, round2, roundPts,
  type BgKind, type Dash, type Img, type LiveMsg, type Matrix, type PageBg, type PageKind, type Stroke, type Tool,
} from '../shared/ops.ts';
import type { Change, NoteState, PageLayout } from '../shared/state.ts';
import type { Gesture } from './gestures.ts';
import { colours, PAPER, shown } from './look.ts';
import { SIMPLIFY_PX, SMOOTH_PX, Smoother, simplify, tracePath } from './curve.ts';

const TILE = 512, MAX_TILES = 160, CELL = 128, BUDGET_MS = 6;
/** The colours PDF export draws (white paper); the screen uses the look of the device (PAPER in device.ts). */
export const LINE_COLOR = '#b9cbe6', DOT_COLOR = '#9aa3b2';
const PAGE_R = 4, SHADOW = 24;   // page corner radius and reach of the page shadow, in pt
let pal = PAPER.warm;   // the colours on screen; follows the look of the device
const LASER_COLOR = '#ff2a2a', LASER_MS = 1000;

export type ShapeKind = 'line' | 'arrow' | 'rect' | 'ellipse';
export const SHAPES: ShapeKind[] = ['line', 'arrow', 'rect', 'ellipse'];
export type ToolKind = Tool | 'eraser' | 'lasso' | 'laser' | ShapeKind;

/** The current tool; `ink`, `color`, `w` and `dash` are the stroke a pen, highlighter or shape makes. */
export interface ToolState { kind: ToolKind; ink: Tool; color: string; w: number; dash?: Dash; gap?: number }

export interface InkHost {
  tool(): ToolState;
  /** Op id for a new stroke, or null if this device cannot write yet. */
  newId(): string | null;
  commit(id: string, stroke: Stroke): void;
  erase(ids: string[]): void;
  /** Makes a move op for the selection; false if it could not. */
  move(ids: string[], dx: number, dy: number): boolean;
  /** Makes an xform op for the selection (resize, rotate). */
  xform(ids: string[], m: Matrix): void;
  /** The lasso selection changed. */
  selection(ids: string[]): void;
  live(m: LiveMsg): void;
  /** Page kind and background of the note. */
  look(): Look;
  /** View locks of the note: pinch does not zoom; fingers scroll up and down only. */
  locks(): { zoom: boolean; pan: boolean };
  /** Whether a follower dims what lies outside the followed screen's view. */
  dim(): boolean;
  /** Whether new pen strokes are smoothed and thinned (off: raw points). */
  smooth(): boolean;
  /** Whether a smoothed stroke's unsettled end is drawn at the tip and sent (off: the ink trails about 5 px). */
  tip(): boolean;
  /** Decoded image of an asset, or null if it cannot be had. */
  image(asset: string): Promise<CanvasImageSource | null>;
  /** A PDF page rendered at `scale` px per pt, or null. */
  pdfPage(bg: PageBg, scale: number): Promise<CanvasImageSource | null>;
  /** Height of the toolbar over the top of the canvas, in CSS px. */
  topInset: number;
  /** A pen, highlighter or shape stroke ended at screen point (x, y), CSS px (the floating palette). */
  ended?(x: number, y: number): void;
  /** Whether one finger draws with the current tool (then two fingers pan and zoom). */
  fingerDraws?(): boolean;
  /** A pen (Pencil) touched the screen. */
  penSeen?(): void;
  /**
   * A gesture happened: a one-finger double tap (or a mouse double click), a two- or three-finger
   * tap, a swipe, the pen's side button. True if it was used; for the side button, true if it has
   * an action (then the pen does nothing until it lifts).
   */
  gesture(g: Gesture, at?: { x: number; y: number }): boolean;
  /** Whether a note that opens fits the page width. */
  openFit?(): boolean;
  /** Where this device last left the note: top-left doc point and zoom as a share of fit width; null opens at the top. */
  openView?(): SavedView | null;
  /** The view moved (here or by following); called at most once a frame. */
  keepView?(v: SavedView): void;
  /** One shape was drawn, or one eraser stroke erased something (one-shot tools). */
  oneDone?(kind: 'shape' | 'eraser'): void;
}

type Box = { x0: number; y0: number; x1: number; y1: number };
/** A view kept per note and device: the doc point at the top left under the toolbar, zoom = scale / fit-width scale. */
export type SavedView = { x0: number; y0: number; z: number };
export interface Look { pages: PageKind; bg: BgKind; bgGap?: number; bgW?: number }

interface RStroke extends Box {
  id: string; seq: number; tool: Tool; color: string; w: number; dash?: Dash; gap?: number;
  path: Path2D; pts: number[]; img?: Img;
  /** Lowest point of the ink itself (without the line width). */
  inkY1: number;
}

/** A stroke another screen is drawing; `color` is the one shown here (mapped for a dark page when it starts). */
interface Remote { p: number[]; tool: Tool; color: string; w: number; dash?: Dash; gap?: number; ended: number; len: number; tail?: number[] }
type Line = { p: number[]; tool: Tool; color: string; w: number; dash?: Dash; gap?: number };

/** Length of the polyline p from point index `from` (an x index) to the end. */
function polyLen(p: number[], from: number) {
  let l = 0;
  for (let i = from + 2; i < p.length; i += 2) l += Math.hypot(p[i] - p[i - 2], p[i + 1] - p[i - 1]);
  return l;
}

function makePath(p: ArrayLike<number>) {
  const path = new Path2D();
  tracePath(path, p);
  return path;
}

/** Points of a shape dragged from (ax, ay) to (bx, by), as one stroke. */
export function shapePoints(kind: ShapeKind, ax: number, ay: number, bx: number, by: number): number[] {
  if (kind === 'line') return [ax, ay, bx, by];
  if (kind === 'arrow') {
    const len = Math.hypot(bx - ax, by - ay), a = Math.atan2(by - ay, bx - ax), hl = Math.min(14, len * 0.35), da = 0.45;
    return [ax, ay, bx, by, bx - hl * Math.cos(a - da), by - hl * Math.sin(a - da), bx, by,
      bx - hl * Math.cos(a + da), by - hl * Math.sin(a + da)];
  }
  if (kind === 'rect') return [ax, ay, bx, ay, bx, by, ax, by, ax, ay];
  // ellipse from its centre (the pen-down point) out to the pen; nearly round becomes a circle
  let rx = Math.abs(bx - ax), ry = Math.abs(by - ay);
  if (Math.abs(rx - ry) < 0.1 * Math.max(rx, ry)) rx = ry = (rx + ry) / 2;
  const cx = ax, cy = ay, out: number[] = [];
  const n = Math.max(24, Math.min(96, Math.round((rx + ry) / 2)));
  for (let i = 0; i <= n; i++) out.push(cx + rx * Math.cos(2 * Math.PI * i / n), cy + ry * Math.sin(2 * Math.PI * i / n));
  return out;
}

/** Point in polygon (flat [x, y, ...]), even-odd rule. */
export function inside(poly: number[], x: number, y: number) {
  let c = false;
  for (let i = 0, j = poly.length - 2; i < poly.length; j = i, i += 2) {
    const xi = poly[i], yi = poly[i + 1], xj = poly[j], yj = poly[j + 1];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c;
  }
  return c;
}

/**
 * Background pattern (lines or grid) over a doc rectangle, aligned to (ax, ay), with spacing `st`.
 * `lw` is the line width; a dot is twice as wide.
 */
function pattern(g: CanvasRenderingContext2D, bg: BgKind, r: Box, ax: number, ay: number, lw: number, st: number) {
  if (bg === 'blank') return;
  if (bg === 'dots') {
    g.fillStyle = pal.dot; g.globalAlpha = 1;
    const d = Math.max(0.9, 2 * lw);
    for (let y = ay + Math.ceil((r.y0 - ay) / st) * st; y <= r.y1; y += st)
      for (let x = ax + Math.ceil((r.x0 - ax) / st) * st; x <= r.x1; x += st) g.fillRect(x - d / 2, y - d / 2, d, d);
    return;
  }
  g.strokeStyle = pal.line; g.lineWidth = lw; g.globalAlpha = 1;
  g.beginPath();
  for (let y = ay + Math.ceil((r.y0 - ay) / st) * st; y <= r.y1; y += st) { g.moveTo(r.x0, y); g.lineTo(r.x1, y); }
  if (bg === 'grid')
    for (let x = ax + Math.ceil((r.x0 - ax) / st) * st; x <= r.x1; x += st) { g.moveTo(x, r.y0); g.lineTo(x, r.y1); }
  g.stroke();
}

export function createInk(host: InkHost, state: NoteState) {
  pal = PAPER[colours()];
  const c = document.createElement('canvas'), ov = document.createElement('canvas');
  c.className = 'ink'; ov.className = 'ink ink-ov';
  // The blending overlay is shown only while a highlighter stroke is drawn: a full-screen
  // blended layer over the ink canvas slows every frame and costs Chromium the low-latency path.
  ov.style.display = 'none';
  document.body.prepend(c, ov);
  const ctx = c.getContext('2d', { alpha: false, desynchronized: true })!;
  const octx = ov.getContext('2d', { desynchronized: true })!;

  let dpr = 1, W = 0, H = 0;   // CSS px
  let s = 1, ox = 0, oy = 0;   // view: screen = doc * s + o (CSS px)
  let base = 1;                // scale the cached tiles are drawn at
  let tiles = new Map<string, HTMLCanvasElement>();   // "ix,iy" -> canvas, oldest first
  const pool: HTMLCanvasElement[] = [];
  let look = host.look();
  let layout: PageLayout | null = null;   // null on an infinite canvas
  let viewDirty = false, follow: { x0: number; y0: number; w: number; h: number } | null = null;
  let destroyed = false;

  // ---------- strokes and grid index ----------
  const strokes = new Map<string, RStroke>();
  const grid = new Map<string, Set<RStroke>>();
  const hidden = new Set<string>();   // erased locally, del op not yet made
  let boundsCache: (Box & { inkY1: number }) | null = null;

  function cells(b: Box, fn: (key: string) => void) {
    for (let gx = Math.floor(b.x0 / CELL); gx <= Math.floor(b.x1 / CELL); gx++)
      for (let gy = Math.floor(b.y0 / CELL); gy <= Math.floor(b.y1 / CELL); gy++) fn(gx + ',' + gy);
  }
  function query(b: Box): RStroke[] {
    const found = new Set<RStroke>();
    cells(b, k => { const set = grid.get(k); if (set) for (const st of set) found.add(st); });
    const out: RStroke[] = [];
    for (const st of found)
      if (st.x0 < b.x1 && st.x1 > b.x0 && st.y0 < b.y1 && st.y1 > b.y0 && !hidden.has(st.id) && !lifted.has(st.id)) out.push(st);
    return out.sort((a, b) => a.seq - b.seq);
  }
  function addStroke(id: string) {
    const e = state.get(id); if (!e || strokes.has(id)) return null;
    let st: RStroke;
    if (e.img) {
      const g = e.img;
      st = { id, seq: e.seq, tool: 'pen', color: '', w: 0, path: new Path2D(), pts: [], img: g,
        x0: g.x, y0: g.y, x1: g.x + g.w, y1: g.y + g.h, inkY1: g.y + g.h };
    } else {
      const sk = e.stroke!, p = sk.p, h = sk.w / 2;
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (let i = 0; i < p.length; i += 2) {
        x0 = Math.min(x0, p[i]); x1 = Math.max(x1, p[i]); y0 = Math.min(y0, p[i + 1]); y1 = Math.max(y1, p[i + 1]);
      }
      st = { id, seq: e.seq, tool: sk.tool, color: sk.color, w: sk.w, dash: sk.dash, gap: sk.gap,
        path: makePath(p), pts: p, x0: x0 - h, y0: y0 - h, x1: x1 + h, y1: y1 + h, inkY1: y1 };
    }
    strokes.set(id, st);
    cells(st, k => { let set = grid.get(k); if (!set) grid.set(k, set = new Set()); set.add(st); });
    boundsCache = null;
    return st;
  }
  function removeStroke(id: string) {
    const st = strokes.get(id); if (!st) return null;
    strokes.delete(id);
    cells(st, k => grid.get(k)?.delete(st));
    boundsCache = null;
    return st;
  }
  /** Bounds of all ink, and its lowest point. */
  function bounds() {
    if (boundsCache) return boundsCache;
    const b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity, inkY1: -Infinity };
    for (const st of strokes.values()) {
      b.x0 = Math.min(b.x0, st.x0); b.y0 = Math.min(b.y0, st.y0); b.x1 = Math.max(b.x1, st.x1); b.y1 = Math.max(b.y1, st.y1);
      b.inkY1 = Math.max(b.inkY1, st.inkY1);
    }
    return boundsCache = b;
  }
  // A4 notes: always one empty page after the last page with ink.
  function updatePages() {
    const next = look.pages === 'infinite' ? null : state.layout();
    const same = next && layout ? next.total === layout.total && next.count === layout.count : next === layout;
    layout = next;
    if (!same) { setBase(s); clampView(); request(true); }
  }

  // ---------- view ----------
  function snap() { ox = Math.round(ox * dpr) / dpr; oy = Math.round(oy * dpr) / dpr; }
  function clampView() {
    if (layout) {
      const dw = PAGE_W * s, dh = layout.total * s;
      ox = dw < W ? Math.min(Math.max(ox, -dw / 2), W - dw / 2) : Math.min(Math.max(ox, W - dw - 100), 100);
      oy = Math.min(Math.max(oy, H - dh - 200), 200);
      return;
    }
    // infinite canvas: the view keeps some of the ink (or the first page area) in sight
    const b = bounds(), vw = W / s, vh = (H - host.topInset) / s;
    const x0 = Math.min(b.x0, 0), x1 = Math.max(b.x1, PAGE_W), y0 = Math.min(b.y0, 0), y1 = Math.max(b.y1, PAGE_H);
    const vx = Math.min(Math.max(-ox / s, x0 - 0.8 * vw), x1 - 0.2 * vw);
    const vy = Math.min(Math.max((host.topInset - oy) / s, y0 - 0.8 * vh), y1 - 0.2 * vh);
    ox = -vx * s; oy = host.topInset - vy * s;
  }
  let initial = true, kept = { s: 0, ox: 0, oy: 0 };
  function resize() {
    dpr = window.devicePixelRatio || 1;
    W = document.documentElement.clientWidth; H = window.visualViewport ? Math.round(window.visualViewport.height) : innerHeight;
    for (const cv of [c, ov]) {
      cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
      cv.style.width = W + 'px'; cv.style.height = H + 'px';   // exact visible area, not 100vh
    }
    // a rotation changes what this screen shows, so followers get it; opening a note does not
    if (initial) {
      const v = host.openView?.();
      if (v) { s = Math.min(Math.max(v.z * W / PAGE_W, 0.3), 8); ox = -v.x0 * s; oy = host.topInset - v.y0 * s; }
      else {
        if (host.openFit?.()) { s = W / PAGE_W; ox = 0; } else { s = Math.min((W - 32) / PAGE_W, 3); ox = (W - PAGE_W * s) / 2; }
        oy = host.topInset;
      }
      initial = false; kept = { s, ox, oy };
    }
    else viewDirty = true;
    snap(); setBase(s); request(true);
  }
  function setBase(v: number) { base = v; for (const t of tiles.values()) pool.push(t); tiles = new Map(); }
  const toDoc = (x: number, y: number): [number, number] => [(x - ox) / s, (y - oy) / s];
  function localView() { if (follow) { follow = null; followCb?.(); } viewDirty = true; }
  let followCb: (() => void) | null = null;

  // ---------- images and PDF pages (decoded once, drawn into tiles) ----------
  const bitmaps = new Map<string, CanvasImageSource | 'loading' | 'failed'>();
  const pdfKeys: string[] = [];   // rendered PDF pages, oldest first; they are big, so few are kept
  function bitmap(key: string, load: () => Promise<CanvasImageSource | null>, area: () => Box[]) {
    const b = bitmaps.get(key);
    if (b === 'loading' || b === 'failed') return null;
    if (b) return b;
    bitmaps.set(key, 'loading');
    load().then(img => {
      if (destroyed) return;
      bitmaps.set(key, img ?? 'failed');
      if (img && key.startsWith('pdf:')) {
        pdfKeys.push(key);
        while (pdfKeys.length > 8) bitmaps.delete(pdfKeys.shift()!);
      }
      for (const r of area()) refresh(r);
      request();
    }, () => bitmaps.set(key, 'failed'));
    return null;
  }
  /** A tinted image: the shape of the picture (its alpha) in colour `color`, made once per asset and colour. */
  const tints = new Map<string, HTMLCanvasElement>();
  function tinted(asset: string, bm: CanvasImageSource, color: string) {
    const key = asset + color;
    let c = tints.get(key);
    if (!c) {
      const src = bm as { width: number; height: number };
      c = document.createElement('canvas'); c.width = src.width; c.height = src.height;
      const t = c.getContext('2d')!;
      t.fillStyle = color; t.fillRect(0, 0, c.width, c.height);
      t.globalCompositeOperation = 'destination-in'; t.drawImage(bm, 0, 0);
      tints.set(key, c);
    }
    return c;
  }
  function drawImg(g: CanvasRenderingContext2D, st: RStroke) {
    const im = st.img!;
    const bm = bitmap('img:' + im.asset, () => host.image(im.asset),
      () => [...strokes.values()].filter(o => o.img?.asset === im.asset));
    g.globalAlpha = 1;
    if (bm && im.tint) g.drawImage(tinted(im.asset, bm, shown(im.tint)), im.x, im.y, im.w, im.h);
    else if (bm) g.drawImage(bm, im.x, im.y, im.w, im.h);
    else { g.fillStyle = pal.line; g.fillRect(im.x, im.y, im.w, im.h); }
  }
  /** PDF pages are rendered at a few fixed scales (for k device px per pt), so zooming does not re-render each time. */
  const pdfScale = (k: number) => Math.min(4, Math.max(1, 2 ** Math.ceil(Math.log2(k))));

  // ---------- tiles ----------
  function styleInk(g: CanvasRenderingContext2D, tool: Tool, color: string, w: number, dash?: Dash, phase = 0, gap?: number) {
    g.lineWidth = w; g.lineCap = 'round'; g.lineJoin = 'round'; g.strokeStyle = color;
    // the highlighter layer and the live overlay get their transparency when they are put on the screen
    g.globalAlpha = tool === 'hl' && g !== hlCtx && g !== octx ? pal.hl : 1;
    g.setLineDash(dashPattern(dash, w, gap)); g.lineDashOffset = phase;
  }
  // Highlighter strokes are drawn opaque into one scratch canvas and put on the target once with
  // the highlighter alpha, so overlapping highlights look like one even layer (a later colour
  // covers an earlier one). One canvas of tile size, reused: a larger target is done a tile at a time.
  let hlCtx: CanvasRenderingContext2D | null = null;
  /** Calls draw(h) with h set to the transform of g, for each tile-sized piece of device box b, and puts h on g. */
  function hlLayer(g: CanvasRenderingContext2D, b: Box, draw: (h: CanvasRenderingContext2D) => void) {
    if (!hlCtx) { const cv = document.createElement('canvas'); cv.width = cv.height = TILE; hlCtx = cv.getContext('2d')!; }
    const h = hlCtx, m = g.getTransform();
    const x0 = Math.max(0, Math.floor(b.x0)), y0 = Math.max(0, Math.floor(b.y0));
    const x1 = Math.min(g.canvas.width, Math.ceil(b.x1)), y1 = Math.min(g.canvas.height, Math.ceil(b.y1));
    g.save(); g.setTransform(1, 0, 0, 1, 0, 0); g.globalAlpha = pal.hl; g.globalCompositeOperation = 'source-over';
    for (let y = y0; y < y1; y += TILE)
      for (let x = x0; x < x1; x += TILE) {
        const w = Math.min(TILE, x1 - x), ht = Math.min(TILE, y1 - y);
        h.setTransform(1, 0, 0, 1, 0, 0); h.clearRect(0, 0, w, ht);
        h.setTransform(m.a, m.b, m.c, m.d, m.e - x, m.f - y);
        draw(h);
        g.drawImage(h.canvas, 0, 0, w, ht, x, y, w, ht);
      }
    g.restore();
  }
  /** Device box of doc box b under transform m (no rotation). */
  function devBox(m: DOMMatrix, b: Box): Box {
    const xa = m.a * b.x0 + m.e, xb = m.a * b.x1 + m.e, ya = m.d * b.y0 + m.f, yb = m.d * b.y1 + m.f;
    return { x0: Math.min(xa, xb) - 2, y0: Math.min(ya, yb) - 2, x1: Math.max(xa, xb) + 2, y1: Math.max(ya, yb) + 2 };
  }
  function drawItems(g: CanvasRenderingContext2D, list: RStroke[]) {
    for (const st of list) if (st.img) drawImg(g, st);
    // highlighter beneath pen strokes
    const hl = list.filter(st => !st.img && st.tool === 'hl');
    if (hl.length) {
      let b: Box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
      for (const st of hl) b = { x0: Math.min(b.x0, st.x0), y0: Math.min(b.y0, st.y0), x1: Math.max(b.x1, st.x1), y1: Math.max(b.y1, st.y1) };
      hlLayer(g, devBox(g.getTransform(), b), h => {
        for (const st of hl) { styleInk(h, 'hl', shown(st.color), st.w, st.dash, 0, st.gap); h.stroke(st.path); }
      });
    }
    for (const st of list) if (!st.img && st.tool === 'pen') { styleInk(g, st.tool, shown(st.color), st.w, st.dash, 0, st.gap); g.stroke(st.path); }
    g.setLineDash([]);
  }
  function renderTile(ix: number, iy: number, into?: HTMLCanvasElement) {
    const t = into || pool.pop() || document.createElement('canvas');
    t.width = TILE; t.height = TILE;
    const g = t.getContext('2d', { alpha: false })!;
    const k = base * dpr, tx = ix * TILE / k, ty = iy * TILE / k, tw = TILE / k;
    g.setTransform(k, 0, 0, k, -ix * TILE, -iy * TILE);
    paint(g, { x0: tx, y0: ty, x1: tx + tw, y1: ty + tw }, k);
    return t;
  }
  /**
   * Draws doc rectangle r (background, page backgrounds, items) into g, whose transform maps doc
   * coordinates at k device px per pt. Used for the tiles and for pinned areas. `light`: only the
   * background (page colour, lines, a PDF page already decoded), as a quick stand-in for a tile
   * that is not rendered yet.
   */
  function paint(g: CanvasRenderingContext2D, r: Box, k: number, light = false) {
    const tx = r.x0, ty = r.y0, tw = r.x1 - r.x0, th = r.y1 - r.y0;
    g.globalAlpha = 1;
    const lw = Math.max(look.bgW ?? 0.5, 1 / k), step = bgStep(look.bg, look.bgGap);
    if (!layout) {
      g.fillStyle = pal.paper; g.fillRect(tx, ty, tw, th);
      pattern(g, look.bg, r, 0, 0, lw, step);
    } else {
      g.fillStyle = pal.desk; g.fillRect(tx, ty, tw, th);
      const first = Math.max(0, layout.pageAt(ty - SHADOW)), last = Math.min(layout.count - 1, layout.pageAt(ty + th + SHADOW));
      if (tx < PAGE_W + SHADOW && tx + tw > -SHADOW)
        for (let i = first; i <= last; i++) {
          const top = layout.tops[i], ph = layout.heights[i];
          if (top >= ty + th + SHADOW || top + ph <= ty - SHADOW) continue;
          // the page: a soft shadow on the desk (drawn with the tile, cached with it), small rounded corners
          g.save();
          g.shadowColor = pal.shadow; g.shadowBlur = 16 * k; g.shadowOffsetY = 3 * k;
          g.fillStyle = pal.paper; g.beginPath(); g.roundRect(0, top, PAGE_W, ph, PAGE_R); g.fill();
          g.restore();
          if (top >= ty + th || top + ph <= ty || tx >= PAGE_W || tx + tw <= 0) continue;   // only its shadow reaches this rectangle
          const bg = state.pageInfo(layout.ids[i]).bg;
          if (bg) {
            const sc = pdfScale(k), key = `pdf:${bg.asset}:${bg.n}:${sc}`;
            const area = () => [{ x0: 0, y0: layout?.tops[i] ?? top, x1: PAGE_W, y1: (layout?.tops[i] ?? top) + ph }];
            const bm = (light ? null : bitmap(key, () => host.pdfPage(bg, sc), area))
              // a lower resolution while the right one renders
              ?? [sc, 1, 2, 4].map(x => bitmaps.get(`pdf:${bg.asset}:${bg.n}:${x}`)).find(v => v && typeof v === 'object') as CanvasImageSource | undefined;
            if (bm) g.drawImage(bm, 0, top, PAGE_W, ph);
          } else if (look.bg !== 'blank') {
            g.save(); g.beginPath(); g.roundRect(0, top, PAGE_W, ph, PAGE_R); g.clip();
            pattern(g, look.bg, { x0: Math.max(0, tx), y0: Math.max(top, ty), x1: Math.min(PAGE_W, tx + tw), y1: Math.min(top + ph, ty + th) },
              0, top + (look.bg === 'lined' ? 2 * step : 0), lw, step);
            g.restore();
          }
        }
    }
    if (!light) drawItems(g, query(r));
  }
  // ---------- watchers (pinned areas): told which doc rectangle changed; null = everything ----------
  const watchers = new Set<(b: Box | null) => void>();
  const changedAll = () => { for (const f of watchers) f(null); };
  // Redraw the cached tiles under a doc rectangle in place.
  function refresh(b: Box) {
    for (const f of watchers) f(b);
    const k = base * dpr;
    for (let ix = Math.floor(b.x0 * k / TILE); ix <= Math.floor(b.x1 * k / TILE); ix++)
      for (let iy = Math.floor(b.y0 * k / TILE); iy <= Math.floor(b.y1 * k / TILE); iy++) {
        const t = tiles.get(ix + ',' + iy);
        if (t) renderTile(ix, iy, t);
      }
  }

  // ---------- frame ----------
  let queued = false, forceNext = false, clearOverlay = false, frameMax = 0;
  function request(force?: boolean) { if (force) forceNext = true; if (!queued && !destroyed) { queued = true; requestAnimationFrame(frame); } }
  function frame(now: number) {
    queued = false;
    if (destroyed) return;
    const t0 = performance.now(), force = forceNext; forceNext = false;
    const moving = stepMomentum(now);
    // No fill of the whole canvas first: the tiles cover the screen, and on a desynchronized
    // canvas a grey fill can reach the screen before the tiles do.
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1;
    const kb = base * dpr, k = s / base, ir = tileRange();
    if (k !== 1) { ctx.fillStyle = pal.desk; ctx.fillRect(0, 0, c.width, c.height); }   // scaled tiles while zooming: seams
    let missing = false;
    for (let iy = ir.iy0; iy <= ir.iy1; iy++)
      for (let ix = ir.ix0; ix <= ir.ix1; ix++) {
        const key = ix + ',' + iy;
        let t = tiles.get(key);
        if (t) tiles.delete(key);
        else if (force || performance.now() - t0 < BUDGET_MS) t = renderTile(ix, iy);
        else { missing = true; standIn(ix, iy, kb); continue; }
        tiles.set(key, t);
        const dx = ox * dpr + ix * TILE * k, dy = oy * dpr + iy * TILE * k, size = TILE * k;
        if (k === 1) ctx.drawImage(t, Math.round(dx), Math.round(dy));
        else ctx.drawImage(t, dx, dy, size, size);
      }
    // time left in this frame: the tiles just outside the screen, so a pan finds them ready
    if (!missing && k === 1 && penId === null) ringTiles(t0 + BUDGET_MS);
    while (tiles.size > MAX_TILES) { const [key, t] = tiles.entries().next().value!; tiles.delete(key); pool.push(t); }
    if (follow && host.dim()) letterbox(follow);
    drawRemotes();
    drawSelection();
    drawPick();
    if (shape) drawPts(ctx, shape, 0, 0, shown(shape.color));
    const laserOn = drawLaser(now);
    if (cur) { drawLive(0); drawTail(); }
    else if (clearOverlay) { clearOverlay = false; octx.setTransform(1, 0, 0, 1, 0, 0); octx.clearRect(0, 0, ov.width, ov.height); ov.style.display = 'none'; }
    if (viewDirty) { viewDirty = false; sendView(); }
    if (s !== kept.s || ox !== kept.ox || oy !== kept.oy) {
      kept = { s, ox, oy };
      host.keepView?.({ x0: round2(-ox / s), y0: round2((host.topInset - oy) / s), z: Math.round(s / (W / PAGE_W) * 1000) / 1000 });
    }
    frameMax = Math.max(frameMax, performance.now() - t0);
    if (missing || moving || laserOn) request();
    else idleRing();
  }
  /** Tiles under the screen (at the tile scale). */
  function tileRange() {
    const kb = base * dpr;
    return { ix0: Math.floor(-ox / s * kb / TILE), ix1: Math.floor((W - ox) / s * kb / TILE),
      iy0: Math.floor(-oy / s * kb / TILE), iy1: Math.floor((H - oy) / s * kb / TILE) };
  }
  /** A tile not rendered yet: its background (page colour and lines) straight onto the screen, never grey. */
  let standIns = 0;
  function standIn(ix: number, iy: number, kb: number) {
    standIns++;
    const r = { x0: ix * TILE / kb, y0: iy * TILE / kb, x1: (ix + 1) * TILE / kb, y1: (iy + 1) * TILE / kb };
    ctx.save();
    viewTransform(ctx);
    ctx.beginPath(); ctx.rect(r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0); ctx.clip();
    paint(ctx, r, s * dpr, true);
    ctx.restore();
  }
  /** Renders missing tiles of the ring just outside the screen until `until` (performance.now()). */
  function ringTiles(until: number) {
    const ir = tileRange();
    for (let iy = ir.iy0 - 1; iy <= ir.iy1 + 1; iy++)
      for (let ix = ir.ix0 - 1; ix <= ir.ix1 + 1; ix++) {
        if (ix >= ir.ix0 && ix <= ir.ix1 && iy >= ir.iy0 && iy <= ir.iy1) continue;
        const key = ix + ',' + iy;
        if (tiles.has(key)) continue;
        if (performance.now() >= until) return false;
        tiles.set(key, renderTile(ix, iy));
      }
    return true;
  }
  /** When the screen is still, fills the ring in idle time, a few ms at a time. */
  let ringQueued = false;
  function idleRing() {
    if (ringQueued || destroyed) return;
    ringQueued = true;
    const go = () => {
      ringQueued = false;
      if (destroyed || penId !== null || s !== base || queued) return;
      if (!ringTiles(performance.now() + BUDGET_MS)) idleRing();
    };
    if ('requestIdleCallback' in window) requestIdleCallback(go, { timeout: 500 }); else setTimeout(go, 50);
  }
  // Dims what lies outside the followed screen's view.
  function letterbox(v: { x0: number; y0: number; w: number; h: number }) {
    const x = (v.x0 * s + ox) * dpr, y = (v.y0 * s + oy) * dpr, w = v.w * s * dpr, h = v.h * s * dpr;
    ctx.fillStyle = pal.dim;
    ctx.fillRect(0, 0, c.width, Math.max(0, y));
    ctx.fillRect(0, y + h, c.width, c.height - y - h);
    ctx.fillRect(0, y, Math.max(0, x), h);
    ctx.fillRect(x + w, y, c.width - x - w, h);
  }

  // ---------- pen ----------
  let penId: number | null = null, penUpAt = 0;
  let cur: number[] | null = null, curId: string | null = null, curInk: Omit<Line, 'p'> = { tool: 'pen', color: '#111111', w: PEN_WIDTH };
  let smoother: Smoother | null = null;   // cleans and smooths the pen's points into `cur` (its `out`)
  let tip = true;   // the unsettled end is drawn at the tip ("Ink at the pen tip" when it started)
  let smooth = true;   // the live stroke is smoothed and thinned ("Smooth handwriting" when it started)
  let curShow = '';   // the colour the live stroke shows (the stored one, mapped for a dark page once at its start)
  let curLen = 0;   // length of the live stroke so far: the dash phase of its next segments
  let endX = 0, endY = 0;   // screen point of the pen now (where a stroke ends)
  let erasing: number[] | null = null, erased: string[] = [], eraserTool = false;
  /** The pen's side button started this touch with an action: the pen does nothing until it lifts. */
  let barrel = false;
  function viewTransform(g: CanvasRenderingContext2D) { g.setTransform(s * dpr, 0, 0, s * dpr, ox * dpr, oy * dpr); }
  /** Draws the points of r from point index `from`; `phase` is the dash phase there (the length before it); `color` is the one shown. */
  function drawPts(g: CanvasRenderingContext2D, r: Line, from: number, phase = 0, color = r.color) {
    viewTransform(g); strokePts(g, r, from, phase, color);
  }
  /** drawPts in the transform g has. */
  function strokePts(g: CanvasRenderingContext2D, r: Line, from: number, phase = 0, color = r.color) {
    const p = r.p;
    styleInk(g, r.tool, color, r.w, r.dash, phase, r.gap);
    if (r.dash && p.length - from > 2) { g.setLineDash([]); strokeDashed(g, p, from, phase, dashPattern(r.dash, r.w, r.gap)); return; }
    g.beginPath();
    g.moveTo(p[from], p[from + 1]);
    if (p.length - from === 2) g.lineTo(p[from] + 0.01, p[from + 1]);
    for (let i = from + 2; i < p.length; i += 2) g.lineTo(p[i], p[i + 1]);
    g.stroke();
    if (r.dash) g.setLineDash([]);
  }
  /**
   * Strokes the points of p from index `from` as dashes, starting `phase` pt into the pattern.
   * The live stroke is drawn a few points at a time, and Safari does not apply lineDashOffset to
   * continue the pattern between those pieces, so the dashes are cut here instead.
   */
  function strokeDashed(g: CanvasRenderingContext2D, p: number[], from: number, phase: number, pat: number[]) {
    const total = pat.reduce((a, b) => a + b, 0);
    let t = phase % total, k = 0;               // t: distance into pattern element k
    while (t >= pat[k]) { t -= pat[k]; k = (k + 1) % pat.length; }
    g.beginPath();
    if (k % 2 === 0) g.moveTo(p[from], p[from + 1]);
    for (let i = from; i + 3 < p.length; i += 2) {
      const x0 = p[i], y0 = p[i + 1], dx = p[i + 2] - x0, dy = p[i + 3] - y0, L = Math.hypot(dx, dy);
      let d = 0;
      while (L - d > pat[k] - t) {               // pattern element k ends inside this segment
        d += pat[k] - t; t = 0; k = (k + 1) % pat.length;
        const x = x0 + dx * d / L, y = y0 + dy * d / L;
        if (k % 2 === 1) g.lineTo(x, y); else g.moveTo(x, y);
      }
      t += L - d;
      if (k % 2 === 0) g.lineTo(p[i + 2], p[i + 3]);
    }
    g.stroke();
  }
  // The live highlighter goes on the overlay, opaque (see styleInk): the overlay's CSS opacity and
  // multiply blend make it look like it lies beneath the ink, and segment joints do not darken.
  // Only the new segments are drawn; a dashed stroke keeps its dash phase from the length so far.
  function drawLive(from: number) {
    const r = { p: cur!, ...curInk }, phase = from === 0 ? 0 : curLen;
    if (curInk.tool === 'pen') drawPts(ctx, r, from, phase, curShow);
    else {
      if (from === 0) { ov.style.display = ''; octx.setTransform(1, 0, 0, 1, 0, 0); octx.clearRect(0, 0, ov.width, ov.height); }
      drawPts(octx, r, from, phase, curShow); octx.globalAlpha = 1;
    }
    curLen = phase + polyLen(cur!, from);
  }
  function drawRemotes() {
    const hl = [...remote.values()].filter(r => r.tool === 'hl');
    if (hl.length) {
      let b: Box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
      for (const r of hl)
        for (const p of [r.p, r.tail ?? []])
          for (let i = 0; i + 1 < p.length; i += 2) {
            b = { x0: Math.min(b.x0, p[i] - r.w), y0: Math.min(b.y0, p[i + 1] - r.w), x1: Math.max(b.x1, p[i] + r.w), y1: Math.max(b.y1, p[i + 1] + r.w) };
          }
      viewTransform(ctx);
      hlLayer(ctx, devBox(ctx.getTransform(), b), h => {
        for (const r of hl) { strokePts(h, r, 0); if (r.tail && r.tail.length > 2) strokePts(h, { ...r, p: r.tail }, 0, r.len); }
      });
    }
    for (const r of remote.values())
      if (r.tool === 'pen') { drawPts(ctx, r, 0); if (r.tail && r.tail.length > 2) drawPts(ctx, { ...r, p: r.tail }, 0, r.len); }
  }
  // The points not settled yet (Smoother.tail) are drawn at the tip at once; `tailBox` is where
  // that tail is on the screen (device px), painted back from the tiles before the next tail.
  let tailBox: Box | null = null;
  function drawTail() {
    tailBox = null;
    const t = tip ? smoother?.tail() ?? [] : [];
    if (t.length < 4) return t;
    const g = curInk.tool === 'pen' ? ctx : octx;
    drawPts(g, { p: t, ...curInk }, 0, curLen, curShow); g.globalAlpha = 1;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < t.length; i += 2) {
      x0 = Math.min(x0, t[i]); x1 = Math.max(x1, t[i]); y0 = Math.min(y0, t[i + 1]); y1 = Math.max(y1, t[i + 1]);
    }
    const k = s * dpr, m = curInk.w / 2 * k + 2 * dpr;
    tailBox = { x0: Math.floor(x0 * k + ox * dpr - m), y0: Math.floor(y0 * k + oy * dpr - m),
      x1: Math.ceil(x1 * k + ox * dpr + m), y1: Math.ceil(y1 * k + oy * dpr + m) };
    return t;
  }
  /** Paints the box (device px) as it is without the tail: the tiles, the other screens' strokes and the settled points. */
  function paintBack(b: Box) {
    const live = { p: cur!, ...curInk }, w = b.x1 - b.x0, h = b.y1 - b.y0;
    if (curInk.tool !== 'pen') {
      octx.save(); octx.setTransform(1, 0, 0, 1, 0, 0); octx.clearRect(b.x0, b.y0, w, h);
      octx.beginPath(); octx.rect(b.x0, b.y0, w, h); octx.clip();
      drawPts(octx, live, 0, 0, curShow); octx.restore();
      return;
    }
    ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1;
    ctx.beginPath(); ctx.rect(b.x0, b.y0, w, h); ctx.clip();
    const k = s / base, size = TILE * k;
    if (k !== 1) { ctx.fillStyle = pal.desk; ctx.fillRect(b.x0, b.y0, w, h); }
    for (let iy = Math.floor((b.y0 - oy * dpr) / size); iy <= Math.floor((b.y1 - oy * dpr) / size); iy++)
      for (let ix = Math.floor((b.x0 - ox * dpr) / size); ix <= Math.floor((b.x1 - ox * dpr) / size); ix++) {
        const key = ix + ',' + iy;
        let t = tiles.get(key);
        if (!t) { t = renderTile(ix, iy); tiles.set(key, t); }
        const dx = ox * dpr + ix * size, dy = oy * dpr + iy * size;
        if (k === 1) ctx.drawImage(t, Math.round(dx), Math.round(dy));
        else ctx.drawImage(t, dx, dy, size, size);
      }
    drawRemotes();
    drawPts(ctx, live, 0, 0, curShow);
    ctx.restore();
  }
  function capture(id: number) { try { c.setPointerCapture(id); } catch { /* a pointer that is already gone */ } }
  function isPen(e: PointerEvent) { return e.pointerType === 'pen' || (e.pointerType === 'mouse' && (e.buttons & 1) !== 0); }
  /** The eraser end of a pen, or its barrel button held: erases while used. */
  function isEraserEnd(e: PointerEvent) { return e.pointerType === 'pen' && ((e.buttons & 32) !== 0 || e.button === 5 || (e.buttons & 2) !== 0); }
  function coalesced(e: PointerEvent) {
    const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
    return evs.length ? evs : [e];
  }
  function penDown(e: PointerEvent) {
    const tool = host.tool();
    penId = e.pointerId; capture(e.pointerId);
    momentum = null; touches.clear(); gesture = null;
    const q = toDoc(e.clientX, e.clientY);
    endX = e.clientX; endY = e.clientY;
    if (pick) { pick.a = q; pick.b = q; request(); return; }
    // the tool stays as it is: the next stroke with the tip uses it again
    if (tool.kind === 'eraser' || isEraserEnd(e)) { erasing = q; erased = []; eraserTool = tool.kind === 'eraser' && !isEraserEnd(e); eraseAt(erasing); return; }
    if (tool.kind === 'lasso') { lassoDown(q); return; }
    if (tool.kind === 'laser') { laserId = Math.random().toString(36).slice(2, 10); laserAdd(q, true); return; }
    curId = host.newId();
    if (!curId) { penId = null; return; }
    const ink = { tool: tool.ink, color: tool.color, w: tool.w, ...(tool.dash && { dash: tool.dash, ...(tool.gap !== undefined && { gap: tool.gap }) }) };
    if (tool.kind === 'pen' || tool.kind === 'hl') {
      curInk = ink; curShow = shown(ink.color);
      smooth = host.smooth(); tip = host.tip();
      smoother = new Smoother(SMOOTH_PX / s, !smooth);
      smoother.push(q[0], q[1]);
      cur = smoother.out;
      host.live({ t: 'b', id: curId, p: roundPts(cur), ...curInk });
      drawLive(0);
      return;
    }
    shape = { id: curId, kind: tool.kind, a: q, p: [q[0], q[1]], ...ink };
    request();
  }
  function penMove(e: PointerEvent) {
    if (pick?.a) { pick.b = toDoc(e.clientX, e.clientY); request(); return; }
    if (erasing) {
      for (const ce of coalesced(e)) { const q = toDoc(ce.clientX, ce.clientY); eraseLine(erasing, q); erasing = q; }
      return;
    }
    if (lasso || drag || grab) { lassoMove(coalesced(e).map(ce => toDoc(ce.clientX, ce.clientY))); return; }
    if (laserId) { for (const ce of coalesced(e)) laserAdd(toDoc(ce.clientX, ce.clientY), false); return; }
    if (shape) {
      endX = e.clientX; endY = e.clientY;
      const [x, y] = toDoc(e.clientX, e.clientY);
      shape.p = shapePoints(shape.kind, shape.a[0], shape.a[1], x, y);
      const { id, kind: _k, a: _a, p, ...ink } = shape;
      host.live({ t: 'b', id, p: roundPts(p), ...ink });
      request();
      return;
    }
    if (!cur) return;
    endX = e.clientX; endY = e.clientY;
    const from = cur.length - 2;
    if (tailBox) paintBack(tailBox);   // the old tail goes before anything settles
    for (const ce of coalesced(e)) { const [x, y] = toDoc(ce.clientX, ce.clientY); smoother!.push(x, y); }
    if (cur.length - 2 > from) {
      drawLive(from);
      host.live({ t: 'p', id: curId!, p: roundPts(cur.slice(from + 2)) });
    }
    const t = drawTail();
    if (t.length >= 4) host.live({ t: 't', id: curId!, p: roundPts(t) });
  }
  function penUp() {
    penId = null;
    if (!fingerPen) penUpAt = performance.now();   // palm rejection: only after a real pen
    if (pick?.a) {
      const p = pick; pick = null; request();
      const [a, b] = [p.a!, p.b!];
      const box = { x0: Math.min(a[0], b[0]), y0: Math.min(a[1], b[1]), x1: Math.max(a[0], b[0]), y1: Math.max(a[1], b[1]) };
      p.done((box.x1 - box.x0) * s > 12 && (box.y1 - box.y0) * s > 12 ? box : null);
      return;
    }
    if (erasing) {
      erasing = null;
      const used = erased.length > 0;
      if (used) host.erase(erased);
      erased = [];
      if (used && eraserTool) host.oneDone?.('eraser');
      return;
    }
    if (lasso || drag || grab) { lassoUp(); return; }
    if (laserId) { laserId = null; return; }
    if (shape) {
      const sh = shape; shape = null; request();
      host.live({ t: 'e', id: sh.id });
      if (sh.p.length > 2) host.commit(sh.id, { tool: sh.tool, color: sh.color, w: sh.w, p: roundPts(sh.p), ...(sh.dash && { dash: sh.dash, ...(sh.gap !== undefined && { gap: sh.gap }) }) });
      host.ended?.(endX, endY);
      if (sh.p.length > 2) host.oneDone?.('shape');
      return;
    }
    if (!cur) return;
    const from = cur.length - 2;
    smoother!.finish();
    tailBox = null;   // the last tail is the settled end, drawn over it here
    if (cur.length - 2 > from) { drawLive(from); host.live({ t: 'p', id: curId!, p: roundPts(cur.slice(from + 2)) }); }
    const id = curId!, stroke: Stroke = { ...curInk, p: roundPts(smooth ? simplify(cur, SIMPLIFY_PX / s) : cur) };
    host.live({ t: 'e', id });
    if (curInk.tool === 'hl') { clearOverlay = true; request(); }
    cur = null; curId = null; smoother = null;
    host.commit(id, stroke);   // comes back through apply(), which adds it to the tiles
    host.ended?.(endX, endY);
  }

  // ---------- drawing with a finger ----------
  let fingerPen = false, fingerAt = { x: 0, y: 0 }, fingerT0 = 0;
  /**
   * A finger stroke turned out to be the start of a pinch or a two-finger tap (a second finger
   * came down), or a pen came down: the half-drawn stroke is dropped, not saved as a dot.
   */
  function cancelFinger() {
    fingerPen = false; penId = null;
    if (cur || shape) {
      const id = cur ? curId! : shape!.id;
      host.live({ t: 'x', id }); host.live({ t: 'e', id });   // 'x' drops it at once; older screens drop it after 'e'
      if (cur && curInk.tool === 'hl') clearOverlay = true;
      cur = null; curId = null; shape = null; smoother = null; tailBox = null; request();
    } else if (erasing) {
      erasing = null;
      for (const id of erased) { hidden.delete(id); const st = strokes.get(id); if (st) refresh(st); }
      erased = [];
    } else if (lasso) lasso = null;
    else if (drag || grab) lassoUp();
    else if (laserId) laserId = null;
    else if (pick?.a) { pick.a = undefined; pick.b = undefined; }
    request();
  }

  // ---------- picking a rectangle (pin an area) ----------
  let pick: { a?: number[]; b?: number[]; done: (b: Box | null) => void } | null = null;
  function drawPick() {
    if (!pick?.a) return;
    const [a, b] = [pick.a, pick.b!];
    viewTransform(ctx);
    ctx.globalAlpha = 1; ctx.lineWidth = 2 / s; ctx.strokeStyle = pal.sel; ctx.setLineDash([6 / s, 4 / s]);
    ctx.strokeRect(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]));
    ctx.setLineDash([]);
  }

  // ---------- shapes ----------
  let shape: (Line & { id: string; kind: ShapeKind; a: number[] }) | null = null;

  // ---------- eraser ----------
  function distSeg(px: number, py: number, ax: number, ay: number, bx: number, by: number) {
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
    const t = l2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
    return Math.hypot(px - ax - t * dx, py - ay - t * dy);
  }
  function hits(st: RStroke, x: number, y: number, r: number) {
    if (st.img) return x >= st.x0 && x <= st.x1 && y >= st.y0 && y <= st.y1;
    const p = st.pts, lim = r + st.w / 2;
    let hit = p.length === 2 && Math.hypot(p[0] - x, p[1] - y) < lim;
    for (let i = 2; i < p.length && !hit; i += 2) hit = distSeg(x, y, p[i - 2], p[i - 1], p[i], p[i + 1]) < lim;
    return hit;
  }
  function eraseAt([x, y]: number[]) {
    const r = 8 / s;
    for (const st of query({ x0: x - r, y0: y - r, x1: x + r, y1: y + r })) {
      // the eraser takes ink; images are removed with the lasso
      if (!st.img && hits(st, x, y, r)) { hidden.add(st.id); erased.push(st.id); refresh(st); request(); }
    }
  }
  function eraseLine(a: number[], b: number[]) {
    const step = 4 / s, n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step));
    for (let i = 1; i <= n; i++) eraseAt([a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n]);
  }

  // ---------- lasso ----------
  // A loop selects the items mostly inside it; a tap on an item adds it to the selection or takes
  // it out; a tap on nothing clears. The selection moves by dragging inside its box, resizes with
  // the corner handles (aspect ratio kept, line width kept), rotates with the round handle above.
  let selected: string[] = [];
  const lifted = new Set<string>();   // selected items being dragged: drawn in the frame, not in tiles
  let lasso: number[] | null = null;
  let drag: { x: number; y: number; dx: number; dy: number; moved: boolean } | null = null;
  let grab: { kind: 'scale' | 'rotate'; box: Box; corner: number; a: number[]; m: Matrix; preview: RStroke[] } | null = null;
  const HANDLE_R = 22, ROT_GAP = 30;   // hit radius and distance of the rotate handle above the box, CSS px
  function selBox(): Box | null {
    let b: Box | null = null;
    for (const id of selected) {
      const st = strokes.get(id); if (!st) continue;
      b = b ? { x0: Math.min(b.x0, st.x0), y0: Math.min(b.y0, st.y0), x1: Math.max(b.x1, st.x1), y1: Math.max(b.y1, st.y1) } : { ...st };
    }
    return b;
  }
  function setSelection(ids: string[]) {
    selected = ids.filter(id => strokes.has(id));
    host.selection(selected);
    request();
  }
  /** Handle positions in doc coordinates: 4 corners (clockwise from top left), then the rotate handle. */
  function handles(b: Box): number[][] {
    const m = 6 / s;
    return [[b.x0 - m, b.y0 - m], [b.x1 + m, b.y0 - m], [b.x1 + m, b.y1 + m], [b.x0 - m, b.y1 + m],
      [(b.x0 + b.x1) / 2, b.y0 - m - ROT_GAP / s]];
  }
  function handleAt(b: Box, q: number[]) {
    // inside the box a drag moves the selection, so there the handles are smaller targets
    const inBox = q[0] > b.x0 && q[0] < b.x1 && q[1] > b.y0 && q[1] < b.y1;
    let best = -1, bd = (inBox ? 10 : HANDLE_R) / s;
    handles(b).forEach((h, i) => { const d = Math.hypot(h[0] - q[0], h[1] - q[1]); if (d < bd) { bd = d; best = i; } });
    return best;
  }
  function lift() { for (const id of selected) { lifted.add(id); const st = strokes.get(id); if (st) refresh(st); } request(); }
  function putDown() {
    const down = [...lifted]; lifted.clear();
    for (const id of down) { const st = strokes.get(id); if (st) refresh(st); }
    request();
  }
  /** Starts dragging a handle at q, if there is one; true if it did. */
  function grabAt(q: number[]) {
    const b = selBox(); if (!b) return false;
    const i = handleAt(b, q); if (i < 0) return false;
    grab = { kind: i === 4 ? 'rotate' : 'scale', box: b, corner: i, a: q, m: [1, 0, 0, 1, 0, 0], preview: [] };
    lift();
    return true;
  }
  function lassoDown(q: number[]) {
    if (grabAt(q)) return;
    const b = selBox(), m = 12 / s;
    if (b && q[0] > b.x0 - m && q[0] < b.x1 + m && q[1] > b.y0 - m && q[1] < b.y1 + m) {
      drag = { x: q[0], y: q[1], dx: 0, dy: 0, moved: false };
      lift();
      return;
    }
    lasso = [q[0], q[1]];
    request();
  }
  /** The matrix of a handle dragged to q. */
  function grabMatrix(g: NonNullable<typeof grab>, q: number[]): Matrix {
    const b = g.box, cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
    if (g.kind === 'rotate') {
      let t = Math.atan2(q[1] - cy, q[0] - cx) - Math.atan2(g.a[1] - cy, g.a[0] - cx);
      const right = Math.round(t / (Math.PI / 2)) * (Math.PI / 2);
      if (Math.abs(t - right) < 0.06) t = right;   // snaps to quarter turns
      const co = Math.cos(t), si = Math.sin(t);
      return [co, si, -si, co, cx - co * cx + si * cy, cy - si * cx - co * cy];
    }
    const cs = [[b.x0, b.y0], [b.x1, b.y0], [b.x1, b.y1], [b.x0, b.y1]];
    const corner = cs[g.corner], an = cs[(g.corner + 2) % 4];
    const vx = corner[0] - an[0], vy = corner[1] - an[1], l2 = vx * vx + vy * vy || 1;
    const k = Math.max(4 / Math.max(b.x1 - b.x0, b.y1 - b.y0, 1), ((q[0] - an[0]) * vx + (q[1] - an[1]) * vy) / l2);
    return [k, 0, 0, k, an[0] * (1 - k), an[1] * (1 - k)];
  }
  /** The selected items with matrix m applied (points only; the line width stays). */
  function transformed(m: Matrix): RStroke[] {
    const out: RStroke[] = [];
    for (const id of lifted) {
      const st = strokes.get(id); if (!st) continue;
      if (st.img) {
        const g = st.img, cs = [applyM(m, g.x, g.y), applyM(m, g.x + g.w, g.y), applyM(m, g.x, g.y + g.h), applyM(m, g.x + g.w, g.y + g.h)];
        const x0 = Math.min(...cs.map(c => c[0])), x1 = Math.max(...cs.map(c => c[0]));
        const y0 = Math.min(...cs.map(c => c[1])), y1 = Math.max(...cs.map(c => c[1]));
        out.push({ ...st, img: { ...g, x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, x0, y0, x1, y1 });
        continue;
      }
      const p = new Array<number>(st.pts.length), h = st.w / 2;
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (let i = 0; i < p.length; i += 2) {
        const [x, y] = applyM(m, st.pts[i], st.pts[i + 1]);
        p[i] = x; p[i + 1] = y;
        x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      }
      out.push({ ...st, pts: p, path: makePath(p), x0: x0 - h, y0: y0 - h, x1: x1 + h, y1: y1 + h });
    }
    return out.sort((a, b) => a.seq - b.seq);
  }
  function lassoMove(qs: number[][]) {
    const last = qs[qs.length - 1];
    if (grab) { grab.m = grabMatrix(grab, last); grab.preview = transformed(grab.m); }
    else if (drag) {
      drag.dx = last[0] - drag.x; drag.dy = last[1] - drag.y;
      if (Math.hypot(drag.dx, drag.dy) * s > 6) drag.moved = true;
    } else for (const q of qs) lasso!.push(q[0], q[1]);
    request();
  }
  /** Rounds a matrix for the op; the point `pivot` keeps its place exactly. */
  function roundM(m: Matrix, pivot: number[]): Matrix {
    const r6 = (v: number) => Math.round(v * 1e6) / 1e6, r4 = (v: number) => Math.round(v * 1e4) / 1e4;
    const [px, py] = applyM(m, pivot[0], pivot[1]), a = r6(m[0]), b = r6(m[1]), c = r6(m[2]), d = r6(m[3]);
    return [a, b, c, d, r4(px - a * pivot[0] - c * pivot[1]), r4(py - b * pivot[0] - d * pivot[1])];
  }
  function commitXform(m: Matrix, b: Box) {
    const ids = selected.filter(id => strokes.has(id));
    const mr = roundM(m, [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2]);
    if (ids.length && mr.join() !== '1,0,0,1,0,0') host.xform(ids, mr);
  }
  /** Item under a tap at (x, y), or undefined. */
  function itemAt(x: number, y: number) {
    const r = 8 / s;
    return query({ x0: x - r, y0: y - r, x1: x + r, y1: y + r }).filter(st => hits(st, x, y, r)).pop();
  }
  function tapAt(x: number, y: number) {
    const hit = itemAt(x, y);
    if (!hit) { if (selected.length) setSelection([]); return; }
    setSelection(selected.includes(hit.id) ? selected.filter(id => id !== hit.id) : [...selected, hit.id]);
  }
  function lassoUp() {
    if (grab) {
      const g = grab; grab = null;
      commitXform(g.m, g.box);   // redraws the tiles while the items are still lifted
      putDown();
      return;
    }
    if (drag) {
      const d = drag; drag = null;
      if (!d.moved) { putDown(); tapAt(d.x, d.y); return; }
      const dx = round2(d.dx), dy = round2(d.dy), ids = selected.filter(id => strokes.has(id));
      if ((dx || dy) && ids.length) host.move(ids, dx, dy);
      // The move redraws the tiles while the items are still lifted (left out of the tiles),
      // so draw them into the tiles again, at their new place, once they are put down.
      putDown();
      return;
    }
    const poly = lasso!; lasso = null;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < poly.length; i += 2) {
      x0 = Math.min(x0, poly[i]); x1 = Math.max(x1, poly[i]); y0 = Math.min(y0, poly[i + 1]); y1 = Math.max(y1, poly[i + 1]);
    }
    if ((x1 - x0) * s < 8 && (y1 - y0) * s < 8) { tapAt(poly[0], poly[1]); request(); return; }
    const out: string[] = [];
    for (const st of query({ x0, y0, x1, y1 })) {
      if (st.img) { if (inside(poly, (st.x0 + st.x1) / 2, (st.y0 + st.y1) / 2)) out.push(st.id); continue; }
      // points mostly inside the loop
      let n = 0;
      for (let i = 0; i < st.pts.length; i += 2) if (inside(poly, st.pts[i], st.pts[i + 1])) n++;
      if (n * 2 > st.pts.length / 2) out.push(st.id);
    }
    setSelection(out);
  }
  /** Mirrors the selection about the middle of its box ('h': left-right, 'v': upside down). */
  function mirror(axis: 'h' | 'v') {
    const b = selBox(); if (!b) return;
    const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
    commitXform(axis === 'h' ? [-1, 0, 0, 1, 2 * cx, 0] : [1, 0, 0, -1, 0, 2 * cy], b);
  }
  function drawSelection() {
    if (lasso && lasso.length >= 4) {
      viewTransform(ctx);
      ctx.globalAlpha = 1; ctx.lineWidth = 1.5 / s; ctx.strokeStyle = pal.sel; ctx.setLineDash([6 / s, 4 / s]);
      ctx.beginPath(); ctx.moveTo(lasso[0], lasso[1]);
      for (let i = 2; i < lasso.length; i += 2) ctx.lineTo(lasso[i], lasso[i + 1]);
      ctx.stroke(); ctx.setLineDash([]);
    }
    let b = selBox();
    if (drag && lifted.size) {
      const list = [...lifted].map(id => strokes.get(id)).filter((st): st is RStroke => !!st).sort((a, b) => a.seq - b.seq);
      ctx.setTransform(s * dpr, 0, 0, s * dpr, (ox + drag.dx * s) * dpr, (oy + drag.dy * s) * dpr);
      drawItems(ctx, list);
      if (b) b = { x0: b.x0 + drag.dx, y0: b.y0 + drag.dy, x1: b.x1 + drag.dx, y1: b.y1 + drag.dy };
    }
    if (grab) {
      const list = grab.preview.length ? grab.preview : transformed(grab.m);
      viewTransform(ctx);
      drawItems(ctx, list);
      b = null;
      for (const st of list) b = b ? { x0: Math.min(b.x0, st.x0), y0: Math.min(b.y0, st.y0), x1: Math.max(b.x1, st.x1), y1: Math.max(b.y1, st.y1) } : { ...st };
    }
    if (!b) return;
    const m = 6 / s;
    viewTransform(ctx);
    ctx.globalAlpha = 1; ctx.lineWidth = 1.5 / s; ctx.strokeStyle = pal.sel; ctx.setLineDash([5 / s, 4 / s]);
    ctx.strokeRect(b.x0 - m, b.y0 - m, b.x1 - b.x0 + 2 * m, b.y1 - b.y0 + 2 * m);
    ctx.setLineDash([]);
    if (drag || grab) return;
    // handles: corner squares and the rotate circle on a stem
    const hs = handles(b), r = 7 / s;
    ctx.beginPath(); ctx.moveTo(hs[4][0], hs[0][1]); ctx.lineTo(hs[4][0], hs[4][1] + r); ctx.stroke();
    ctx.fillStyle = '#fff'; ctx.lineWidth = 2 / s;
    for (let i = 0; i < 4; i++) { ctx.fillRect(hs[i][0] - r, hs[i][1] - r, 2 * r, 2 * r); ctx.strokeRect(hs[i][0] - r, hs[i][1] - r, 2 * r, 2 * r); }
    ctx.beginPath(); ctx.arc(hs[4][0], hs[4][1], r + 1 / s, 0, 2 * Math.PI); ctx.fill(); ctx.stroke();
  }

  // ---------- laser pointer (never saved) ----------
  let laserId: string | null = null, laserBuf: number[] = [], laserTimer = 0;
  const laser: { id: string; x: number; y: number; t: number }[] = [];
  function laserAdd(q: number[], first: boolean) {
    laser.push({ id: laserId!, x: q[0], y: q[1], t: performance.now() });
    laserBuf.push(round2(q[0]), round2(q[1]));
    // batched a little, so a fast pen does not flood the room
    if (first || !laserTimer) {
      const send = () => { laserTimer = 0; if (laserBuf.length) { host.live({ t: 'l', id: laserId ?? 'x', p: laserBuf }); laserBuf = []; } };
      if (first) send(); else laserTimer = window.setTimeout(send, 16);
    }
    request();
  }
  function drawLaser(now: number) {
    while (laser.length && now - laser[0].t > LASER_MS) laser.shift();
    if (!laser.length) return false;
    viewTransform(ctx);
    ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = LASER_COLOR;
    for (let i = 1; i < laser.length; i++) {
      const a = laser[i - 1], b = laser[i];
      if (a.id !== b.id) continue;
      const age = (now - b.t) / LASER_MS;
      ctx.globalAlpha = Math.max(0, 1 - age);
      ctx.lineWidth = (5 - 2 * age) / s;
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    }
    const tip = laser[laser.length - 1];
    if (now - tip.t < LASER_MS) {
      ctx.globalAlpha = Math.max(0, 1 - (now - tip.t) / LASER_MS); ctx.fillStyle = LASER_COLOR;
      ctx.beginPath(); ctx.arc(tip.x, tip.y, 4 / s, 0, 2 * Math.PI); ctx.fill();
    }
    ctx.globalAlpha = 1;
    return true;
  }

  // ---------- fingers ----------
  const touches = new Map<number, { x: number; y: number }>();
  // axis: the direction lock of a scroll, decided in its first pixels (y = up/down only, x = sideways only)
  // sx, sy: where it started; lx, ly: where it is now (for a swipe)
  let gesture: { m: { x: number; y: number; d: number }; s0: number; dx: number; dy: number; axis?: 'x' | 'y' | 'free'; sx: number; sy: number; lx: number; ly: number } | null = null;
  let tap: { max: number; t0: number; moved: boolean; x: number; y: number } | null = null;
  let samples: { t: number; x: number; y: number }[] = [];
  let momentum: { vx: number; vy: number; t: number | null } | null = null;
  let lastClick: { t: number; x: number; y: number } | null = null;
  let lastTap: { t: number; x: number; y: number } | null = null, lastTouch = { x: 0, y: 0 };
  function centroid() {
    let x = 0, y = 0;
    for (const p of touches.values()) { x += p.x; y += p.y; }
    const n = touches.size, pts = [...touches.values()];
    const d = n >= 2 ? Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) : 0;
    return { x: x / n, y: y / n, d };
  }
  function anchor() {
    if (!touches.size) { gesture = null; return; }
    const m = centroid();
    gesture = { m, s0: s, dx: (m.x - ox) / s, dy: (m.y - oy) / s, sx: m.x, sy: m.y, lx: m.x, ly: m.y };
  }
  function touchMove() {
    const m = centroid(), g = gesture!, lk = host.locks();
    g.lx = m.x; g.ly = m.y;
    if (touches.size >= 2 && g.m.d > 0 && !lk.zoom) {
      const ns = Math.min(Math.max(g.s0 * m.d / g.m.d, 0.3), 8);
      if (ns !== s) { s = ns; zoomLabel(); }
    }
    // direction lock: a clearly vertical (or sideways) scroll keeps that direction; a pinch or a
    // diagonal scroll stays free. The anchor moves to the deciding point, so the view does not jump.
    if (!g.axis) {
      const ax = Math.abs(m.x - g.m.x), ay = Math.abs(m.y - g.m.y);
      if (g.m.d > 0 && Math.abs(m.d - g.m.d) > 12) g.axis = 'free';
      else if (Math.max(ax, ay) > 12) {
        g.axis = ay > 2 * ax ? 'y' : ax > 2 * ay ? 'x' : 'free';
        if (g.axis === 'y') { g.m = { ...g.m, x: m.x }; g.dx = (m.x - ox) / s; }
        if (g.axis === 'x') { g.m = { ...g.m, y: m.y }; g.dy = (m.y - oy) / s; }
      }
    }
    // pan lock: no sideways scrolling; a pinch zooms about where it started
    const lockX = lk.pan || g.axis === 'y', lockY = g.axis === 'x';
    ox = (lockX ? g.m.x : m.x) - g.dx * s; oy = (lockY ? g.m.y : m.y) - g.dy * s;
    clampView(); localView();
    if (s === base) snap();
    if (tap && (Math.hypot(m.x - g.m.x, m.y - g.m.y) > 10 || (g.m.d > 0 && Math.abs(m.d - g.m.d) > 10))) tap.moved = true;   // a pan or a pinch
    samples.push({ t: performance.now(), x: m.x, y: m.y });
    while (samples.length > 2 && samples[samples.length - 1].t - samples[0].t > 80) samples.shift();
    request();
  }
  function touchEnd(id: number) {
    touches.delete(id);
    if (touches.size) { anchor(); samples = []; return; }
    const now = performance.now();
    if (tap && !tap.moved && now - tap.t0 < 300) {
      if (tap.max === 2) host.gesture('tap2', { x: tap.x, y: tap.y });
      else if (tap.max === 3) host.gesture('tap3', { x: tap.x, y: tap.y });
    } else if (tap && tap.max === 1 && samples.length >= 2) {
      const a = samples[0], b = samples[samples.length - 1], dt = b.t - a.t;
      const axis = gesture?.axis;
      if (dt > 0 && now - b.t < 60) momentum = { vx: host.locks().pan || axis === 'y' ? 0 : (b.x - a.x) / dt, vy: axis === 'x' ? 0 : (b.y - a.y) / dt, t: null };
    }
    // a swipe: one finger, sideways from the start, while sideways scrolling is locked (so the view did not move)
    if (tap?.max === 1 && gesture?.axis === 'x' && host.locks().pan) {
      const dx = gesture.lx - gesture.sx, dy = gesture.ly - gesture.sy;
      if (Math.abs(dx) >= 80 && Math.abs(dx) > 2 * Math.abs(dy)) host.gesture(dx < 0 ? 'swipeL' : 'swipeR');
    }
    // a double tap with one finger: the palette comes there (when it is on)
    if (tap && !tap.moved && tap.max === 1 && now - tap.t0 < 300) {
      const at = samples[0] ?? lastTouch;
      if (lastTap && now - lastTap.t < 400 && Math.hypot(at.x - lastTap.x, at.y - lastTap.y) < 40) { lastTap = null; host.gesture('dtap', { x: at.x, y: at.y }); }
      else lastTap = { t: now, x: at.x, y: at.y };
    } else lastTap = null;
    tap = null; gesture = null; samples = [];
    if (s !== base) { setBase(s); snap(); request(true); } else request();
  }
  function stepMomentum(now: number) {
    if (!momentum) return false;
    if (momentum.t === null) { momentum.t = now; return true; }
    const dt = Math.min(now - momentum.t, 50); momentum.t = now;
    const px = ox, py = oy;
    ox += momentum.vx * dt; oy += momentum.vy * dt;
    clampView(); snap(); localView();
    const f = Math.pow(0.997, dt);
    momentum.vx *= f; momentum.vy *= f;
    if (Math.hypot(momentum.vx, momentum.vy) < 0.02 || (ox === px && oy === py)) { momentum = null; return false; }
    return true;
  }

  // ---------- events ----------
  const on = <K extends keyof HTMLElementEventMap>(t: K, fn: (e: HTMLElementEventMap[K]) => void, o?: AddEventListenerOptions) =>
    c.addEventListener(t, fn as EventListener, o);
  // no browser menu on the page: a two-finger tap (undo) or a long press opens it on touch screens
  on('contextmenu', e => e.preventDefault());
  // no arrow under a pen or a finger (an interactive board, a touch laptop): the tip is the cursor;
  // the mouse keeps its arrow
  const cursorFor = (e: PointerEvent) => {
    const want = e.pointerType === 'mouse' ? '' : 'none';
    if (c.style.cursor !== want) c.style.cursor = want;
  };
  for (const type of ['pointerover', 'pointerdown', 'pointermove'] as const) on(type, cursorFor);
  on('pointerdown', e => {
    if (isPen(e)) {
      if (fingerPen) cancelFinger();
      if (e.pointerType === 'pen') {
        host.penSeen?.();
        // the side button (barrel) held as the pen comes down: its action runs once, and nothing is drawn
        if ((e.buttons & 2) && host.gesture('pen2', { x: e.clientX, y: e.clientY })) {
          penId = e.pointerId; barrel = true; capture(e.pointerId); momentum = null; touches.clear(); gesture = null;
          return;
        }
      }
      if (e.pointerType === 'mouse') {   // a double click is the double tap gesture; a pen double tap is two dots
        const t = performance.now(), l = lastClick;
        lastClick = l && t - l.t < 400 && Math.hypot(e.clientX - l.x, e.clientY - l.y) < 40 ? null : { t, x: e.clientX, y: e.clientY };
        if (!lastClick && host.gesture('dtap', { x: e.clientX, y: e.clientY })) return;
      }
      penDown(e); return;
    }
    if (e.pointerType !== 'touch') return;
    if (fingerPen) {
      // a second finger: the finger stroke was the start of a pinch or a tap; both fingers now pan and zoom
      const first = penId!;
      cancelFinger();
      touches.set(first, { ...fingerAt });
      tap = { max: 1, t0: fingerT0, moved: false, x: fingerAt.x, y: fingerAt.y };
    } else if (penId !== null || performance.now() - penUpAt < 300) return;   // palm while writing
    capture(e.pointerId);
    // a finger can take a handle of the selection too (it never draws)
    if (!touches.size && selected.length && host.tool().kind === 'lasso' && grabAt(toDoc(e.clientX, e.clientY))) {
      penId = e.pointerId; momentum = null; tap = null;
      return;
    }
    momentum = null;
    if (!touches.size && host.fingerDraws?.()) {
      fingerPen = true; fingerAt = { x: e.clientX, y: e.clientY }; fingerT0 = performance.now();
      penDown(e);
      if (penId === null) fingerPen = false;
      return;
    }
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    lastTouch = { x: e.clientX, y: e.clientY };
    if (!tap) tap = { max: 0, t0: performance.now(), moved: false, x: 0, y: 0 };
    tap.max = Math.max(tap.max, touches.size);
    anchor(); samples = [];
    if (gesture && tap.max === touches.size) { tap.x = gesture.m.x; tap.y = gesture.m.y; }
  });
  on('pointermove', e => {
    if (e.pointerId === penId) { if (barrel) return; if (fingerPen) fingerAt = { x: e.clientX, y: e.clientY }; penMove(e); return; }
    const p = touches.get(e.pointerId);
    if (!p || penId !== null) return;
    p.x = e.clientX; p.y = e.clientY;
    touchMove();
  });
  for (const type of ['pointerup', 'pointercancel'] as const)
    on(type, e => {
      if (e.pointerId === penId) {
        if (barrel) { barrel = false; penId = null; penUpAt = performance.now(); return; }
        if (fingerPen && type === 'pointercancel') { cancelFinger(); return; }
        penUp(); fingerPen = false; return;
      }
      if (touches.has(e.pointerId)) touchEnd(e.pointerId);
    });
  let wheelTimer = 0;
  on('wheel', e => {
    e.preventDefault();
    const lk = host.locks();
    if (e.ctrlKey) {
      if (lk.zoom) return;
      const [dx, dy] = toDoc(e.clientX, e.clientY);
      s = Math.min(Math.max(s * Math.exp(-e.deltaY * 0.01), 0.3), 8);
      ox = e.clientX - dx * s; oy = e.clientY - dy * s;
      clearTimeout(wheelTimer);
      wheelTimer = window.setTimeout(() => { setBase(s); snap(); request(true); }, 150);
      zoomLabel();
    } else { if (!lk.pan) ox -= e.deltaX; oy -= e.deltaY; }
    clampView(); if (s === base) snap();
    localView(); request();
  }, { passive: false });
  window.addEventListener('resize', resize);
  window.visualViewport?.addEventListener('resize', resize);

  // ---------- fit width and the zoom label ----------
  /** The view before the last fit to width; Fit width on a fit view goes back to it. */
  let beforeFit: { s: number; ox: number; oy: number } | null = null;
  /** The view right after the last fit; going back is offered only while the view has not moved. */
  let fitView: { s: number; ox: number; oy: number } | null = null;
  /** The fit-width view: page width = screen width, page left edge at the screen's left edge. */
  const fitScale = () => W / PAGE_W;
  /** Whether the view is fit to width now (zoom within 2 %, the page filling the width). */
  const isFit = () => Math.abs(s / fitScale() - 1) < 0.02 && Math.abs(ox) < 2;
  const view = () => ({ s, ox, oy });
  function setView() { momentum = null; clampView(); localView(); setBase(s); snap(); request(true); }
  /** Fits the width, keeping the doc point at screen height `y` in place. */
  function fitWidth(y = (H + host.topInset) / 2) {
    if (!isFit()) beforeFit = view();
    const [, dy] = toDoc(0, y);
    s = fitScale(); ox = 0; oy = y - dy * s;
    setView(); fitView = view();
  }
  /**
   * Reset view: A4 pages fit the width, with the top of the page in view just under the toolbar;
   * an infinite canvas goes back to the zoom it opens with, centred, at the same height.
   */
  function resetView() {
    if (layout) {
      const top = layout.top(Math.max(0, Math.min(layout.count - 1, layout.pageAt(toDoc(W / 2, (H + host.topInset) / 2)[1]))));
      if (!isFit()) beforeFit = view();
      s = fitScale(); ox = 0; oy = host.topInset + 8 - top * s;
    } else {
      const [, y0] = toDoc(0, host.topInset);
      s = Math.min((W - 32) / PAGE_W, 3); ox = (W - PAGE_W * s) / 2; oy = host.topInset - y0 * s;
    }
    setView();
  }
  /** Fit width (More menu): fits the width; only right after a fit, with the view not moved since, back to the view before it. */
  function toggleFit(y = (H + host.topInset) / 2) {
    const still = fitView && Math.abs(fitView.oy - oy) < 2 && Math.abs(fitView.s - s) < 1e-6 && Math.abs(fitView.ox - ox) < 2;
    if (isFit() && beforeFit && still) { ({ s, ox, oy } = beforeFit); beforeFit = null; fitView = null; setView(); }
    else fitWidth(y);
  }
  // A small label while zooming; it is in the page only while shown (no layer over the ink).
  let label: HTMLElement | null = null, labelTimer = 0;
  function zoomLabel() {
    if (!label) { label = document.createElement('div'); label.className = 'zoom-label'; label.style.top = host.topInset + 12 + 'px'; document.body.append(label); }
    label.textContent = Math.round(s * 100) + '%';
    clearTimeout(labelTimer);
    labelTimer = window.setTimeout(() => { label?.remove(); label = null; }, 800);
  }

  // ---------- sharing ----------
  const remote = new Map<string, Remote>();   // strokes other screens are drawing now
  let baseTimer = 0;
  function sendView() { host.live({ t: 'v', x0: round2(-ox / s), y0: round2((host.topInset - oy) / s), w: round2(W / s), h: round2((H - host.topInset) / s) }); }
  function showView(v: { x0: number; y0: number; w: number; h: number }) {
    if (penId !== null || touches.size) return;
    const top = host.topInset, ns = Math.min(W / v.w, (H - top) / v.h);
    s = ns; ox = (W - v.w * s) / 2 - v.x0 * s; oy = top + (H - top - v.h * s) / 2 - v.y0 * s;
    momentum = null; follow = v; followCb?.();
    if (s !== base) {
      clearTimeout(baseTimer);
      baseTimer = window.setTimeout(() => { setBase(s); snap(); request(true); }, 150);
    } else snap();
    request();
  }
  function receiveLive(m: LiveMsg) {
    const now = performance.now();
    for (const [id, r] of remote) if (r.ended && now - r.ended > 10_000) remote.delete(id);   // op never came
    switch (m.t) {
      case 'b': {
        if (state.has(m.id)) break;
        // a shape being dragged sends all its points again each time
        const again = remote.has(m.id);
        const r: Remote = { p: m.p, tool: m.tool === 'hl' ? 'hl' : 'pen', color: shown(m.color ?? '#111111'), w: m.w ?? PEN_WIDTH,
          ...(m.dash && { dash: m.dash, gap: cleanGap(m.gap) }), ended: 0, len: 0 };
        r.len = polyLen(r.p, 0);
        remote.set(m.id, r);
        if (r.tool === 'pen' && !again) drawPts(ctx, r, 0); else request();
        break;
      }
      case 'p': {
        const r = remote.get(m.id); if (!r) break;
        const from = r.p.length - 2, phase = r.len; r.p.push(...m.p);
        r.len += polyLen(r.p, from);
        if (r.tool === 'pen') drawPts(ctx, r, from, phase); else request();
        break;
      }
      // the sender's points not settled yet, replaced by the next tail
      case 't': { const r = remote.get(m.id); if (r) { r.tail = m.p; request(); } break; }
      // kept on screen until the finished stroke arrives as an op
      case 'x': if (remote.delete(m.id)) request(); break;
      case 'e': { const r = remote.get(m.id); if (r) { r.ended = now; r.tail = undefined; if (state.has(m.id)) { remote.delete(m.id); request(); } } break; }
      case 'v': showView(m); break;
      case 'l':
        for (let i = 0; i + 1 < m.p.length; i += 2) laser.push({ id: 'r' + m.id, x: m.p[i], y: m.p[i + 1], t: now });
        request();
        break;
    }
  }

  // ---------- state changes ----------
  function apply(changes: Change[]) {
    if (changes.some(ch => 'layout' in ch)) { rebuild(); return; }
    let pagesChanged = false;
    for (const ch of changes) {
      if ('page' in ch) { pagesChanged = true; continue; }
      if (!('id' in ch)) continue;
      const old = removeStroke(ch.id);
      if (old) refresh(old);
      if (ch.visible) {
        hidden.delete(ch.id);
        const hadRemote = remote.delete(ch.id);
        const st = addStroke(ch.id);
        if (st) { refresh(st); if (hadRemote) request(); }
      } else hidden.delete(ch.id);
    }
    if (selected.some(id => !strokes.has(id))) setSelection(selected);
    if (pagesChanged) { setBase(s); request(true); changedAll(); }
    if (changes.length) { updatePages(); request(); }
  }
  /** Pages were inserted, deleted or resized: every item may have moved, so all are placed again. */
  function rebuild() {
    for (const id of [...strokes.keys()]) removeStroke(id);
    grid.clear();
    for (const r of remote.keys()) if (state.has(r)) remote.delete(r);
    for (const e of state.visible()) addStroke(e.id);
    if (selected.some(id => !strokes.has(id))) setSelection(selected);
    layout = look.pages === 'infinite' ? null : state.layout();
    setBase(s); clampView(); request(true); changedAll();
  }
  /** Shows strokes erased locally again when the erase did not become an op. */
  function unhide(ids: string[]) {
    for (const id of ids) { hidden.delete(id); const st = strokes.get(id); if (st) refresh(st); }
    request();
  }
  /** The look of the device changed (Settings > Look): new colours, every tile is drawn again. */
  const onLook = () => { pal = PAPER[colours()]; for (const c of tints.values()) c.width = c.height = 0; tints.clear(); setBase(s); request(true); changedAll(); };
  window.addEventListener('jw-look', onLook);
  function destroy() {
    destroyed = true;
    window.removeEventListener('jw-look', onLook);
    window.removeEventListener('resize', resize);
    window.visualViewport?.removeEventListener('resize', resize);
    c.remove(); ov.remove(); label?.remove();
  }

  for (const e of state.visible()) addStroke(e.id);
  layout = look.pages === 'infinite' ? null : state.layout();
  resize();

  return {
    apply, unhide, receiveLive, destroy,
    stopFollowing() { follow = null; followCb?.(); request(); },
    /** Calls fn when the followed view changes or ends. */
    onFollow(fn: () => void) { followCb = fn; },
    /** Where the followed screen's view lies on this screen, px; null when not following. */
    followRect: () => follow ? { x: follow.x0 * s + ox, y: follow.y0 * s + oy, w: follow.w * s, h: follow.h * s } : null,
    /** Width and height of the view below the toolbar, px. */
    viewport: () => ({ w: W, h: H - host.topInset }),
    /** Zooms by factor f about the middle of the view. */
    zoomBy(f: number) {
      const ns = Math.min(Math.max(s * f, 0.3), 8), cx = W / 2, cy = (H + host.topInset) / 2;
      ox = cx - (cx - ox) * ns / s; oy = cy - (cy - oy) * ns / s; s = ns;
      setView(); zoomLabel();
    },
    /** Draws the view again (a display setting changed). */
    redraw: () => request(),
    /** Selects items (for example pasted ones). */
    select: (ids: string[]) => setSelection(ids),
    mirror,
    selection: () => selected.filter(id => strokes.has(id)),
    /** Size of the visible area below the toolbar, in pt. */
    viewSize: () => ({ w: W / s, h: (H - host.topInset) / s }),
    /** Doc point at the middle of the visible area. */
    center: (): [number, number] => toDoc(W / 2, (H + host.topInset) / 2),
    /** Page kind or background changed. */
    setLook() { look = host.look(); updatePages(); setBase(s); clampView(); request(true); changedAll(); },
    /** Draws doc rectangle `box` into canvas `cv` with the tile renderer (a pinned area). */
    paintRegion(cv: HTMLCanvasElement, box: Box) {
      const g = cv.getContext('2d', { alpha: false })!, k = cv.width / (box.x1 - box.x0);
      g.setTransform(k, 0, 0, k, -box.x0 * k, -box.y0 * k);
      paint(g, box, k);
      g.setLineDash([]);
    },
    /** Calls fn with each doc rectangle whose content changed (null: all); returns the unsubscribe. */
    watch(fn: (b: Box | null) => void) { watchers.add(fn); return () => { watchers.delete(fn); }; },
    /** The next pen or mouse drag picks a rectangle instead of drawing; null if it was too small or cancelled. */
    pickRect(done: (b: Box | null) => void) { pick?.done(null); pick = { done }; request(); },
    cancelPick() { const p = pick; pick = null; p?.done(null); request(); },
    /** Box of the selection in doc coordinates, or null. */
    selectionBox: () => selBox(),
    /** Moves the view so doc rectangle `box` is in the middle of the visible area (zoom stays). */
    goTo(box: Box) {
      ox = W / 2 - (box.x0 + box.x1) / 2 * s;
      oy = (H + host.topInset) / 2 - (box.y0 + box.y1) / 2 * s;
      setView();
    },
    layout: () => layout,
    /** Index of the page at the middle of the view (A4 notes). */
    pageInView: () => layout ? Math.min(layout.count - 1, layout.pageAt(toDoc(W / 2, (H + host.topInset) / 2)[1])) : -1,
    fitWidth: () => fitWidth(),
    toggleFit: () => toggleFit(),
    resetView,
    /** For tests; reading resets the slowest frame time. */
    debug: () => ({ frameMax: (() => { const f = frameMax; frameMax = 0; return f; })(), strokes: strokes.size, remote: remote.size,
      pages: layout?.count ?? 0, pageIds: layout?.ids ?? [], tiles: tiles.size, standIns,
      images: [...bitmaps.entries()].filter(([k, v]) => k.startsWith('img:') && typeof v === 'object').length, s, ox, oy, W, H, selected: selected.length, laser: laser.length,
      toScreen: (x: number, y: number) => [x * s + ox, y * s + oy],
      /** Selection handles in screen px: 4 corners, then the rotate handle. */
      handles: () => { const b = selBox(); return b ? handles(b).map(([x, y]) => [x * s + ox, y * s + oy]) : null; } }),
  };
}

export type Ink = ReturnType<typeof createInk>;
export type { Box };

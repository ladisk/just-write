// Note format and protocol types, shared by the web app and the server.

// Layout in pt: A4 pages stacked vertically with a gap.
export const PAGE_W = 595;
export const PAGE_H = 842;
export const GAP = 24;
export const pageTop = (i: number) => GAP + i * (PAGE_H + GAP);
/** Index of the page a y coordinate falls on (gaps count to the page above). */
export const pageOf = (y: number) => Math.max(0, Math.floor((y - GAP) / (PAGE_H + GAP)));
export const docHeight = (pages: number) => GAP + pages * (PAGE_H + GAP);

/**
 * Page positions when some pages have their own height (a `page` op with `h`, for example a
 * page with a PDF background). All pages are PAGE_W wide; page i starts at
 * GAP + sum over j < i of (h_j + GAP).
 */
export class Layout {
  readonly tops: number[] = [];
  readonly heights: number[] = [];
  constructor(n: number, height: (i: number) => number | undefined) {
    let y = GAP;
    for (let i = 0; i < n; i++) {
      const h = height(i) ?? PAGE_H;
      this.tops.push(y); this.heights.push(h);
      y += h + GAP;
    }
    this.total = y;
  }
  readonly total: number;
  get count() { return this.tops.length; }
  top(i: number) { return i < this.tops.length ? this.tops[i] : this.total + (i - this.tops.length) * (PAGE_H + GAP); }
  /** Index of the page a y coordinate falls on (gaps count to the page above); may be past the last page. */
  pageAt(y: number) {
    if (y >= this.total) return this.tops.length + Math.max(0, Math.floor((y - this.total) / (PAGE_H + GAP)));
    let lo = 0, hi = this.tops.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (this.tops[mid] <= y) lo = mid; else hi = mid - 1; }
    return lo;
  }
}

export type Tool = 'pen' | 'hl';
export const PEN_WIDTH = 1.6;
export const HL_WIDTH = 12;
export const HL_ALPHA = 0.35;
export const HL_COLOR = '#facc15';
export const PEN_COLORS = ['#111111', '#1a56db', '#d92d20', '#16a34a'];

export interface Stroke {
  tool: Tool;
  color: string;
  w: number;
  /** Flat [x, y, x, y, ...] in pt, rounded to 0.01. */
  p: number[];
}

/** An image placed on the canvas; `asset` is the sha256 (hex) of the file. */
export interface Img { asset: string; x: number; y: number; w: number; h: number }

/** Page background from a PDF: page `n` (0-based) of the PDF file `asset`. */
export interface PageBg { asset: string; n: number }

export type Op =
  | { id: string; t: 'add'; stroke: Stroke }
  | { id: string; t: 'img'; img: Img }
  | { id: string; t: 'del'; ids: string[] }
  | { id: string; t: 'undel'; ids: string[] }
  | { id: string; t: 'move'; ids: string[]; dx: number; dy: number }
  | { id: string; t: 'recolor'; ids: string[]; color: string }
  | { id: string; t: 'page'; page: number; h?: number | null; bg?: PageBg | null };

export type PageKind = 'a4' | 'infinite';
export type BgKind = 'blank' | 'lined' | 'grid' | 'dots';
export const BG_KINDS: BgKind[] = ['blank', 'lined', 'grid', 'dots'];
/** Line spacing of lined pages and cell size of grid and dot pages, in pt. */
export const LINE_GAP = 24, GRID_GAP = 20;

export interface NoteMeta {
  id: string;
  title: string;
  created: number;
  changed: number;
  deleted?: boolean;
  /** Folder path, "/"-separated, "" = top level. */
  folder?: string;
  pages?: PageKind;
  bg?: BgKind;
}

export const SHA_RE = /^[0-9a-f]{64}$/;

/** Cleans a folder path: trims each part, drops empty parts; null if a part is not allowed. */
export function cleanFolder(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > 500) return null;
  const parts = v.split('/').map(p => p.trim()).filter(Boolean);
  if (parts.some(p => p === '.' || p === '..' || p.length > 100 || /[\x00-\x1f]/.test(p))) return null;
  return parts.join('/');
}

/** A stroke being drawn (not saved) or a view rectangle, passed through the live room. */
export type LiveMsg =
  | { t: 'b'; id: string; p: number[]; tool?: Tool; color?: string; w?: number }
  | { t: 'p'; id: string; p: number[] }
  | { t: 'e'; id: string }
  | { t: 'v'; x0: number; y0: number; w: number; h: number }
  /** Laser pointer: points of one trail; `id` groups the points of one trail. */
  | { t: 'l'; id: string; p: number[] };

export type Have = Record<string, number>;

export const round2 = (v: number) => Math.round(v * 100) / 100;
export const roundPts = (p: ArrayLike<number>) => Array.from(p, round2);

// Device names and note ids end up in file names, so keep them to a safe set.
export const NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;

export const makeId = (device: string, n: number) => `${device}:${n}`;

/** Splits "<device>:<n>"; null if the id is malformed. */
export function parseId(id: unknown): { device: string; n: number } | null {
  if (typeof id !== 'string') return null;
  const i = id.lastIndexOf(':');
  if (i <= 0) return null;
  const device = id.slice(0, i), n = Number(id.slice(i + 1));
  if (!NAME_RE.test(device) || !Number.isSafeInteger(n) || n < 1 || String(n) !== id.slice(i + 1)) return null;
  return { device, n };
}

const isIdList = (v: unknown): v is string[] =>
  Array.isArray(v) && v.length > 0 && v.length <= 100_000 && v.every(x => parseId(x) !== null);

/** Checks the shape of an op from the network; returns a clean copy or null. */
export function validOp(o: any): Op | null {
  if (!o || typeof o !== 'object' || !parseId(o.id)) return null;
  if (o.t === 'add') {
    const s = o.stroke;
    if (!s || (s.tool !== 'pen' && s.tool !== 'hl')) return null;
    if (typeof s.color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(s.color)) return null;
    if (typeof s.w !== 'number' || !(s.w > 0 && s.w < 100)) return null;
    if (!Array.isArray(s.p) || s.p.length < 2 || s.p.length % 2 || s.p.length > 200_000) return null;
    if (!s.p.every((v: unknown) => typeof v === 'number' && Number.isFinite(v))) return null;
    return { id: o.id, t: 'add', stroke: { tool: s.tool, color: s.color, w: s.w, p: s.p } };
  }
  if ((o.t === 'del' || o.t === 'undel') && isIdList(o.ids)) return { id: o.id, t: o.t, ids: o.ids };
  if (o.t === 'move' && isIdList(o.ids) && isNum(o.dx) && isNum(o.dy))
    return { id: o.id, t: 'move', ids: o.ids, dx: o.dx, dy: o.dy };
  if (o.t === 'recolor' && isIdList(o.ids) && isColor(o.color)) return { id: o.id, t: 'recolor', ids: o.ids, color: o.color };
  if (o.t === 'img') {
    const g = o.img;
    if (!g || typeof g.asset !== 'string' || !SHA_RE.test(g.asset)) return null;
    if (![g.x, g.y].every(isNum) || !(g.w > 0 && g.w < 1e5) || !(g.h > 0 && g.h < 1e5)) return null;
    return { id: o.id, t: 'img', img: { asset: g.asset, x: g.x, y: g.y, w: g.w, h: g.h } };
  }
  if (o.t === 'page') {
    if (!Number.isSafeInteger(o.page) || o.page < 0 || o.page > 10_000) return null;
    const op: Op = { id: o.id, t: 'page', page: o.page };
    if (o.h === null || (typeof o.h === 'number' && o.h > 10 && o.h < 10_000)) op.h = o.h;
    else if (o.h !== undefined) return null;
    if (o.bg === null) op.bg = null;
    else if (o.bg !== undefined) {
      if (!o.bg || typeof o.bg.asset !== 'string' || !SHA_RE.test(o.bg.asset) || !Number.isSafeInteger(o.bg.n) || o.bg.n < 0) return null;
      op.bg = { asset: o.bg.asset, n: o.bg.n };
    }
    if (op.h === undefined && op.bg === undefined) return null;
    return op;
  }
  return null;
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < 1e7;
const isColor = (v: unknown): v is string => typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v);

/** Op ids in a fixed total order (counter, then device), used where the last change wins. */
export function idOrder(a: string, b: string) {
  const pa = parseId(a)!, pb = parseId(b)!;
  return pa.n - pb.n || (pa.device < pb.device ? -1 : pa.device > pb.device ? 1 : 0);
}

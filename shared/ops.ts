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

/** Line type of a stroke; absent = solid. */
export type Dash = 'dash' | 'dot' | 'dashdot';
export const DASHES: Dash[] = ['dash', 'dot', 'dashdot'];
const isDash = (v: unknown): v is Dash => v === 'dash' || v === 'dot' || v === 'dashdot';

/**
 * Dash pattern of a line type, in pt, for a line of width `w` with round caps (a round cap adds
 * w/2 at each end of a dash, so a dash looks w longer and a gap w shorter). The same on screen
 * and in the PDF export. A dot is a dash of length 0.01. `gap` is a factor on the gaps only
 * (the odd entries); the dash lengths stay.
 */
export function dashPattern(dash: Dash | undefined, w: number, gap = 1): number[] {
  if (!dash) return [];
  const u = Math.max(w, 1);
  const pat = dash === 'dot' ? [0.01, 3.5 * u] : dash === 'dash' ? [6 * u, 4.5 * u] : [6 * u, 3.5 * u, 0.01, 3.5 * u];
  return gap === 1 ? pat : pat.map((v, i) => i % 2 ? v * gap : v);
}

export const GAP_MIN = 0.5, GAP_MAX = 4;
/** A gap factor from outside: clamped to 0.5..4 and rounded to 0.1; undefined if it is no number. */
export function cleanGap(v: unknown): number | undefined {
  if (typeof v !== 'number' || !Number.isFinite(v)) return undefined;
  return Math.round(Math.min(GAP_MAX, Math.max(GAP_MIN, v)) * 10) / 10;
}

export interface Stroke {
  tool: Tool;
  color: string;
  w: number;
  /** Flat [x, y, x, y, ...] in pt, rounded to 0.01. */
  p: number[];
  /** Line type; absent = solid. */
  dash?: Dash;
  /** Factor on the gaps of the dash pattern, 0.5..4; absent = 1. */
  gap?: number;
}

/** Affine matrix [a, b, c, d, e, f]: x' = a x + c y + e, y' = b x + d y + f (as in canvas). */
export type Matrix = [number, number, number, number, number, number];
export const applyM = (m: Matrix, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
/** m2 after m1. */
export const mulM = (m2: Matrix, m1: Matrix): Matrix => [
  m2[0] * m1[0] + m2[2] * m1[1], m2[1] * m1[0] + m2[3] * m1[1],
  m2[0] * m1[2] + m2[2] * m1[3], m2[1] * m1[2] + m2[3] * m1[3],
  m2[0] * m1[4] + m2[2] * m1[5] + m2[4], m2[1] * m1[4] + m2[3] * m1[5] + m2[5]];
export function invM(m: Matrix): Matrix {
  const [a, b, c, d, e, f] = m, det = a * d - b * c;
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}

/** An image placed on the canvas; `asset` is the sha256 (hex) of the file. */
/** `tint`: a hex colour; the image is then a shape mask (only its alpha counts) drawn in that colour, mapped for Dark like ink. */
export interface Img { asset: string; x: number; y: number; w: number; h: number; tint?: string }

/** Page background from a PDF: page `n` (0-based) of the PDF file `asset`. */
export interface PageBg { asset: string; n: number }

/**
 * Page id: "#i" is base page i (the page at index i when a note has no page inserted or deleted;
 * strokes on it are in doc coordinates), any other id is the op id of the `pgins` op that made
 * the page (strokes on it have `pg` set and are placed relative to INS_TOP).
 */
export type PageId = string;
/** Top of an inserted page in the coordinates of its strokes: far above page 0, so an older app does not show them. */
export const INS_TOP = -100_000;
export const MAX_PAGES = 10_000;
export const slotId = (i: number): PageId => '#' + i;
/** Index of a base page id ("#3" -> 3); null for an inserted page or a malformed id. */
export function parseSlot(id: unknown): number | null {
  if (typeof id !== 'string') return null;
  const m = /^#(0|[1-9]\d{0,4})$/.exec(id);
  return m && +m[1] <= MAX_PAGES ? +m[1] : null;
}
export const isPageId = (v: unknown): v is PageId => parseSlot(v) !== null || parseId(v) !== null;

export type Op =
  | { id: string; t: 'add'; stroke: Stroke; pg?: string }
  | { id: string; t: 'img'; img: Img; pg?: string }
  | { id: string; t: 'pgins'; after: PageId }
  | { id: string; t: 'pgdel' | 'pgundel'; pages: PageId[] }
  | { id: string; t: 'del'; ids: string[] }
  | { id: string; t: 'undel'; ids: string[] }
  | { id: string; t: 'move'; ids: string[]; dx: number; dy: number }
  | { id: string; t: 'recolor'; ids: string[]; color: string }
  | { id: string; t: 'xform'; ids: string[]; m: Matrix }
  | { id: string; t: 'style'; ids: string[]; w?: number; dash?: Dash | null; gap?: number | null }
  | { id: string; t: 'page'; page: number; h?: number | null; bg?: PageBg | null };

export type PageKind = 'a4' | 'infinite';
export type BgKind = 'blank' | 'lined' | 'grid' | 'dots';
export const BG_KINDS: BgKind[] = ['blank', 'lined', 'grid', 'dots'];
/** Line spacing of lined pages and cell size of grid and dot pages, in pt. */
export const LINE_GAP = 24, GRID_GAP = 20;
/** Range of the per-note line spacing (`bgGap`) and background line width (`bgW`), in pt. */
export const BG_GAP_MIN = 8, BG_GAP_MAX = 80, BG_W_MIN = 0.25, BG_W_MAX = 3;
/** Line spacing of a background kind: the note's `bgGap`, or the default of the kind. */
export const bgStep = (bg: BgKind, gap?: number) => gap ?? (bg === 'lined' ? LINE_GAP : GRID_GAP);
/** A spacing or width from outside, clamped and rounded to 0.25; null clears it; undefined if not a number. */
export function cleanBgNum(v: unknown, min: number, max: number): number | null | undefined {
  if (v === null) return null;
  if (typeof v !== 'number' || !Number.isFinite(v)) return undefined;
  return Math.round(Math.min(max, Math.max(min, v)) * 4) / 4;
}

/** Page numbers: text size, and height of the baseline above the bottom of the page, in pt. */
export const NUM_SIZE = 10, NUM_UP = 20;

export interface NoteMeta {
  id: string;
  title: string;
  created: number;
  changed: number;
  /** In the trash since this time (ms); `true` from older versions means "in the trash, time not known". */
  deleted?: number | boolean;
  /** Folder path, "/"-separated, "" = top level. */
  folder?: string;
  pages?: PageKind;
  bg?: BgKind;
  /** Line spacing of lined pages, cell size of grid and dot pages, in pt; absent = 24 lined, 20 grid and dots. */
  bgGap?: number;
  /** Line width (dot size / 2) of the background in pt; absent = a thin line (1 device px on screen, 0.5 pt in a PDF). */
  bgW?: number;
  /** Page numbers at the bottom of A4 pages, on screen and in the PDF; absent = off. */
  pageNums?: boolean;
  /** The user who owns the note; absent = "owner", the first user. */
  owner?: string;
  /** Sent by the server to a user who does not own the note: the share's mode, and the owner's name. */
  access?: 'read' | 'write';
  ownerName?: string;
}

/** Id of the one whiteboard note (an infinite canvas reached from the notes list). */
export const WHITEBOARD = 'whiteboard';
/** Is this note id a whiteboard: the first user's `whiteboard` or another user's `whiteboard-<id>`? */
export const isWhiteboard = (id: string) => id === WHITEBOARD || id.startsWith(WHITEBOARD + '-');

/** Notes stay in the trash this long, then the server removes them for good. */
export const TRASH_DAYS = 30;
export const DAY_MS = 86_400_000;

/**
 * Text for search: no accents (NFD without combining marks), lower case, and the letters that do
 * not decompose (đ, ł, ø, ß, æ, œ) spelled in plain letters. "Analitična" -> "analiticna".
 */
export function fold(s: string): string {
  return s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[đð]/g, 'd').replace(/ł/g, 'l').replace(/ø/g, 'o').replace(/ß/g, 'ss').replace(/æ/g, 'ae').replace(/œ/g, 'oe').replace(/ı/g, 'i');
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
  | { t: 'b'; id: string; p: number[]; tool?: Tool; color?: string; w?: number; dash?: Dash; gap?: number }
  | { t: 'p'; id: string; p: number[] }
  | { t: 'e'; id: string }
  /** The stroke was dropped (a finger stroke that became a pinch): remove it now. */
  | { t: 'x'; id: string }
  | { t: 'v'; x0: number; y0: number; w: number; h: number; d?: string }
  /** Laser pointer: points of one trail; `id` groups the points of one trail; `ms`, how long it shows (default 1000). */
  | { t: 'l'; id: string; p: number[]; ms?: number }
  /**
   * The sender's pinned areas (all of them; an empty list removes them), shown read-only by a screen
   * that follows the sender. The server adds `d`, the sender's device, to `v` and `n` messages.
   */
  | { t: 'n'; pins: LivePin[]; d?: string };

/**
 * A pinned area as shared: the area in page coordinates (x0..y1), and where its window shows on the
 * sender's screen as fractions of the sender's viewport below the toolbar: left x, top y, width w
 * (the height follows from the area's aspect). `c` = collapsed.
 */
export interface LivePin { id: string; x0: number; y0: number; x1: number; y1: number; x: number; y: number; w: number; c?: 1 }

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
    const stroke: Stroke = { tool: s.tool, color: s.color, w: s.w, p: s.p };
    if (isDash(s.dash)) stroke.dash = s.dash;   // an unknown line type is drawn solid
    const gap = cleanGap(s.gap);
    if (gap !== undefined) stroke.gap = gap;
    if (o.pg !== undefined && !parseId(o.pg)) return null;
    return { id: o.id, t: 'add', stroke, ...(o.pg !== undefined && { pg: o.pg }) };
  }
  if (o.t === 'pgins') return isPageId(o.after) ? { id: o.id, t: 'pgins', after: o.after } : null;
  if (o.t === 'pgdel' || o.t === 'pgundel')
    return Array.isArray(o.pages) && o.pages.length > 0 && o.pages.length <= MAX_PAGES && o.pages.every(isPageId)
      ? { id: o.id, t: o.t, pages: [...o.pages] } : null;
  if ((o.t === 'del' || o.t === 'undel') && isIdList(o.ids)) return { id: o.id, t: o.t, ids: o.ids };
  if (o.t === 'move' && isIdList(o.ids) && isNum(o.dx) && isNum(o.dy))
    return { id: o.id, t: 'move', ids: o.ids, dx: o.dx, dy: o.dy };
  if (o.t === 'recolor' && isIdList(o.ids) && isColor(o.color)) return { id: o.id, t: 'recolor', ids: o.ids, color: o.color };
  if (o.t === 'xform' && isIdList(o.ids) && Array.isArray(o.m) && o.m.length === 6 && o.m.every(isNum)) {
    const m = o.m as Matrix;
    if (!(Math.abs(m[0] * m[3] - m[1] * m[2]) > 1e-9)) return null;   // must not flatten the strokes
    return { id: o.id, t: 'xform', ids: o.ids, m: [...m] };
  }
  if (o.t === 'style' && isIdList(o.ids)) {
    const op: Op = { id: o.id, t: 'style', ids: o.ids };
    if (typeof o.w === 'number' && o.w > 0 && o.w < 100) op.w = o.w;
    else if (o.w !== undefined) return null;
    if (o.dash === null || isDash(o.dash)) op.dash = o.dash;
    else if (o.dash !== undefined) return null;
    if (o.gap === null) op.gap = null;
    else if (cleanGap(o.gap) !== undefined) op.gap = cleanGap(o.gap);
    else if (o.gap !== undefined) return null;
    return op.w === undefined && op.dash === undefined && op.gap === undefined ? null : op;
  }
  if (o.t === 'img') {
    const g = o.img;
    if (!g || typeof g.asset !== 'string' || !SHA_RE.test(g.asset)) return null;
    if (![g.x, g.y].every(isNum) || !(g.w > 0 && g.w < 1e5) || !(g.h > 0 && g.h < 1e5)) return null;
    if (o.pg !== undefined && !parseId(o.pg)) return null;
    if (g.tint !== undefined && !isColor(g.tint)) return null;
    const img: Img = { asset: g.asset, x: g.x, y: g.y, w: g.w, h: g.h };
    if (g.tint !== undefined) img.tint = g.tint;
    return { id: o.id, t: 'img', img, ...(o.pg !== undefined && { pg: o.pg }) };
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

// Note format and protocol types, shared by the web app and the server.

// Layout in pt: A4 pages stacked vertically with a gap.
export const PAGE_W = 595;
export const PAGE_H = 842;
export const GAP = 24;
export const pageTop = (i: number) => GAP + i * (PAGE_H + GAP);
/** Index of the page a y coordinate falls on (gaps count to the page above). */
export const pageOf = (y: number) => Math.max(0, Math.floor((y - GAP) / (PAGE_H + GAP)));
export const docHeight = (pages: number) => GAP + pages * (PAGE_H + GAP);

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

export type Op =
  | { id: string; t: 'add'; stroke: Stroke }
  | { id: string; t: 'del'; ids: string[] }
  | { id: string; t: 'undel'; ids: string[] };

export interface NoteMeta {
  id: string;
  title: string;
  created: number;
  changed: number;
  deleted?: boolean;
}

/** A stroke being drawn (not saved) or a view rectangle, passed through the live room. */
export type LiveMsg =
  | { t: 'b'; id: string; p: number[]; tool?: Tool; color?: string; w?: number }
  | { t: 'p'; id: string; p: number[] }
  | { t: 'e'; id: string }
  | { t: 'v'; x0: number; y0: number; w: number; h: number };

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
  return null;
}

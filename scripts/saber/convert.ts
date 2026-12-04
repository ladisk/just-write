// Reads a Saber note (.sbn2, BSON) and converts it to just-write strokes.
//
// Saber format (sbnVersion 19, see saber lib/data/editor/editor_core_info.dart, page.dart,
// components/canvas/_stroke.dart, image/*.dart):
//   note  {v, p: pattern, b: bg colour, z: [page], a?: inline assets (old)}
//   page  {w, h, s: [stroke], i: [image], b?: background image, q?: typed text}
//   stroke {ty: tool id, c: ARGB int, s: size, p: [binary float32 x, y(, pressure)],
//           ox?, oy?, lt?: line type, ah?: arrowheads, shape?: 'circle' {cx,cy,r} | 'rect' {rl,rt,rw,rh}}
//   image {e: '.png'|'.jpg'|'.pdf'|'.svg', a: asset index (file "<note>.sbn2.<a>"), x, y, w, h,
//          f: BoxFit index, sx, sy, sw, sh: crop, nw, nh: natural size, pdfi: pdf page}

import { createHash } from 'node:crypto';
import { deserialize } from 'bson';
import { PAGE_H, PAGE_W, pageTop, round2, type Stroke } from '../../shared/ops.ts';

export type Bg = 'blank' | 'lined' | 'grid' | 'dots';

/** One image or PDF page to place behind or on a page; turned into ops by a later step. */
export interface Placement {
  page: number;
  /** 'background' = Saber page background (PDF import, "set as background"); 'image' = image placed on the page. */
  layer: 'background' | 'image';
  kind: 'pdf' | 'image';
  /** File extension in Saber, e.g. ".png". */
  ext: string;
  sha256: string;
  /** PDF page number, 0-based as in Saber; null for images. */
  pdfPage: number | null;
  /** Placement in pt, relative to the page's top-left corner. */
  rect: { x: number; y: number; w: number; h: number };
  /** Part of the source image to show, in source pixels; null = whole image. */
  crop: { x: number; y: number; w: number; h: number } | null;
  /** Saber inverts this image in dark mode. */
  invertible: boolean;
}

export interface Asset { sha256: string; bytes: Uint8Array }

export interface Converted {
  strokes: Stroke[];
  placements: Placement[];
  assets: Asset[];
  bg: Bg;
  pages: number;
  report: {
    version: number;
    pattern: string;
    /** Saber page sizes that are not 1000 x 1400, as "w x h" (rounded). */
    oddSizes: string[];
    /** Pages whose ratio differs from A4 (842/595) by more than 1 %. */
    nonA4Pages: number;
    shapes: number;
    arrowheads: number;
    dotted: number;
    pressure: number;
    textPages: number;
    emptyStrokes: number;
    unknownTools: string[];
    alphaDropped: number;
    pointsOffPage: number;
    missingAssets: string[];
  };
}

/** Saber pattern name to our background; music paper has no equivalent. */
export function mapPattern(p: string | undefined): Bg {
  switch (p ?? '') {
    case 'college': case 'college-rtl': case 'lined': case 'cornell': return 'lined';
    case 'grid': return 'grid';
    case 'dots': return 'dots';
    default: return 'blank';
  }
}

const hex2 = (v: number) => v.toString(16).padStart(2, '0');
const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

/** Flutter BoxFit indexes, as stored in image 'f'. */
const FIT = ['fill', 'contain', 'cover', 'fitWidth', 'fitHeight', 'none', 'scaleDown'] as const;

/** Rect of a natural-size image fitted into the page, like Flutter's BoxFit, centred. */
function fitRect(fit: string, nw: number, nh: number, pw: number, ph: number) {
  if (!(nw > 0 && nh > 0)) return { x: 0, y: 0, w: pw, h: ph };
  let w = pw, h = ph;
  const contain = Math.min(pw / nw, ph / nh), cover = Math.max(pw / nw, ph / nh);
  switch (fit) {
    case 'fill': break;
    case 'cover': w = nw * cover; h = nh * cover; break;
    case 'fitWidth': w = pw; h = nh * pw / nw; break;
    case 'fitHeight': h = ph; w = nw * ph / nh; break;
    case 'none': w = nw; h = nh; break;
    case 'scaleDown': { const s = Math.min(1, contain); w = nw * s; h = nh * s; break; }
    default: w = nw * contain; h = nh * contain;
  }
  return { x: (pw - w) / 2, y: (ph - h) / 2, w, h };
}

const toBytes = (v: any): Uint8Array | null => {
  if (!v) return null;
  if (v instanceof Uint8Array) return v;
  if (v._bsontype === 'Binary') return v.buffer;
  if (Array.isArray(v)) return Uint8Array.from(v);
  if (typeof v === 'string') return Buffer.from(v, 'base64');
  return null;
};

/**
 * Converts one Saber note. `readAsset(i)` returns the bytes of the side file "<note>.sbn2.<i>",
 * or null when it is missing.
 */
export function convertSaber(data: Uint8Array, readAsset: (i: number) => Uint8Array | null): Converted {
  const doc = deserialize(data, { promoteBuffers: true }) as any;
  const pagesIn: any[] = Array.isArray(doc.z) ? doc.z : [];
  if (pagesIn.length && Array.isArray(pagesIn[0])) throw new Error('old Saber page format (before v8) is not supported');
  if (Array.isArray(doc.s) && doc.s.length) throw new Error('old Saber format with note-level strokes (before v8) is not supported');
  const inline: any[] | null = Array.isArray(doc.a) ? doc.a : null;

  const r: Converted['report'] = {
    version: doc.v ?? 0, pattern: doc.p ?? '', oddSizes: [], nonA4Pages: 0, shapes: 0, arrowheads: 0, dotted: 0,
    pressure: 0, textPages: 0, emptyStrokes: 0, unknownTools: [], alphaDropped: 0, pointsOffPage: 0, missingAssets: [],
  };
  if (r.version < 13) throw new Error(`Saber file version ${r.version} (points as JSON) is not supported`);

  const strokes: Stroke[] = [];
  const placements: Placement[] = [];
  const assets = new Map<string, Asset>();

  const asset = (img: any): string | null => {
    let bytes: Uint8Array | null = null;
    if (typeof img.a === 'number') bytes = inline ? toBytes(inline[img.a]) : readAsset(img.a);
    else bytes = toBytes(img.b);
    if (!bytes || !bytes.length) { r.missingAssets.push(typeof img.a === 'number' ? `.${img.a}` : 'inline'); return null; }
    const h = sha256(bytes);
    if (!assets.has(h)) assets.set(h, { sha256: h, bytes });
    return h;
  };

  pagesIn.forEach((pg, pi) => {
    const pw: number = pg.w ?? 1000, ph: number = pg.h ?? 1400;
    if (Math.round(pw) !== 1000 || Math.round(ph) !== 1400) r.oddSizes.push(`${Math.round(pw)}x${Math.round(ph)}`);
    if (Math.abs(ph / pw / (PAGE_H / PAGE_W) - 1) > 0.01) r.nonA4Pages++;
    // Fit the page into A4 width (or height, if the page is taller than A4), anchored top-left.
    const k = Math.min(PAGE_W / pw, PAGE_H / ph);
    const top = pageTop(pi);
    const X = (x: number) => round2(x * k), Y = (y: number) => round2(top + y * k);
    if (Array.isArray(pg.q) && pg.q.some((op: any) => typeof op?.insert === 'string' && op.insert.trim())) r.textPages++;

    // Saber draws strokes sorted by tool id (highlighter first), then by highlighter colour.
    const list: any[] = (pg.s ?? []).map((s: any, i: number) => ({ s, i }));
    const toolId = (s: any) => s.ty ?? (s.shape ? 'ShapePen' : 'fountainPen');
    list.sort((a, b) => {
      const ta = toolId(a.s), tb = toolId(b.s);
      if (ta !== tb) return ta < tb ? -1 : 1;
      if (ta === 'Highlighter') { const ca = Number(a.s.c) >>> 0, cb = Number(b.s.c) >>> 0; if (ca !== cb) return ca - cb; }
      return a.i - b.i;
    });

    for (const { s } of list) {
      const ty = toolId(s);
      if (ty === 'LaserPointer' || ty === 'Eraser' || ty === 'Select') continue;
      if (!['Highlighter', 'fountainPen', 'ballpointPen', 'Pencil', 'ShapePen', 'Pen'].includes(ty) && !r.unknownTools.includes(ty)) r.unknownTools.push(ty);
      const tool = ty === 'Highlighter' ? 'hl' : 'pen';
      const c = s.c == null ? 0xff000000 : Number(s.c) >>> 0;
      const alpha = c >>> 24;
      if (tool === 'pen' && alpha < 255) r.alphaDropped++;
      const color = '#' + hex2((c >>> 16) & 255) + hex2((c >>> 8) & 255) + hex2(c & 255);
      const w = Math.min(99, Math.max(0.1, round2((s.s ?? 16) * k)));
      if (s.lt && s.lt !== 'solid') r.dotted++;

      let pts: number[] = []; // Saber page coordinates
      if (s.shape === 'circle') {
        r.shapes++;
        const cx = s.cx ?? 0, cy = s.cy ?? 0, rad = Math.abs(s.r ?? 0);
        const n = Math.min(360, Math.max(24, Math.ceil(2 * Math.PI * rad * k / 2)));
        for (let j = 0; j <= n; j++) pts.push(cx + rad * Math.cos(2 * Math.PI * j / n), cy + rad * Math.sin(2 * Math.PI * j / n));
      } else if (s.shape === 'rect') {
        r.shapes++;
        const l = s.rl ?? 0, t = s.rt ?? 0, rw = s.rw ?? 0, rh = s.rh ?? 0;
        pts = [l, t, l + rw, t, l + rw, t + rh, l, t + rh, l, t];
      } else {
        const ox = s.ox ?? 0, oy = s.oy ?? 0;
        let pressure = false;
        for (const b of s.p ?? []) {
          const bytes = toBytes(b);
          if (!bytes || bytes.length < 8) continue;
          const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
          const x = dv.getFloat32(0, true) + ox, y = dv.getFloat32(4, true) + oy;
          if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
          if (bytes.length >= 12) pressure = true;
          pts.push(x, y);
        }
        if (pressure && s.pe) r.pressure++;
      }
      if (pts.length < 2) { r.emptyStrokes++; continue; }

      // Arrowheads: Saber shortens the shaft and draws filled triangles from the first to the
      // last point (components/canvas/arrowheads.dart). We draw each head as a closed outline.
      const heads: number[][] = [];
      if ((s.ah === 'end' || s.ah === 'both') && !s.shape && pts.length >= 4) {
        const x0 = pts[0], y0 = pts[1], x1 = pts[pts.length - 2], y1 = pts[pts.length - 1];
        const d = Math.hypot(x1 - x0, y1 - y0);
        if (d > 0) {
          r.arrowheads++;
          const size = s.s ?? 16, len = Math.max(size * 5, 16), half = len * 0.45;
          const ux = (x1 - x0) / d, uy = (y1 - y0) / d;
          const head = (tx: number, ty2: number, fx: number, fy: number) => {
            const bx = tx - fx * len, by = ty2 - fy * len, ax = -fy * half, ay = fx * half;
            return [tx, ty2, bx + ax, by + ay, bx - ax, by - ay, tx, ty2];
          };
          heads.push(head(x1, y1, ux, uy));
          if (s.ah === 'both') heads.push(head(x0, y0, -ux, -uy));
          const trim = Math.min(len * 0.6, d / (heads.length + 1));
          pts = [s.ah === 'both' ? x0 + ux * trim : x0, s.ah === 'both' ? y0 + uy * trim : y0, x1 - ux * trim, y1 - uy * trim];
        }
      }

      for (const line of [pts, ...heads]) {
        const p: number[] = new Array(line.length);
        for (let j = 0; j < line.length; j += 2) {
          if (line[j] < 0 || line[j] > pw || line[j + 1] < 0 || line[j + 1] > ph) r.pointsOffPage++;
          p[j] = X(line[j]); p[j + 1] = Y(line[j + 1]);
        }
        strokes.push({ tool, color, w, p });
      }
    }

    const place = (img: any, layer: Placement['layer']) => {
      const h = asset(img);
      if (!h) return;
      const ext = typeof img.e === 'string' ? img.e : '.jpg';
      const kind = ext === '.pdf' ? 'pdf' : 'image';
      let rect;
      if (layer === 'background') {
        const fit = FIT[img.f ?? 1] ?? 'contain';
        const nw = img.nw || img.sw || img.w || 0, nh = img.nh || img.sh || img.h || 0;
        rect = fitRect(fit, nw, nh, pw, ph);
      } else rect = { x: img.x ?? 0, y: img.y ?? 0, w: img.w ?? 0, h: img.h ?? 0 };
      // Saber stores the source rect even when it is the whole image; keep it only for a real crop.
      const whole = !img.sx && !img.sy && (!img.sw || img.sw === img.nw) && (!img.sh || img.sh === img.nh);
      const crop = whole ? null : { x: img.sx ?? 0, y: img.sy ?? 0, w: img.sw || img.nw || 0, h: img.sh || img.nh || 0 };
      placements.push({
        page: pi, layer, kind, ext, sha256: h,
        pdfPage: kind === 'pdf' ? (img.pdfi ?? 0) : null,
        rect: { x: round2(rect.x * k), y: round2(rect.y * k), w: round2(rect.w * k), h: round2(rect.h * k) },
        crop, invertible: img.v ?? true,
      });
    };
    if (pg.b) place(pg.b, 'background');
    for (const img of pg.i ?? []) place(img, 'image');
  });

  return { strokes, placements, assets: [...assets.values()], bg: mapPattern(doc.p), pages: pagesIn.length, report: r };
}


// PDF export: builds a vector PDF of a note with pdf-lib. Loaded with a dynamic import, so
// pdf-lib is not in the startup bundle. Same geometry and colours as the screen (ink.ts).

import {
  LineCapStyle, LineJoinStyle, PDFDocument, PDFPage, StandardFonts, appendBezierCurve, concatTransformationMatrix, drawObject, fill, lineTo,
  moveTo, popGraphicsState, pushGraphicsState, rectangle, setFillingRgbColor, setGraphicsState,
  setDashPattern, setLineCap, setLineJoin, setLineWidth, setStrokingRgbColor, rgb as pdfRgb, stroke, type PDFOperator, type PDFRef,
} from 'pdf-lib';
import { HL_ALPHA, NUM_SIZE, NUM_UP, PAGE_H, PAGE_W, bgStep, dashPattern, type BgKind, type Img, type NoteMeta, type Stroke } from '../shared/ops.ts';
import type { NoteState } from '../shared/state.ts';
import { tracePath } from './curve.ts';
import { DOT_COLOR, LINE_COLOR } from './ink.ts';
import { PAPER } from './look.ts';

/** Margin around the ink of an infinite canvas, in pt. */
const MARGIN = 24;
/** Default background line width and dot size in pt (the screen at 2 device px per pt). */
const BG_LW = 0.5, DOT = 1;
/** Spacing and line width of a note's background. */
interface BgLook { st: number; lw: number; dot: number }

type Box = { x0: number; y0: number; x1: number; y1: number };

export interface PdfOptions {
  background: boolean;
  /** The file of an image asset as JPEG or PNG bytes, or null (the image is left out). */
  image?: (asset: string) => Promise<{ bytes: Uint8Array; type: 'image/jpeg' | 'image/png' } | null>;
}

const rgb = (hex: string): [number, number, number] =>
  [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];

/**
 * Background pattern over doc rectangle `r`, aligned to (ax, ay); the same grid as ink.ts `pattern`.
 * Lines and dots on the edge of `r` are left out (on screen they are cut in half and do not show).
 */
function pattern(bg: BgKind, r: Box, ax: number, ay: number, { st, lw, dot }: BgLook): PDFOperator[] {
  if (bg === 'blank') return [];
  const out: PDFOperator[] = [];
  // first and last grid positions strictly inside (a, b)
  const from = (a: number, o: number, st: number) => o + (Math.floor((a - o) / st) + 1) * st;
  if (bg === 'dots') {
    out.push(setFillingRgbColor(...rgb(DOT_COLOR)));
    for (let y = from(r.y0, ay, st); y < r.y1; y += st)
      for (let x = from(r.x0, ax, st); x < r.x1; x += st)
        out.push(rectangle(x - dot / 2, y - dot / 2, dot, dot));
    out.push(fill());
    return out;
  }
  out.push(setStrokingRgbColor(...rgb(LINE_COLOR)), setLineWidth(lw), setLineCap(LineCapStyle.Butt));
  for (let y = from(r.y0, ay, st); y < r.y1; y += st) out.push(moveTo(r.x0, y), lineTo(r.x1, y));
  if (bg === 'grid')
    for (let x = from(r.x0, ax, st); x < r.x1; x += st) out.push(moveTo(x, r.y0), lineTo(x, r.y1));
  out.push(stroke());
  return out;
}

function strokeOps(s: Stroke): PDFOperator[] {
  const p = s.p, out: PDFOperator[] = [pushGraphicsState()];
  out.push(setStrokingRgbColor(...rgb(s.color)), setLineWidth(s.w),
    setLineCap(LineCapStyle.Round), setLineJoin(LineJoinStyle.Round));
  if (s.dash) out.push(setDashPattern(dashPattern(s.dash, s.w, s.gap), 0));
  tracePath({
    moveTo: (x, y) => out.push(moveTo(x, y)),
    lineTo: (x, y) => out.push(lineTo(x, y)),
    bezierCurveTo: (a, b, c, d, x, y) => out.push(appendBezierCurve(a, b, c, d, x, y)),
  }, p);
  out.push(stroke(), popGraphicsState());
  return out;
}

/** A PNG of the shape (alpha) of an image in colour `color`: tinted images show in their real colour in the PDF. */
async function tintPng(bytes: Uint8Array, color: string): Promise<Uint8Array> {
  const bm = await createImageBitmap(new Blob([bytes as BlobPart], { type: 'image/png' }));
  const cv = document.createElement('canvas'); cv.width = bm.width; cv.height = bm.height;
  const g = cv.getContext('2d')!;
  g.fillStyle = color; g.fillRect(0, 0, cv.width, cv.height);
  g.globalCompositeOperation = 'destination-in'; g.drawImage(bm, 0, 0);
  bm.close();
  const blob = await new Promise<Blob>((res, rej) => cv.toBlob(b => b ? res(b) : rej(new Error('could not encode the image')), 'image/png'));
  return new Uint8Array(await blob.arrayBuffer());
}

interface Item { s?: Stroke; img?: Img; box: Box }

/**
 * Builds the PDF of a note. A4 notes: one PDF page per note page (not the empty page the app
 * keeps after the last one), 1 pt = 1 unit. Infinite canvas: one page around the ink.
 */
export async function buildPdf(state: NoteState, meta: Pick<NoteMeta, 'title' | 'pages' | 'bg' | 'bgGap' | 'bgW' | 'pageNums'> | undefined,
  opts: PdfOptions = { background: true }): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(meta?.title ?? 'Untitled');
  doc.setProducer('just-write'); doc.setCreator('just-write');
  const bg: BgKind = opts.background ? meta?.bg ?? 'blank' : 'blank';
  const look: BgLook = { st: bgStep(bg, meta?.bgGap), lw: meta?.bgW ?? BG_LW, dot: meta?.bgW ? 2 * meta.bgW : DOT };

  const items: Item[] = [];
  const all: Box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  const grow = (box: Box) => {
    all.x0 = Math.min(all.x0, box.x0); all.y0 = Math.min(all.y0, box.y0);
    all.x1 = Math.max(all.x1, box.x1); all.y1 = Math.max(all.y1, box.y1);
  };
  // images: each file embedded once (JPEG and PNG as they are), drawn beneath the ink
  const embedded = new Map<string, PDFRef | null>();   // tinted images are keyed by asset and colour
  for (const e of state.visible()) {
    if (!e.img) continue;
    const g = e.img, box = { x0: g.x, y0: g.y, x1: g.x + g.w, y1: g.y + g.h };
    const key = g.tint ? g.asset + g.tint : g.asset;
    if (!embedded.has(key)) {
      let ref: PDFRef | null = null;
      try {
        const f = await opts.image?.(g.asset);
        if (f && g.tint) ref = (await doc.embedPng(await tintPng(f.bytes, g.tint))).ref;
        else if (f) ref = (f.type === 'image/png' ? await doc.embedPng(f.bytes) : await doc.embedJpg(f.bytes)).ref;
      } catch (err) { console.warn('PDF image:', err); }
      embedded.set(key, ref);
    }
    if (!embedded.get(key)) continue;
    grow(box);
    items.push({ img: g, box });
  }
  for (const e of state.visible()) {
    if (!e.stroke) continue;
    const s = e.stroke, p = s.p, hw = s.w / 2;
    const box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    for (let i = 0; i < p.length; i += 2) {
      box.x0 = Math.min(box.x0, p[i]); box.x1 = Math.max(box.x1, p[i]);
      box.y0 = Math.min(box.y0, p[i + 1]); box.y1 = Math.max(box.y1, p[i + 1]);
    }
    box.x0 -= hw; box.y0 -= hw; box.x1 += hw; box.y1 += hw;
    grow(box);
    items.push({ s, box });
  }

  const hlRef: PDFRef = doc.context.register(doc.context.obj({ Type: 'ExtGState', CA: HL_ALPHA, ca: HL_ALPHA }));

  const font = meta?.pageNums && meta.pages !== 'infinite' ? await doc.embedFont(StandardFonts.Helvetica) : null;

  /** One PDF page showing doc rectangle `r`, with background ops given in doc coordinates; `num`: its page number, beneath the ink. */
  const addPage = (r: Box, bgOps: PDFOperator[], num?: string) => {
    const w = r.x1 - r.x0, h = r.y1 - r.y0;
    const page: PDFPage = doc.addPage([w, h]);
    const hl = page.node.newExtGState('HL', hlRef);
    // doc coordinates: y down from the top left corner of r
    const toDoc = [pushGraphicsState(), concatTransformationMatrix(1, 0, 0, -1, 0, h), concatTransformationMatrix(1, 0, 0, 1, -r.x0, -r.y0)];
    if (num && font) {   // over the lines, beneath the ink, in page coordinates (upright)
      page.pushOperators(...toDoc, ...bgOps, popGraphicsState());
      bgOps = [];
      page.drawText(num, { font, size: NUM_SIZE, color: pdfRgb(...rgb(PAPER.calm.num)), x: (w - font.widthOfTextAtSize(num, NUM_SIZE)) / 2, y: NUM_UP });
    }
    const ops: PDFOperator[] = [...toDoc, ...bgOps];
    const here = items.filter(it => it.box.x0 < r.x1 && it.box.x1 > r.x0 && it.box.y0 < r.y1 && it.box.y1 > r.y0);
    for (const it of here) {
      if (!it.img) continue;
      const g = it.img, name = page.node.newXObject('Im', embedded.get(g.tint ? g.asset + g.tint : g.asset)!);
      // the unit square of the image, flipped back upright in our y-down coordinates
      ops.push(pushGraphicsState(), concatTransformationMatrix(g.w, 0, 0, -g.h, g.x, g.y + g.h), drawObject(name), popGraphicsState());
    }
    // Highlighter beneath pen strokes, as on screen: all of a page's highlights drawn opaque in one
    // transparency group, painted with the highlighter alpha, so overlaps do not darken.
    const hlOps = here.flatMap(it => it.s?.tool === 'hl' ? strokeOps(it.s) : []);
    if (hlOps.length) {
      const form = doc.context.register(doc.context.formXObject(hlOps, {
        BBox: [r.x0, r.y0, r.x1, r.y1], Group: { S: 'Transparency' },
      }));
      ops.push(pushGraphicsState(), setGraphicsState(hl), drawObject(page.node.newXObject('HL', form)), popGraphicsState());
    }
    for (const it of here) if (it.s?.tool === 'pen') ops.push(...strokeOps(it.s));
    ops.push(popGraphicsState());
    page.pushOperators(...ops);
  };

  if (meta?.pages === 'infinite') {
    const r = items.length
      ? { x0: all.x0 - MARGIN, y0: all.y0 - MARGIN, x1: all.x1 + MARGIN, y1: all.y1 + MARGIN }
      : { x0: 0, y0: 0, x1: PAGE_W, y1: PAGE_H };
    addPage(r, pattern(bg, r, 0, 0, look));
  } else {
    // the pages as shown, with inserted and deleted pages; not the empty page after the last
    const layout = state.layout(), n = state.exportCount();
    for (let i = 0; i < n; i++) {
      const top = layout.top(i), ph = layout.heights[i] ?? PAGE_H;
      const r = { x0: 0, y0: top, x1: PAGE_W, y1: top + ph };
      // TODO: PDF page backgrounds (`page` op `bg`) are not rendered yet; such a page stays blank, as on screen.
      const pageBg = state.pageInfo(layout.ids[i]).bg ? 'blank' : bg;
      addPage(r, pattern(pageBg, r, 0, top + (pageBg === 'lined' ? 2 * look.st : 0), look), String(i + 1));
    }
  }
  return doc.save();
}

/** File name for a note title: characters that file systems refuse are replaced. */
export function pdfName(title: string | undefined) {
  const t = (title ?? '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '-').trim().slice(0, 120);
  return (t || 'note') + '.pdf';
}

/**
 * Gives the PDF to the user: the share sheet on a touch device that can share files (iPad
 * Safari and the home-screen app), otherwise a download. `again` is called when the share
 * sheet needs a fresh tap (the tap that started the export has expired); it gets a function
 * to call from that tap.
 */
export async function deliverPdf(bytes: Uint8Array, name: string, again: (share: () => Promise<void>) => void) {
  const blob = new Blob([bytes as BlobPart], { type: 'application/pdf' });
  const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
  let file: File | null = null;
  try { file = new File([blob], name, { type: 'application/pdf' }); } catch { file = null; }
  const canShare = !!file && navigator.maxTouchPoints > 1 && typeof nav.share === 'function'
    && typeof nav.canShare === 'function' && nav.canShare({ files: [file] });
  if (!canShare) { download(blob, name); return; }
  let tries = 0;
  const share = async () => {
    tries++;
    try { await nav.share({ files: [file!], title: name.replace(/\.pdf$/, '') }); }
    catch (e) {
      const n = (e as Error)?.name;
      if (n === 'AbortError') return;   // closed by the user
      if (n === 'NotAllowedError' && tries < 2) { again(share); return; }
      download(blob, name);
    }
  };
  await share();
}

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; a.rel = 'noopener';
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

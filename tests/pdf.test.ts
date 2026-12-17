import { describe, expect, it } from 'vitest';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, decodePDFRawStream, type PDFPage } from 'pdf-lib';
import { GAP, PAGE_H, PAGE_W, type Op } from '../shared/ops.ts';
import { NoteState } from '../shared/state.ts';
import { buildPdf, pdfName } from '../client/pdf.ts';

const pen = (id: string, y: number, x = 50): Op => ({ id, t: 'add', stroke: { tool: 'pen', color: '#1a56db', w: 1.6, p: [x, y, x + 100, y + 20, x + 200, y] } });
const hl = (id: string, y: number): Op => ({ id, t: 'add', stroke: { tool: 'hl', color: '#facc15', w: 12, p: [40, y, 300, y] } });
const note = (ops: Op[]) => { const s = new NoteState(); s.applyAll(ops); return s; };

function content(page: PDFPage) {
  const c = page.node.Contents();
  const streams = c instanceof PDFArray ? c.asArray().map(r => page.doc.context.lookup(r)) : [c];
  return streams.map(s => new TextDecoder().decode(decodePDFRawStream(s as PDFRawStream).decode())).join('\n');
}
const size = (p: PDFPage) => [Math.round(p.getWidth() * 100) / 100, Math.round(p.getHeight() * 100) / 100];

describe('buildPdf', () => {
  it('makes one page per A4 page, with vector strokes', async () => {
    // ink on page 0 and page 2; page 1 is empty but between them
    const s = note([pen('a:1', 100), pen('a:2', GAP + 2 * (PAGE_H + GAP) + 100)]);
    const doc = await PDFDocument.load(await buildPdf(s, { title: 'T', pages: 'a4', bg: 'blank' }));
    expect(doc.getPageCount()).toBe(3);
    for (const p of doc.getPages()) expect(size(p)).toEqual([PAGE_W, PAGE_H]);
    const c0 = content(doc.getPage(0));
    expect(c0).toMatch(/ m\n/); expect(c0).toMatch(/ c\n/); expect(c0).toMatch(/\nS\n/);   // a smooth curve
    expect(c0).toMatch(/1 J\n/); expect(c0).toMatch(/1 j\n/);
    expect(content(doc.getPage(1))).not.toMatch(/ c\n/);
    expect(doc.getTitle()).toBe('T');
  });

  it('uses the page heights set by page ops', async () => {
    const s = note([{ id: 'a:1', t: 'page', page: 1, h: 400 }, pen('a:2', 100)]);
    const doc = await PDFDocument.load(await buildPdf(s, { title: 'T', pages: 'a4' }));
    expect(doc.getPages().map(size)).toEqual([[PAGE_W, PAGE_H], [PAGE_W, 400]]);
  });

  it('writes page numbers at the bottom of A4 pages when the note has them', async () => {
    const s = note([pen('a:1', 100), pen('a:2', GAP + PAGE_H + GAP + 100)]);
    const pages = async (meta: object) => (await PDFDocument.load(await buildPdf(s, { title: 'T', bg: 'lined', ...meta }))).getPages().map(content);
    const on = await pages({ pages: 'a4', pageNums: true });
    expect(on).toHaveLength(2);
    on.forEach((c, i) => {
      expect(c).toContain(`<3${i + 1}> Tj`);   // the digit in hex
      expect(c).toMatch(/1 0 0 1 29\d\.\d+ 20 Tm/);   // the middle of the page, 20 pt up
      expect(c.indexOf('Tj')).toBeGreaterThan(c.indexOf('\nS\n'));   // over the lines
      expect(c.indexOf('Tj')).toBeLessThan(c.indexOf(' c\n'));   // beneath the ink
    });
    for (const c of await pages({ pages: 'a4' })) expect(c).not.toContain('Tj');
    for (const c of await pages({ pages: 'infinite', pageNums: true })) expect(c).not.toContain('Tj');
  });

  it('gives a highlighter an ExtGState with alpha, drawn before the pen', async () => {
    const s = note([pen('a:1', 100), hl('a:2', 110)]);
    const doc = await PDFDocument.load(await buildPdf(s, { title: 'T', pages: 'a4' }));
    const page = doc.getPage(0);
    const c = content(page);
    const name = /\/(\S+) gs\n/.exec(c)![1];
    const gs = page.node.Resources()!.lookup(PDFName.of('ExtGState'), PDFDict);
    const hlState = gs.lookup(PDFName.of(name), PDFDict);
    expect((hlState.get(PDFName.of('CA')) as PDFNumber).asNumber()).toBe(0.35);
    expect((hlState.get(PDFName.of('ca')) as PDFNumber).asNumber()).toBe(0.35);
    expect(c.indexOf(' gs\n')).toBeLessThan(c.lastIndexOf('1.6 w'));
  });

  it('draws all highlights of a page opaque in one transparency group, so overlaps do not darken', async () => {
    const s = note([hl('a:1', 100), hl('a:2', 106), pen('a:3', 100)]);
    const doc = await PDFDocument.load(await buildPdf(s, { title: 'T', pages: 'a4' }));
    const page = doc.getPage(0), c = content(page);
    const dos = [...c.matchAll(/\/(\S+) Do\n/g)].map(m => m[1]);
    expect(dos).toHaveLength(1);
    const xo = page.node.Resources()!.lookup(PDFName.of('XObject'), PDFDict);
    const form = page.doc.context.lookup(xo.get(PDFName.of(dos[0]))) as PDFRawStream;
    expect(form.dict.get(PDFName.of('Subtype'))).toBe(PDFName.of('Form'));
    const group = form.dict.lookup(PDFName.of('Group'), PDFDict);
    expect(group.get(PDFName.of('S'))).toBe(PDFName.of('Transparency'));
    const inner = new TextDecoder().decode(decodePDFRawStream(form).decode());
    expect(inner.split('\n').filter(l => l === 'S')).toHaveLength(2);   // both highlights, no alpha of their own
    expect(inner).not.toMatch(/ gs\n/);
    expect(c.indexOf(' Do\n')).toBeLessThan(c.lastIndexOf('1.6 w'));   // beneath the pen
  });

  it('draws the background pattern only when asked', async () => {
    const s = note([pen('a:1', 100)]);
    const withBg = await PDFDocument.load(await buildPdf(s, { title: 'T', pages: 'a4', bg: 'lined' }));
    const without = await PDFDocument.load(await buildPdf(s, { title: 'T', pages: 'a4', bg: 'lined' }, { background: false }));
    const lines = (d: PDFDocument) => content(d.getPage(0)).split('\n').filter(l => / l$/.test(l)).length;
    expect(lines(withBg) - lines(without)).toBeGreaterThanOrEqual(Math.floor(PAGE_H / 24));
    const dots = await PDFDocument.load(await buildPdf(s, { title: 'T', pages: 'a4', bg: 'dots' }));
    expect(content(dots.getPage(0)).split('\n').filter(l => / re$/.test(l)).length).toBeGreaterThan(1000);
  });

  it('sizes an infinite canvas to the ink plus a margin', async () => {
    const s = note([pen('a:1', -300, -500), pen('a:2', 2000, 1000)]);
    const doc = await PDFDocument.load(await buildPdf(s, { title: 'T', pages: 'infinite', bg: 'grid' }));
    expect(doc.getPageCount()).toBe(1);
    // x from -500 to 1200, y from -300 to 2020, plus half the line width and 24 pt each side
    expect(size(doc.getPage(0))).toEqual([1700 + 1.6 + 48, 2320 + 1.6 + 48]);
  });

  it('skips images and PDF page backgrounds without failing', async () => {
    const sha = 'a'.repeat(64);
    const s = note([{ id: 'a:1', t: 'img', img: { asset: sha, x: 10, y: 10, w: 100, h: 100 } },
      { id: 'a:2', t: 'page', page: 0, bg: { asset: sha, n: 0 } }, pen('a:3', 100)]);
    const doc = await PDFDocument.load(await buildPdf(s, { title: 'T', bg: 'grid' }));
    expect(doc.getPageCount()).toBe(1);
    const empty = await PDFDocument.load(await buildPdf(new NoteState(), undefined));
    expect(empty.getPages().map(size)).toEqual([[PAGE_W, PAGE_H]]);
  });

  it('draws dashed, dotted and dash-dot strokes with a dash pattern; solid ones without', async () => {
    const st = (id: string, y: number, dash?: any): Op => ({ id, t: 'add', stroke: { tool: 'pen', color: '#111111', w: 2, p: [50, y, 300, y], ...(dash && { dash }) } });
    const s = note([st('a:1', 100), st('a:2', 200, 'dash'), st('a:3', 300, 'dot'), st('a:4', 400, 'dashdot'),
      { id: 'a:5', t: 'xform', ids: ['a:2'], m: [1, 0, 0, 1, 0, 10] }]);
    const c = content((await PDFDocument.load(await buildPdf(s, { title: 'T', pages: 'a4' }))).getPage(0));
    const dashes = c.split('\n').filter(l => / d$/.test(l));
    expect(dashes).toEqual(['[12 9] 0 d', '[0.01 7] 0 d', '[12 7 0.01 7] 0 d']);
    expect(c).toMatch(/50 210 m/);   // the xform is in the points
  });

  it('stretches only the gaps of the dash pattern by the stroke gap', async () => {
    const st = (id: string, y: number, dash: any, gap?: number): Op => ({ id, t: 'add', stroke: { tool: 'pen', color: '#111111', w: 2, p: [50, y, 300, y], dash, ...(gap && { gap }) } });
    const s = note([st('a:1', 100, 'dash', 2), st('a:2', 200, 'dot', 0.5), st('a:3', 300, 'dashdot', 2)]);
    const c = content((await PDFDocument.load(await buildPdf(s, { title: 'T', pages: 'a4' }))).getPage(0));
    expect(c.split('\n').filter(l => / d$/.test(l))).toEqual(['[12 18] 0 d', '[0.01 3.5] 0 d', '[12 14 0.01 14] 0 d']);
  });

  it('follows inserted and deleted pages', async () => {
    // ink on base pages 0 and 1; a page inserted after page 0 with a stroke; page 0 deleted
    const s = note([pen('a:1', 100), pen('a:2', GAP + PAGE_H + GAP + 100),
      { id: 'a:3', t: 'pgins', after: '#0' }, { ...pen('a:4', -100_000 + 300), pg: 'a:3' } as Op,
      { id: 'a:5', t: 'pgdel', pages: ['#0'] }]);
    const doc = await PDFDocument.load(await buildPdf(s, { title: 'T', pages: 'a4' }));
    expect(doc.getPageCount()).toBe(2);   // the inserted page, then base page 1
    // each page shifts by its display top; the inserted page is now first (top GAP)
    const c0 = content(doc.getPage(0)), c1 = content(doc.getPage(1));
    expect(c0).toContain(`1 0 0 1 0 -${GAP} cm`);
    expect(c0).toContain(`50 ${GAP + 300} m`);
    expect(c1).toContain(`1 0 0 1 0 -${GAP + PAGE_H + GAP} cm`);
    expect(c1).toContain(`50 ${GAP + PAGE_H + GAP + 100} m`);
  });

  it('uses the line spacing and width of the note', async () => {
    const s = note([pen('a:1', 100)]);
    const lines = async (m: any) => content((await PDFDocument.load(await buildPdf(s, { title: 'T', pages: 'a4', ...m }))).getPage(0))
      .split('\n').filter(l => / l$/.test(l)).length;   // the stroke is curves (c), the lines are the background
    const n24 = await lines({ bg: 'lined' }), n48 = await lines({ bg: 'lined', bgGap: 48 });
    expect(n24).toBeGreaterThanOrEqual(Math.floor(PAGE_H / 24) - 2);
    expect(Math.abs(n48 - n24 / 2)).toBeLessThanOrEqual(1);
    const c = content((await PDFDocument.load(await buildPdf(s, { title: 'T', pages: 'a4', bg: 'grid', bgW: 1.5 }))).getPage(0));
    expect(c).toMatch(/\n1\.5 w\n/);
    expect(content((await PDFDocument.load(await buildPdf(s, { title: 'T', pages: 'a4', bg: 'grid' }))).getPage(0))).toMatch(/\n0\.5 w\n/);
  });

  it('makes a file name from the title', () => {
    expect(pdfName('VD: vaja 1/2')).toBe('VD- vaja 1-2.pdf');
    expect(pdfName('  ')).toBe('note.pdf');
  });

  it('embeds images beneath the ink, upright, and leaves out images it cannot get', async () => {
    const png = Uint8Array.from(Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201ffa1c6c80d0000000049454e44ae426082', 'hex'));
    const A = 'a'.repeat(64), B = 'b'.repeat(64);
    const s = note([{ id: 'a:1', t: 'img', img: { asset: A, x: 100, y: 100, w: 200, h: 50 } },
      { id: 'a:2', t: 'img', img: { asset: B, x: 100, y: 300, w: 20, h: 20 } }, pen('a:3', 120)]);
    const doc = await PDFDocument.load(await buildPdf(s, { title: 'T', pages: 'a4' },
      { background: true, image: async a => a === A ? { bytes: png, type: 'image/png' } : null }));
    const c = content(doc.getPage(0));
    expect(c.match(/ Do\n/g)).toHaveLength(1);
    expect(c).toMatch(/200 0 0 -50 100 150 cm\n\/Im-?\d* Do/);
    expect(c.indexOf(' Do')).toBeLessThan(c.lastIndexOf('\nS\n'));   // the image before the strokes
  });
});

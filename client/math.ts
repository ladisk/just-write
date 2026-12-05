// Solve maths: the selected handwriting is drawn black on white to a PNG, the server (api/math,
// server/math.ts) reads it as LaTeX, the user checks and fixes each expression, the server solves
// them, and the results can be put next to the handwriting as an image or copied as LaTeX.
// LaTeX is drawn with MathJax to SVG (fonts as paths, so it also draws on a canvas in Safari).
// Loaded on first use.

import { mathjax } from 'mathjax-full/js/mathjax.js';
import { TeX } from 'mathjax-full/js/input/tex.js';
import { SVG } from 'mathjax-full/js/output/svg.js';
import { liteAdaptor } from 'mathjax-full/js/adaptors/liteAdaptor.js';
import { RegisterHTMLHandler } from 'mathjax-full/js/handlers/html.js';
import 'mathjax-full/js/input/tex/base/BaseConfiguration.js';
import 'mathjax-full/js/input/tex/ams/AmsConfiguration.js';
import 'mathjax-full/js/input/tex/newcommand/NewcommandConfiguration.js';
import 'mathjax-full/js/input/tex/noundefined/NoUndefinedConfiguration.js';
import type { Stroke } from '../shared/ops.ts';
import { getKey } from './sync.ts';
import { h, modal } from './ui.ts';

/** Margin around the strokes in the image, in pt. */
const PAD = 16;
/** Longest side of the image, in px. */
const MAX_SIDE = 1568;

/** Bounds of the strokes in pt, with half the line width around each point. */
export function strokeBounds(strokes: Stroke[]) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const s of strokes) for (let i = 0; i + 1 < s.p.length; i += 2) {
    const r = s.w / 2;
    x0 = Math.min(x0, s.p[i] - r); y0 = Math.min(y0, s.p[i + 1] - r);
    x1 = Math.max(x1, s.p[i] + r); y1 = Math.max(y1, s.p[i + 1] + r);
  }
  return { x0, y0, x1, y1 };
}

/** The strokes that are writing: highlighter strokes and empty ones are not. */
export const writing = (strokes: Stroke[]) => strokes.filter(s => s.tool !== 'hl' && s.p.length >= 2);

/** Size of the image for bounds of w x h pt: small handwriting enlarged (at most 3x), within MAX_SIDE. */
export function imageScale(w: number, h: number) {
  return Math.min(3, MAX_SIDE / Math.max(w + 2 * PAD, h + 2 * PAD));
}

/** The strokes black on white as a PNG, base64 without the data: prefix. */
export async function selectionPng(strokes: Stroke[]): Promise<string> {
  const b = strokeBounds(strokes);
  const k = imageScale(b.x1 - b.x0, b.y1 - b.y0);
  const cv = document.createElement('canvas');
  cv.width = Math.max(1, Math.ceil((b.x1 - b.x0 + 2 * PAD) * k));
  cv.height = Math.max(1, Math.ceil((b.y1 - b.y0 + 2 * PAD) * k));
  const g = cv.getContext('2d')!;
  g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height);
  g.setTransform(k, 0, 0, k, (PAD - b.x0) * k, (PAD - b.y0) * k);
  g.strokeStyle = '#000'; g.lineCap = 'round'; g.lineJoin = 'round';
  for (const s of strokes) {
    g.lineWidth = s.w;
    g.beginPath();
    g.moveTo(s.p[0], s.p[1]);
    // a dot: a line of length 0 draws nothing with some engines, so make it a tiny one
    if (s.p.length === 2) g.lineTo(s.p[0] + 0.01, s.p[1]);
    for (let i = 2; i + 1 < s.p.length; i += 2) g.lineTo(s.p[i], s.p[i + 1]);
    g.stroke();
  }
  const url = cv.toDataURL('image/png');
  cv.width = cv.height = 0;   // frees the canvas memory at once (iPad Safari)
  return url.slice(url.indexOf(',') + 1);
}

/** `result` as written next to the handwriting: a bare value gets "=", so it reads as the answer. */
export const resultForNote = (result: string) => result.includes('=') ? result : '= ' + result;

// ---------- LaTeX to SVG ----------
const adaptor = liteAdaptor();
RegisterHTMLHandler(adaptor);
const doc = mathjax.document('', {
  InputJax: new TeX({ packages: ['base', 'ams', 'newcommand', 'noundefined'], formatError: (_: unknown, err: Error) => { throw err; } }),
  OutputJax: new SVG({ fontCache: 'none' }),
});

export interface MathSvg { svg: string; w: number; h: number }
/** LaTeX as a standalone SVG; w and h in em. Throws with the TeX error for bad input. */
export function texSvg(tex: string, color = 'currentColor'): MathSvg {
  const node = doc.convert(tex, { display: true });
  let svg = adaptor.innerHTML(node);
  const vb = /viewBox="([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+)"/.exec(svg);
  const w = vb ? Number(vb[3]) / 1000 : 1, hh = vb ? Number(vb[4]) / 1000 : 1;
  svg = svg.replace(/^<svg[^>]*?\swidth="[^"]*"/, m => m.replace(/width="[^"]*"/, `width="${w}em"`))
    .replace(/^<svg[^>]*?\sheight="[^"]*"/, m => m.replace(/height="[^"]*"/, `height="${hh}em"`))
    .replace(/currentColor/g, color);
  if (!/^<svg[^>]*xmlns=/.test(svg)) svg = svg.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
  return { svg, w, h: hh };
}

/** A preview element: the rendered LaTeX, or the TeX error in red. */
function preview(tex: string): HTMLElement {
  const el = h('div', { class: 'math-prev' });
  if (!tex.trim()) return el;
  try { el.innerHTML = texSvg(tex).svg; }
  catch (e) { el.append(h('span', { class: 'math-err' }, (e as Error).message)); }
  return el;
}

/** The SVG drawn to a PNG at `scale` px per em. */
async function svgPng(m: MathSvg, scale: number): Promise<{ bytes: ArrayBuffer; wpx: number; hpx: number }> {
  const img = new Image();
  const url = URL.createObjectURL(new Blob([m.svg], { type: 'image/svg+xml' }));
  try {
    img.src = url;
    await img.decode();
    const pad = Math.round(scale * 0.15);
    const cv = document.createElement('canvas');
    cv.width = Math.ceil(m.w * scale) + 2 * pad; cv.height = Math.ceil(m.h * scale) + 2 * pad;
    cv.getContext('2d')!.drawImage(img, pad, pad, m.w * scale, m.h * scale);
    const blob = await new Promise<Blob>((res, rej) => cv.toBlob(b => b ? res(b) : rej(new Error('could not encode the image')), 'image/png'));
    const out = { bytes: await blob.arrayBuffer(), wpx: cv.width, hpx: cv.height };
    cv.width = cv.height = 0;
    return out;
  } finally { URL.revokeObjectURL(url); }
}

// ---------- the server ----------
interface Solved { input: string; result: string; note?: string }

async function call(body: unknown): Promise<any> {
  let r: Response;
  try {
    r = await fetch(new URL('api/math', location.href).href, {
      method: 'POST', headers: { Authorization: 'Bearer ' + (getKey() ?? ''), 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
  } catch { throw new Error('The server cannot be reached. Try again when online.'); }
  const json = await r.json().catch(() => null);
  if (!r.ok) throw new Error(json?.error || `The server answered with HTTP ${r.status}.`);
  return json;
}

// ---------- the dialog ----------
export interface SolveHost {
  /** Colour of the result image. */
  color: string;
  /** Font size in pt for a result of `lines` lines (about the size of the handwriting). */
  em(lines: number): number;
  /** Puts a PNG of w x h pt next to the selection. */
  insert(png: ArrayBuffer, w: number, h: number): Promise<void>;
}

/** Opens the dialog for the selected strokes. */
export async function solveMaths(strokes: Stroke[], host: SolveHost) {
  const ink = writing(strokes);
  const png = ink.length ? await selectionPng(ink) : '';
  await modal(close => {
    const body = h('div', { class: 'mathbox', 'data-testid': 'mathbox' });
    const buttons = h('div', { class: 'modal-buttons' });
    let alive = true;
    const done = (v: unknown) => { alive = false; close(v); };
    const btn = (label: string, fn: () => void, primary = false) => h('button', { class: primary ? 'primary' : '', onclick: fn }, label);
    const show = (kids: Node[], btns: HTMLElement[]) => { body.replaceChildren(...kids); buttons.replaceChildren(...btns); };
    const busy = (text: string) => show([h('p', { class: 'math-busy' }, h('span', { class: 'spinner' }), text)], [btn('Cancel', () => done(null))]);
    const fail = (msg: string, retry: () => void) => show([h('p', { class: 'math-err' }, msg)], [btn('Cancel', () => done(null)), btn('Try again', retry, true)]);

    let inputs: HTMLInputElement[] = [];
    async function read() {
      if (!png) return fail('The selection has no handwriting.', read);
      busy('Reading handwriting…');
      try {
        const r = await call({ step: 'read', png });
        if (!alive) return;
        if (!r.expressions?.length) return fail('No maths found in the selection.', read);
        confirm(r.expressions);
      } catch (e) { if (alive) fail((e as Error).message, read); }
    }
    function confirm(list: string[]) {
      inputs = list.map(tex => h('input', { type: 'text', value: tex, autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false', class: 'math-tex' }) as HTMLInputElement);
      const rows = inputs.map(input => {
        let prev = preview(input.value);
        const row = h('div', { class: 'math-row' }, prev, input);
        input.addEventListener('input', () => { const p = preview(input.value); prev.replaceWith(p); prev = p; });
        return row;
      });
      show([h('p', {}, 'Check what was read, and fix it if needed:'), ...rows],
        [btn('Cancel', () => done(null)), btn('Read again', read), btn('Solve', solve, true)]);
    }
    async function solve() {
      const list = inputs.map(i => i.value.trim()).filter(Boolean);
      if (!list.length) return;
      busy('Solving…');
      try {
        const r = await call({ step: 'solve', expressions: list });
        if (!alive) return;
        const results: Solved[] = (r.results ?? []).filter((x: Solved) => x && typeof x === 'object');
        if (!results.length) return fail('Nothing could be solved.', solve);
        result(list, results);
      } catch (e) { if (alive) fail((e as Error).message, solve); }
    }
    function result(list: string[], results: Solved[]) {
      const answers = results.filter(r => r.result?.trim()).map(r => resultForNote(r.result.trim()));
      const rows = results.map(r => h('div', { class: 'math-row' }, preview(r.input), r.result?.trim() ? preview(resultForNote(r.result.trim())) : h('div', {}),
        ...(r.note ? [h('div', { class: 'math-note' }, r.note)] : [])));
      const copy = btn('Copy LaTeX', async () => {
        try { await navigator.clipboard.writeText(answers.join('\n')); copy.textContent = 'Copied'; } catch { copy.textContent = 'Could not copy'; }
      });
      const insert = btn('Insert', async () => {
        if (!answers.length) return;
        insert.setAttribute('disabled', '');
        try {
          const tex = answers.length === 1 ? answers[0] : '\\begin{array}{l}' + answers.join(' \\\\ ') + '\\end{array}';
          const m = texSvg(tex, host.color);
          const k = 4;   // px per pt, sharp when zoomed in
          const p = await svgPng(m, host.em(answers.length) * k);
          await host.insert(p.bytes, p.wpx / k, p.hpx / k);
          done(null);
        } catch (e) { insert.removeAttribute('disabled'); fail('The result could not be inserted: ' + (e as Error).message, () => result(list, results)); }
      }, true);
      show([h('p', { class: 'math-warn' }, 'Worked out by an AI model, not computed: check the results.'), ...rows],
        [btn('Back', () => confirm(list)), copy, ...(answers.length ? [insert] : [btn('Close', () => done(null), true)])]);
    }
    read();
    return [h('h2', {}, 'Solve maths'), body, buttons];
  });
}

// The look of this device (Settings > Look): colours and the shape of the note's toolbar, kept in
// localStorage like the other per-device settings (device.ts). Its own small module, because the
// app start applies it before the first paint.

import { HL_ALPHA } from '../shared/ops.ts';

/** A colour set as drawn; the choice can also be Auto (Warm by day, Dark by night, as the device says). */
export type Colours = 'warm' | 'calm' | 'dark';
export type ColourChoice = Colours | 'auto';
export type BarShape = 'full' | 'float';
const CHOICES: ColourChoice[] = ['warm', 'calm', 'dark', 'auto'];
export const colourChoice = (): ColourChoice => {
  const v = localStorage.getItem('jw-colours') as ColourChoice;
  return CHOICES.includes(v) ? v : 'warm';
};
const night = () => typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;
/** The colour set in use: the choice, with Auto resolved from the device. */
export const colours = (): Colours => { const c = colourChoice(); return c === 'auto' ? (night() ? 'dark' : 'warm') : c; };
export const barShape = (): BarShape => localStorage.getItem('jw-bar') === 'float' ? 'float' : 'full';
/** What the ink canvas draws, per colour set: the desk around the pages, the paper, its lines and dots, the selection, the dimming and the highlighter's opacity (the live overlay's is in style.css). The CSS variables of the same sets are in style.css. */
export const PAPER: Record<Colours, { desk: string; paper: string; line: string; dot: string; num: string; shadow: string; sel: string; dim: string; hl: number }> = {
  warm: { desk: '#e9e4db', paper: '#fffdf8', line: '#e6dfd2', dot: '#b9ae9a', num: '#857a6b', shadow: '#5a4a3030', sel: '#1a56db', dim: '#282c348c', hl: HL_ALPHA },
  calm: { desk: '#e8eaee', paper: '#ffffff', line: '#dfe6f3', dot: '#a9b1bf', num: '#737b88', shadow: '#00000028', sel: '#1a56db', dim: '#282c348c', hl: HL_ALPHA },
  dark: { desk: '#141518', paper: '#1f2124', line: '#2e3136', dot: '#4a4e55', num: '#8a9099', shadow: '#00000080', sel: '#7aa7ff', dim: '#000000a6', hl: 0.45 },
};

// ---------- ink colours on a dark page ----------
// Stored colours never change; only what the screen shows does. Black and near-black ink shows
// near-white, other dark colours are mixed with just enough white (same hue) to read on the dark page,
// bright ones stay. Each colour string is worked out once and kept.
let dark = false;
const shownCache = new Map<string, string>();
const lum = (r: number, g: number, b: number) => {
  const f = (v: number) => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};
const MIN_LUM = 0.22;   // contrast about 4.3 : 1 against the dark page
/** The colour to show for ink of colour `c` on the dark page (pure; `shown` caches it). */
export function darkInk(c: string) {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})([0-9a-f]{2})?$/i.exec(c);
  if (!m) return c;
  const x = m[1].length === 3 ? m[1].replace(/./g, '$&$&') : m[1], a = m[2] ?? '';
  const r = parseInt(x.slice(0, 2), 16), g = parseInt(x.slice(2, 4), 16), b = parseInt(x.slice(4, 6), 16);
  const L = lum(r, g, b);
  if (L >= MIN_LUM) return c;
  if (L < 0.02) return '#ececec' + a;
  // mixed with white (the hue stays): the least amount that reaches MIN_LUM
  const mix = (t: number) => [r, g, b].map(v => Math.round(v + (255 - v) * t)) as [number, number, number];
  let lo = 0, hi = 1;
  for (let i = 0; i < 12; i++) { const t = (lo + hi) / 2; if (lum(...mix(t)) < MIN_LUM) lo = t; else hi = t; }
  return '#' + mix(hi).map(v => v.toString(16).padStart(2, '0')).join('') + a;
}
/** The colour the screen shows for a stored ink colour, in the current look (cached per colour). */
export function shown(c: string) {
  if (!dark) return c;
  let v = shownCache.get(c);
  if (v === undefined) shownCache.set(c, v = darkInk(c));
  return v;
}
/** For unit tests: shows ink as on the dark page, or not. */
export const setDarkInk = (on: boolean) => { dark = on; };

let watching = false;
/** Puts the look of this device on the page as body classes; called at start, before the first paint. */
export function applyLook() {
  const c = document.body.classList, k = colours();
  dark = k === 'dark';
  c.toggle('look-warm', k === 'warm'); c.toggle('look-calm', k === 'calm'); c.toggle('look-dark', dark); c.toggle('bar-float', barShape() === 'float');
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? PAPER.dark.desk : '#8a8f98');
  if (!watching && typeof matchMedia === 'function') {   // Auto: follow the device when it switches
    watching = true;
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (colourChoice() === 'auto') setLookChoice({}); });
  }
}
/** Saves a change of look and shows it at once (an open note repaints its ink on the event). */
export function setLookChoice(change: { colours?: ColourChoice; bar?: BarShape }) {
  if (change.colours) localStorage.setItem('jw-colours', change.colours);
  if (change.bar) localStorage.setItem('jw-bar', change.bar);
  applyLook();
  dispatchEvent(new Event('jw-look'));
}

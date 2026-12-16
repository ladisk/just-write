// Pen presets: the user's own pens and highlighters, kept per device in localStorage.
// Also the recently used colours. The editor for them is in style-editor.ts (loaded when opened).

import { shown } from './look.ts';
import { DASHES, HL_COLOR, HL_WIDTH, PEN_COLORS, PEN_WIDTH, cleanGap, dashPattern, type Dash, type Tool } from '../shared/ops.ts';

export interface Preset { id: string; tool: Tool; color: string; w: number; dash?: Dash; gap?: number }

const KEY = 'jw-pens', ACTIVE = 'jw-pen', RECENT = 'jw-recent-colors', RECENT_N = 8;
export const W_MIN = 0.5, W_MAX = 12;

const COLOR_NAMES: Record<string, string> = {
  '#111111': 'Black', '#1a56db': 'Blue', '#d92d20': 'Red', '#16a34a': 'Green', '#facc15': 'Yellow',
};
const DASH_NAMES: Record<Dash, string> = { dash: 'dashed', dot: 'dotted', dashdot: 'centerline' };

const newId = () => Math.random().toString(36).slice(2, 10);

/** The pens of a device that has not changed them. Fixed ids, so the palette and the active pen still find
 * them after a reload (they are stored only once a pen is changed). */
export function defaults(): Preset[] {
  return [...PEN_COLORS.map((color, i) => ({ id: 'd' + (i + 1), tool: 'pen' as Tool, color, w: PEN_WIDTH })),
    { id: 'dh', tool: 'hl', color: HL_COLOR, w: HL_WIDTH }];
}

const valid = (p: any): p is Preset => p && typeof p.id === 'string' && (p.tool === 'pen' || p.tool === 'hl')
  && typeof p.color === 'string' && /^#[0-9a-f]{6}$/i.test(p.color) && typeof p.w === 'number' && p.w > 0 && p.w < 100
  && (p.dash === undefined || (DASHES as unknown[]).includes(p.dash))
  && (p.gap === undefined || cleanGap(p.gap) !== undefined);

export function load(): Preset[] {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    if (Array.isArray(list) && list.length && list.every(valid)) return list;
  } catch { /* fall back to the defaults */ }
  return defaults();
}
export function save(list: Preset[]) { localStorage.setItem(KEY, JSON.stringify(list)); }
export const loadActive = () => localStorage.getItem(ACTIVE);
export const saveActive = (id: string) => localStorage.setItem(ACTIVE, id);
/** A preset from the editor's value (the width rounded to 0.1). */
export const fromStyle = (id: string, v: { tool: Tool; color: string; w: number; dash?: Dash; gap?: number }): Preset =>
  ({ id, tool: v.tool, color: v.color, w: Math.round(v.w * 10) / 10, ...(v.dash && { dash: v.dash, ...(v.gap !== undefined && { gap: v.gap }) }) });
export const copyOf = (p: Preset): Preset => ({ ...p, id: newId() });

export function recent(): string[] {
  try {
    const l = JSON.parse(localStorage.getItem(RECENT) ?? '[]');
    return Array.isArray(l) ? l.filter(c => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c)).slice(0, RECENT_N) : [];
  } catch { return []; }
}
export function addRecent(color: string) {
  localStorage.setItem(RECENT, JSON.stringify([color, ...recent().filter(c => c !== color)].slice(0, RECENT_N)));
}

export const colorName = (c: string) => COLOR_NAMES[c.toLowerCase()] ?? c;
export function label(p: Preset) {
  return `${colorName(p.color)} ${p.tool === 'hl' ? 'highlighter' : 'pen'}${p.dash ? ', ' + DASH_NAMES[p.dash] : ''}`;
}

/** A short line in the preset's colour, width and line type, for its button (SVG, no layout cost). */
export function sample(p: { tool: Tool; color: string; w: number; dash?: Dash; gap?: number }, len = 26) {
  const sw = Math.min(12, Math.max(1.5, p.w * 1.3)), pad = sw / 2 + 2;
  const da = dashPattern(p.dash, Math.max(sw, 2), p.gap).join(' ');
  const el = document.createElement('span');
  el.className = 'sample';
  el.innerHTML = `<svg width="${len}" height="22" viewBox="0 0 ${len} 22" aria-hidden="true"><path d="M${pad} 11H${len - pad}" `
    + `stroke="${shown(p.color)}" stroke-width="${sw}" stroke-linecap="round"${da ? ` stroke-dasharray="${da}"` : ''}`
    + `${p.tool === 'hl' ? ' opacity=".6"' : ''}/></svg>`;
  return el;
}

/**
 * The icon of a pen button: a short wave in the pen's colour. The dash pattern is fixed for the
 * icon and large (not the real pattern, which is too fine at this size), so solid, dashed, dotted
 * and centerline are told apart at a glance. The width shows the pen's width, capped to fit.
 */
export function penIcon(p: { tool: Tool; color: string; w: number; dash?: Dash }) {
  const sw = Math.min(5, Math.max(2, p.w * 1.2)), g = 3 + sw;   // round caps: gaps grow with the width
  const da = p.dash === 'dash' ? `7 ${g}` : p.dash === 'dot' ? `0.01 ${g + 1}` : p.dash === 'dashdot' ? `7 ${g} 0.01 ${g}` : '';
  const el = document.createElement('span');
  el.className = 'sample';
  el.innerHTML = `<svg width="26" height="26" viewBox="0 0 26 26" aria-hidden="true"><path d="M3 17C7 4 12 4 13 13S19 22 23 9" `
    + `fill="none" stroke="${shown(p.color)}" stroke-width="${sw}" stroke-linecap="round" data-dash="${p.dash ?? 'solid'}"`
    + `${da ? ` stroke-dasharray="${da}"` : ''}${p.tool === 'hl' ? ' opacity=".6"' : ''}/></svg>`;
  return el;
}

/** The icon of the palette's colour item: a disc in the colour. */
export function swatchIcon(color: string) {
  const el = document.createElement('span');
  el.className = 'sample';
  el.innerHTML = `<svg width="26" height="26" viewBox="0 0 26 26" aria-hidden="true"><circle cx="13" cy="13" r="9" fill="${shown(color)}" stroke="#0006" stroke-width="1.5"/></svg>`;
  return el;
}

// Per-device settings kept in localStorage, read by the note and by the settings menu of the
// notes list: drawing with a finger, dimming outside the followed view, the floating palette.
// One copy of the keys and the rules, so both screens agree.

import * as pens from './pens.ts';
import { icon } from './ui.ts';
import type { ShapeKind } from './ink.ts';
import type { PaletteSettings } from './palette.ts';

// ---------- drawing with a finger ----------

/**
 * An explicit choice (jw-finger) wins; without one fingers draw on a device that has never shown
 * a pen, and not once a pen has been seen (jw-pen-seen).
 */
export function fingerDraws(penSeen = localStorage.getItem('jw-pen-seen') === '1') {
  const c = localStorage.getItem('jw-finger');
  return c ? c === 'on' : !penSeen;
}
export const setFinger = (on: boolean) => localStorage.setItem('jw-finger', on ? 'on' : 'off');

// ---------- dim outside the followed view ----------

export const dimOn = () => localStorage.getItem('jw-dim') !== 'off';
export const setDim = (on: boolean) => localStorage.setItem('jw-dim', on ? 'on' : 'off');

// ---------- floating palette ----------

const PALETTE = 'jw-palette';
/** Palette settings of this device; off by default (palette.ts is loaded only when on). */
export function paletteSettings(): PaletteSettings {
  let v: any = {};
  try { v = JSON.parse(localStorage.getItem(PALETTE) ?? '{}') ?? {}; } catch { /* defaults */ }
  return { on: v.on === true, keep: v.keep !== false, follow: v.follow === true,
    radius: typeof v.radius === 'number' ? Math.min(600, Math.max(100, v.radius)) : 250,
    dist: typeof v.dist === 'number' ? Math.min(400, Math.max(80, v.dist)) : 180,
    hand: v.hand === 'left' ? 'left' : 'right', tools: Array.isArray(v.tools) ? v.tools.filter((t: unknown) => typeof t === 'string') : [] };
}
export const savePalette = (s: PaletteSettings) => localStorage.setItem(PALETTE, JSON.stringify(s));

export const SHAPE_NAMES: Record<ShapeKind, string> = { line: 'Line', arrow: 'Arrow', rect: 'Rectangle', ellipse: 'Circle or ellipse' };
/** The last used shape, per device: one tap on the shape button picks it again. */
export function lastShape(): ShapeKind {
  const s = localStorage.getItem('jw-shape') as ShapeKind;
  return s in SHAPE_NAMES ? s : 'line';
}

/** Tools and actions the palette can also hold; off until ticked in "Tools in the palette". */
const EXTRA: [string, string, string][] = [
  ['laser', 'Laser pointer', 'laser'], ['line', 'Line', 'line'], ['arrow', 'Arrow', 'arrow'], ['rect', 'Rectangle', 'rect'],
  ['ellipse', 'Circle or ellipse', 'ellipse'], ['undo', 'Undo', 'undo'], ['redo', 'Redo', 'redo'], ['image', 'Insert image', 'image'],
  ['pin', 'Pin area', 'pin'], ['paste', 'Paste', 'paste'], ['follow', 'Follow', 'follow'], ['finger', 'Draw with finger', 'hand'],
  ['addpage', 'Add page', 'pgins'],
];
export const OPTIONAL = [...EXTRA.map(e => e[0]), 'color'];

/** The tools the palette can hold, without their state: the pens, shape, lasso, eraser, then the optional ones. */
export const paletteBase = (presets: pens.Preset[], shape: ShapeKind, color = '#111111') => [
  ...presets.map(p => ({ id: 'pen:' + p.id, label: pens.label(p), icon: pens.penIcon(p) })),
  { id: 'shape', label: 'Shape: ' + SHAPE_NAMES[shape], icon: icon(shape) },
  { id: 'lasso', label: 'Lasso', icon: icon('lasso') },
  { id: 'eraser', label: 'Stroke eraser', icon: icon('eraser') },
  ...EXTRA.map(([id, label, ic]) => ({ id, label, icon: icon(ic) })),
  { id: 'color', label: 'Colour', icon: pens.swatchIcon(color) },
];
/** The ids in the palette: the chosen ones that still exist, or by default all but the optional ones. */
export function paletteIds(s: PaletteSettings, all: string[]) {
  return s.tools.length ? s.tools.filter(t => all.includes(t)) : all.filter(t => !OPTIONAL.includes(t));
}

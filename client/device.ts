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

// ---------- smooth handwriting ----------

/** Read when a stroke starts. Off: the pen's raw points are drawn, sent and saved as they come. */
export const smoothOn = () => localStorage.getItem('jw-smooth') !== 'off';
export const setSmooth = (on: boolean) => localStorage.setItem('jw-smooth', on ? 'on' : 'off');

// ---------- laser pointer ----------

/** How long the laser trail shows, in ms; the choices of Settings > Tools. */
export const LASER_TIMES = [1000, 2000, 3000, 5000];
export function laserMs(): number {
  const v = Number(localStorage.getItem('jw-laser'));
  return LASER_TIMES.includes(v) ? v : 1000;
}
export const setLaserMs = (ms: number) => localStorage.setItem('jw-laser', String(ms));

// ---------- floating palette ----------

const PALETTE = 'jw-palette';
/** Palette settings of this device; off by default (palette.ts is loaded only when on). */
export function paletteSettings(): PaletteSettings {
  let v: any = {};
  try { v = JSON.parse(localStorage.getItem(PALETTE) ?? '{}') ?? {}; } catch { /* defaults */ }
  return { on: v.on === true, keep: v.keep !== false, style: v.style === 'side' ? 'side' : 'float', side: v.side === 'right' ? 'right' : 'left',
    tools: Array.isArray(v.tools) ? v.tools.filter((t: unknown) => typeof t === 'string') : [] };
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

// ---------- defaults for every note, and a note's own view locks ----------

export type LockKind = 'zoom' | 'pan';
export interface ViewDefaults { fit: boolean; zoom: boolean; pan: boolean }
/** The lock keys are the ones the per-device locks had before, so an old choice becomes the default. */
const DEF_KEYS: Record<keyof ViewDefaults, string> = { fit: 'jw-open-fit', zoom: 'jw-zoom-lock', pan: 'jw-pan-lock' };
let defs: ViewDefaults | null = null;
/** "Open at fit width", "Lock zoom", "Scroll up and down only" for notes without their own value; all off by default. */
export const viewDefaults = (): ViewDefaults => defs ??= {
  fit: localStorage.getItem(DEF_KEYS.fit) === 'on', zoom: localStorage.getItem(DEF_KEYS.zoom) === 'on', pan: localStorage.getItem(DEF_KEYS.pan) === 'on',
};
export function setViewDefault(k: keyof ViewDefaults, on: boolean) {
  localStorage.setItem(DEF_KEYS[k], on ? 'on' : 'off');
  defs = { ...viewDefaults(), [k]: on };
}

/** Notes made on this device start with page numbers (list.ts reads the key itself: this file is not in the startup bundle). */
export const newPageNums = () => localStorage.getItem('jw-page-nums') === 'on';
export const setNewPageNums = (on: boolean) => localStorage.setItem('jw-page-nums', on ? 'on' : 'off');

export type OwnLocks = Partial<Record<LockKind, boolean>>;
const OWN = 'jw-note-locks';
/** Each note's own lock values (set by its switches in More > View), by note id; bad entries are dropped. */
export function parseOwnLocks(raw: string | null): Record<string, OwnLocks> {
  let v: any;
  try { v = JSON.parse(raw ?? '{}'); } catch { return {}; }
  const out: Record<string, OwnLocks> = {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  for (const [note, l] of Object.entries<any>(v)) {
    if (!l || typeof l !== 'object') continue;
    const o: OwnLocks = {};
    if (typeof l.zoom === 'boolean') o.zoom = l.zoom;
    if (typeof l.pan === 'boolean') o.pan = l.pan;
    if (Object.keys(o).length) out[note] = o;
  }
  return out;
}
export const ownLocks = (note: string): OwnLocks => parseOwnLocks(localStorage.getItem(OWN))[note] ?? {};
export function setOwnLock(note: string, k: LockKind, on: boolean) {
  const all = parseOwnLocks(localStorage.getItem(OWN));
  all[note] = { ...all[note], [k]: on };
  localStorage.setItem(OWN, JSON.stringify(all));
}
/** The locks in effect: the note's own value, else the default. */
export const effectiveLocks = (own: OwnLocks, d: ViewDefaults = viewDefaults()) => ({ zoom: own.zoom ?? d.zoom, pan: own.pan ?? d.pan });

// ---------- one-shot tools ----------

/** After one shape or one eraser stroke: back to the pen (true) or stay on the tool (false, the default). */
export interface OneShot { shape: boolean; eraser: boolean }
const ONE = 'jw-oneshot';
export function parseOneShot(raw: string | null): OneShot {
  let v: any = {};
  try { v = JSON.parse(raw ?? '{}') ?? {}; } catch { /* defaults */ }
  return { shape: v?.shape === true, eraser: v?.eraser === true };
}
let one: OneShot | null = null;
export const oneShot = () => one ??= parseOneShot(localStorage.getItem(ONE));
export function setOneShot(change: Partial<OneShot>) {
  one = { ...oneShot(), ...change };
  localStorage.setItem(ONE, JSON.stringify(one));
}

// Gesture assignments, per device in localStorage: which action each gesture runs. ink.ts only
// reports which gesture happened; the note gives one callback per action, and `run` looks the
// action up here. Small and free of the DOM, so it is in the note's chunk and in the unit tests.

export type Gesture = 'dtap' | 'tap2' | 'tap3' | 'pen2' | 'swipeL' | 'swipeR';
export type GestureAction = 'none' | 'undo' | 'redo' | 'penEraser' | 'lastTool' | 'eraser' | 'lasso' | 'laser'
  | 'arrow' | 'shape' | 'palette' | 'fit' | 'follow';

/** The gestures in the order of the Settings menu, with their names. */
export const GESTURES: [Gesture, string][] = [
  ['dtap', 'One-finger double tap'], ['tap2', 'Two-finger tap'], ['tap3', 'Three-finger tap'],
  ['pen2', 'Pen side button'], ['swipeL', 'Swipe left'], ['swipeR', 'Swipe right'],
];
/** The actions in the order of the submenu, with their names (also the label shown when one runs). */
export const ACTIONS: [GestureAction, string][] = [
  ['none', 'Nothing'], ['undo', 'Undo'], ['redo', 'Redo'], ['penEraser', 'Pen/eraser switch'], ['lastTool', 'Last tool'],
  ['eraser', 'Eraser'], ['lasso', 'Lasso'], ['laser', 'Laser'], ['arrow', 'Arrow'], ['shape', 'Shape'],
  ['palette', 'Palette here'], ['fit', 'Fit width'], ['follow', 'Follow on/off'],
];
/** Today's behaviour: the double tap brings the palette, two fingers undo, three redo. */
export const DEFAULT_GESTURES: Record<Gesture, GestureAction> = {
  dtap: 'palette', tap2: 'undo', tap3: 'redo', pen2: 'none', swipeL: 'none', swipeR: 'none',
};
/** Swipes have no place on the page, so "Palette here" is not offered for them. */
export const isSwipe = (g: Gesture) => g === 'swipeL' || g === 'swipeR';
export const offers = (g: Gesture, a: GestureAction) => !(a === 'palette' && isSwipe(g));

/** The name of an action for a gesture: with "Nothing" the pen's side button erases while held, as before. */
export function actionName(g: Gesture, a: GestureAction) {
  if (g === 'pen2' && a === 'none') return 'Erase while held';
  return ACTIONS.find(x => x[0] === a)?.[1] ?? a;
}

/** Reads the stored assignments; anything unknown or not offered falls back to the default. */
export function parseGestures(raw: string | null): Record<Gesture, GestureAction> {
  let v: any = {};
  try { v = JSON.parse(raw ?? '{}') ?? {}; } catch { /* defaults */ }
  const out = { ...DEFAULT_GESTURES };
  if (!v || typeof v !== 'object') return out;
  for (const [g] of GESTURES) {
    const a = v[g];
    if (ACTIONS.some(x => x[0] === a) && offers(g, a)) out[g] = a;
  }
  return out;
}

const KEY = 'jw-gestures';
let cache: Record<Gesture, GestureAction> | null = null;
/** The assignments of this device (read once, then kept: ink asks on every gesture). */
export const gestures = () => cache ??= parseGestures(localStorage.getItem(KEY));
export function setGesture(g: Gesture, a: GestureAction) {
  cache = { ...gestures(), [g]: a };
  localStorage.setItem(KEY, JSON.stringify(cache));
}

/**
 * One callback per action. It returns false when it did nothing (e.g. "Palette here" with the
 * palette off), or a label to show instead of the action's name ("Follow off").
 */
export type ActionCallbacks = Record<Exclude<GestureAction, 'none'>, (at?: { x: number; y: number }) => boolean | string | void>;

/**
 * Runs an action. Returns true if it ran; then `shown` gets its name for the short label (not for
 * "Palette here": the palette itself shows that it came).
 */
export function run(a: GestureAction, cbs: ActionCallbacks, at?: { x: number; y: number }, shown?: (label: string) => void) {
  if (a === 'none') return false;
  const r = cbs[a](at);
  if (r === false) return false;
  if (a !== 'palette') shown?.(typeof r === 'string' ? r : actionName('dtap', a));
  return true;
}

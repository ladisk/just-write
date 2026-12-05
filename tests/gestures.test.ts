// Gesture assignments and the per-device settings parsers: defaults, bad input, the dispatcher.
import { describe, expect, it, vi } from 'vitest';
import { effectiveLocks, parseOneShot, parseOwnLocks } from '../client/device.ts';
import { ACTIONS, DEFAULT_GESTURES, GESTURES, actionName, offers, parseGestures, run, type ActionCallbacks } from '../client/gestures.ts';

const callbacks = () => Object.fromEntries(ACTIONS.filter(([a]) => a !== 'none').map(([a]) => [a, vi.fn()])) as unknown as Record<keyof ActionCallbacks, ReturnType<typeof vi.fn>>;

describe('gesture settings', () => {
  it('defaults equal the old behaviour', () => {
    expect(parseGestures(null)).toEqual({ dtap: 'palette', tap2: 'undo', tap3: 'redo', pen2: 'none', swipeL: 'none', swipeR: 'none' });
    expect(parseGestures('not json')).toEqual(DEFAULT_GESTURES);
    expect(parseGestures('[1,2]')).toEqual(DEFAULT_GESTURES);
  });
  it('keeps valid choices and drops unknown ones and "Palette here" on a swipe', () => {
    expect(parseGestures(JSON.stringify({ tap2: 'eraser', tap3: 'bogus', swipeL: 'palette', swipeR: 'undo', x: 'redo' })))
      .toEqual({ ...DEFAULT_GESTURES, tap2: 'eraser', swipeR: 'undo' });
  });
  it('offers "Palette here" only for gestures with a place', () => {
    expect(GESTURES.filter(([g]) => offers(g, 'palette')).map(([g]) => g)).toEqual(['dtap', 'tap2', 'tap3', 'pen2']);
  });
  it('names "Nothing" on the side button for what it does', () => {
    expect(actionName('pen2', 'none')).toBe('Erase while held');
    expect(actionName('tap2', 'none')).toBe('Nothing');
    expect(actionName('tap2', 'penEraser')).toBe('Pen/eraser switch');
  });
});

describe('run', () => {
  it('calls the one callback of the action and shows its name', () => {
    const cbs = callbacks(), shown = vi.fn();
    expect(run('lasso', cbs as unknown as ActionCallbacks, undefined, shown)).toBe(true);
    expect(cbs.lasso).toHaveBeenCalledOnce();
    expect(Object.entries(cbs).filter(([, f]) => f.mock.calls.length).map(([a]) => a)).toEqual(['lasso']);
    expect(shown).toHaveBeenCalledWith('Lasso');
  });
  it('does nothing for "Nothing"', () => {
    const cbs = callbacks(), shown = vi.fn();
    expect(run('none', cbs as unknown as ActionCallbacks, undefined, shown)).toBe(false);
    expect(shown).not.toHaveBeenCalled();
  });
  it('passes the place, and a callback can decline or rename the label', () => {
    const cbs = callbacks(), shown = vi.fn();
    cbs.palette.mockReturnValue(false);
    expect(run('palette', cbs as unknown as ActionCallbacks, { x: 3, y: 4 }, shown)).toBe(false);
    expect(cbs.palette).toHaveBeenCalledWith({ x: 3, y: 4 });
    cbs.palette.mockReturnValue(undefined);
    expect(run('palette', cbs as unknown as ActionCallbacks, { x: 3, y: 4 }, shown)).toBe(true);
    expect(shown).not.toHaveBeenCalled();   // the palette shows itself
    cbs.follow.mockReturnValue('Follow off');
    run('follow', cbs as unknown as ActionCallbacks, undefined, shown);
    expect(shown).toHaveBeenCalledWith('Follow off');
  });
});

describe('device settings', () => {
  it('reads each note\'s own locks and drops bad entries', () => {
    expect(parseOwnLocks(null)).toEqual({});
    expect(parseOwnLocks('{')).toEqual({});
    expect(parseOwnLocks(JSON.stringify({ a: { zoom: true }, b: { pan: false, zoom: 'x' }, c: 5, d: {} }))).toEqual({ a: { zoom: true }, b: { pan: false } });
  });
  it('a note\'s own value wins over the default', () => {
    const d = { fit: false, zoom: true, pan: false };
    expect(effectiveLocks({}, d)).toEqual({ zoom: true, pan: false });
    expect(effectiveLocks({ zoom: false, pan: true }, d)).toEqual({ zoom: false, pan: true });
  });
  it('one-shot tools stay by default', () => {
    expect(parseOneShot(null)).toEqual({ shape: false, eraser: false });
    expect(parseOneShot('{"shape":true,"eraser":"yes"}')).toEqual({ shape: true, eraser: false });
    expect(parseOneShot('nope')).toEqual({ shape: false, eraser: false });
  });
});

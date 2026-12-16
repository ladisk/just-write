// Pinned areas: a part of the note shown live in a small floating window over the note, which
// stays put while the view scrolls. The window is dragged from anywhere, resized from its corner
// (the area's aspect stays), collapsed to a tab on the screen edge, and closed. A tap inside never
// draws. Loaded on first use (a note with pins, or "Pin area").
//
// The area is drawn with the ink view's own tile renderer (ink.paintRegion) into a small canvas,
// and drawn again only when items in it change (ink.watch) or the window is resized.
// Pins are kept per device and per note in localStorage `jw-pins`; nothing is synced. While Follow is
// on, the pins are also sent live (`{t: 'n'}`), only when they change, and a follower shows them
// read-only (initRemotePins below).

import type { LivePin } from '../shared/ops.ts';
import type { Box, Ink } from './ink.ts';
import { h, icon } from './ui.ts';

export interface Pin {
  id: string;
  /** The area, in doc coordinates. */
  x0: number; y0: number; x1: number; y1: number;
  /** A4 notes: the page the area starts on and its offset from the page top, so it follows the page. */
  pg?: string; dy?: number;
  /** Window position and width, CSS px. */
  wx: number; wy: number; ww: number;
  collapsed?: boolean;
}

const KEY = 'jw-pins', MIN_W = 120, HEAD = 30, TOP = 4;

function loadAll(): Record<string, Pin[]> {
  try { const v = JSON.parse(localStorage.getItem(KEY) ?? '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; }
}

const CSS = `
.pin { position: fixed; z-index: 4; background: var(--surface); border: 1px solid var(--line); border-radius: 10px;
  box-shadow: 0 4px 16px #0003; overflow: hidden; touch-action: none; display: flex; flex-direction: column; }
.pin-head { height: ${HEAD}px; flex: none; display: flex; align-items: center; gap: 2px; padding: 0 2px 0 8px;
  background: var(--bar); border-bottom: 1px solid var(--line); font: 600 12px system-ui, sans-serif; color: var(--muted); cursor: grab; }
.pin-head .grow { flex: 1; }
.pin-head button { width: 30px; height: 28px; border: 0; background: none; border-radius: 6px; padding: 0;
  display: inline-flex; align-items: center; justify-content: center; color: var(--text); }
.pin-head button:active { background: var(--hover); }
.pin-head .ico svg { width: 18px; height: 18px; }
.pin canvas { display: block; cursor: grab; }
.pin-remote { pointer-events: none; cursor: default; }
.pin-remote canvas { cursor: default; }
.pin-resize { position: absolute; right: 0; bottom: 0; width: 28px; height: 28px; cursor: nwse-resize;
  background: linear-gradient(135deg, transparent 55%, #9aa3b2 55%, #9aa3b2 62%, transparent 62%, transparent 72%, #9aa3b2 72%, #9aa3b2 79%, transparent 79%); }
.pin-tab { position: fixed; z-index: 4; height: 44px; min-width: 44px; padding: 0 8px; border: 1px solid var(--line);
  background: var(--surface); box-shadow: 0 2px 8px #0003; display: inline-flex; align-items: center; gap: 4px;
  font: 600 13px system-ui, sans-serif; color: var(--text); touch-action: none; }
.pin-tab.left { left: 0; border-left: 0; border-radius: 0 10px 10px 0; }
.pin-tab.right { right: 0; border-right: 0; border-radius: 10px 0 0 10px; }
`;

interface Win { pin: Pin; el: HTMLElement; cv: HTMLCanvasElement; tab: HTMLElement; dirty: boolean; redraws: number }

export function initPins(o: { note: string; ink: Ink; topInset: () => number; send?: (pins: LivePin[]) => void; sharing?: () => boolean }) {
  if (!document.getElementById('pin-css')) document.head.append(h('style', { id: 'pin-css' }, CSS));
  const { note, ink } = o;
  const wins = new Map<string, Win>();
  let raf = 0;

  const save = () => {
    const all = loadAll(), list = [...wins.values()].map(w => w.pin);
    if (list.length) all[note] = list; else delete all[note];
    localStorage.setItem(KEY, JSON.stringify(all));
  };
  // Live sharing: the whole list, only when it differs from the last one sent (a drag is throttled).
  let sentJson = '[]', shareTimer = 0;
  const share = () => {
    shareTimer = 0;
    const vp = o.ink.viewport();
    const list: LivePin[] = [...wins.values()].map(({ pin: p }) => ({
      id: p.id, x0: r4(p.x0), y0: r4(p.y0), x1: r4(p.x1), y1: r4(p.y1),
      x: r4(p.wx / vp.w), y: r4((p.wy + HEAD - o.topInset()) / vp.h), w: r4(p.ww / vp.w), ...(p.collapsed && { c: 1 as const }) }));
    const json = JSON.stringify(list);
    if (json === sentJson) return;
    sentJson = json; o.send?.(list);
  };
  const r4 = (v: number) => Math.round(v * 1e4) / 1e4;
  const queueShare = () => { if (o.send && !shareTimer) shareTimer = window.setTimeout(share, 80); };
  const aspect = (p: Pin) => (p.y1 - p.y0) / (p.x1 - p.x0);
  /** Window size for width ww: the canvas keeps the area's aspect and fits the screen. */
  function fit(p: Pin) {
    const maxW = innerWidth - 16, maxH = innerHeight - TOP - 8 - HEAD;
    let w = Math.max(MIN_W, Math.min(p.ww, maxW));
    if (w * aspect(p) > maxH) w = Math.max(MIN_W / 2, maxH / aspect(p));
    p.ww = Math.round(w);
    p.wx = Math.round(Math.min(Math.max(p.wx, 8 - p.ww / 2), innerWidth - p.ww / 2));
    // up to the top of the screen, over the bar too (the window is above it)
    p.wy = Math.round(Math.min(Math.max(p.wy, TOP), innerHeight - HEAD - 8));
  }
  function place(w: Win) {
    const p = w.pin;
    fit(p);
    const ch = Math.max(1, Math.round(p.ww * aspect(p))), dpr = devicePixelRatio || 1;
    w.el.style.left = p.wx + 'px'; w.el.style.top = p.wy + 'px'; w.el.style.width = p.ww + 'px';
    w.cv.style.width = p.ww + 'px'; w.cv.style.height = ch + 'px';
    const cw = Math.round(p.ww * dpr), chp = Math.round(ch * dpr);
    if (w.cv.width !== cw || w.cv.height !== chp) { w.cv.width = cw; w.cv.height = chp; w.dirty = true; }
    w.el.style.display = p.collapsed ? 'none' : '';
    w.tab.style.display = p.collapsed ? '' : 'none';
    const right = p.wx + p.ww / 2 > innerWidth / 2;
    w.tab.className = 'pin-tab ' + (right ? 'right' : 'left');
    w.tab.style.top = Math.min(p.wy, innerHeight - 52) + 'px';
    schedule(); queueShare();
  }
  function schedule() { if (!raf) raf = requestAnimationFrame(redraw); }
  function redraw() {
    raf = 0;
    for (const w of wins.values()) {
      if (!w.dirty || w.pin.collapsed) continue;
      w.dirty = false; w.redraws++;
      ink.paintRegion(w.cv, w.pin);
    }
  }
  /** A4 notes: the area moves with its page when pages are inserted or deleted above it. */
  function anchor(p: Pin) {
    const L = ink.layout();
    if (!L || !p.pg || p.dy === undefined) return;
    const i = L.ids.indexOf(p.pg);
    if (i < 0) return;
    const d = L.tops[i] + p.dy - p.y0;
    if (Math.abs(d) > 0.01) { p.y0 += d; p.y1 += d; }
  }

  /** Drags with one pointer: move(dx, dy) while it moves, end(moved) when it lifts. */
  function dragging(el: HTMLElement, start: (e: PointerEvent) => boolean, move: (dx: number, dy: number) => void, end: (moved: boolean) => void) {
    el.addEventListener('pointerdown', e => {
      if (!start(e)) return;
      e.preventDefault(); e.stopPropagation();
      try { el.setPointerCapture(e.pointerId); } catch { /* gone */ }
      const x = e.clientX, y = e.clientY, id = e.pointerId;
      let moved = false;
      const mv = (ev: PointerEvent) => {
        if (ev.pointerId !== id) return;
        if (Math.hypot(ev.clientX - x, ev.clientY - y) > 6) moved = true;
        if (moved) move(ev.clientX - x, ev.clientY - y);
      };
      const up = (ev: PointerEvent) => {
        if (ev.pointerId !== id) return;
        el.removeEventListener('pointermove', mv); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up);
        end(moved);
      };
      el.addEventListener('pointermove', mv); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
    });
  }

  function open(p: Pin) {
    const n = [...wins.keys()].length + 1;
    const btn = (label: string, ic: string, fn: () => void) => {
      const b = h('button', { 'aria-label': label, title: label }, icon(ic));
      b.addEventListener('click', e => { e.stopPropagation(); fn(); });
      return b;
    };
    const cv = h('canvas', {});
    const resize = h('div', { class: 'pin-resize', 'aria-label': 'Resize pin' });
    const label = h('span', {}, `Pin ${n}`);
    const el = h('div', { class: 'pin floating', 'data-testid': 'pin' },
      h('div', { class: 'pin-head' }, label, h('span', { class: 'grow' }),
        btn('Go to pinned area', 'target', () => ink.goTo(p)),
        btn('Collapse pin', 'minus', () => { p.collapsed = true; place(w); save(); }),
        btn('Close pin', 'close', () => remove(p.id))),
      cv, resize);
    const tab = h('button', { class: 'pin-tab floating', 'aria-label': `Show pin ${n}`, 'data-testid': 'pin-tab' }, icon('pin'), String(n));
    tab.addEventListener('click', () => { p.collapsed = false; w.dirty = true; place(w); save(); });
    const w: Win = { pin: p, el, cv, tab, dirty: true, redraws: 0 };
    let sx = 0, sy = 0, sw = 0;
    dragging(el, e => { if ((e.target as Element).closest('button, .pin-resize')) return false; sx = p.wx; sy = p.wy; return true; },
      (dx, dy) => { p.wx = sx + dx; p.wy = sy + dy; place(w); }, moved => { if (moved) save(); });
    dragging(resize, () => { sw = p.ww; return true; },
      dx => { p.ww = Math.max(MIN_W, sw + dx); place(w); }, moved => { if (moved) save(); });
    document.body.append(el, tab);
    wins.set(p.id, w);
    place(w);
  }
  function remove(id: string) {
    const w = wins.get(id); if (!w) return;
    w.el.remove(); w.tab.remove(); wins.delete(id); save(); queueShare();
  }

  const unwatch = ink.watch((b: Box | null) => {
    for (const w of wins.values()) {
      const p = w.pin;
      if (!b) { anchor(p); w.dirty = true; continue; }
      if (b.x0 < p.x1 && b.x1 > p.x0 && b.y0 < p.y1 && b.y1 > p.y0) w.dirty = true;
    }
    schedule(); if (!b) queueShare();
  });
  const onResize = () => { for (const w of wins.values()) place(w); };
  addEventListener('resize', onResize);

  for (const p of loadAll()[note] ?? []) { anchor(p); open(p); }

  return {
    /** Pins doc rectangle `box`: a new window near the top right, below the other pins. */
    add(box: Box) {
      const p: Pin = { id: Math.random().toString(36).slice(2, 10), x0: box.x0, y0: box.y0, x1: box.x1, y1: box.y1, wx: 0, wy: 0, ww: 280 };
      const L = ink.layout();
      if (L) {
        const i = Math.max(0, Math.min(L.count - 1, L.pageAt(box.y0)));
        p.pg = L.ids[i]; p.dy = box.y0 - L.tops[i];
      }
      if (aspect(p) > 1) p.ww = Math.max(MIN_W, Math.round(240 / aspect(p)));
      p.wx = innerWidth - p.ww - 16;
      p.wy = o.topInset() + 12 + wins.size * 40;
      open(p); save();
    },
    destroy() {
      clearTimeout(shareTimer); if (sentJson !== '[]') o.send?.([]);
      unwatch(); removeEventListener('resize', onResize); cancelAnimationFrame(raf);
      for (const w of wins.values()) { w.el.remove(); w.tab.remove(); }
      wins.clear();
    },
    /** For tests. */
    debug: () => [...wins.values()].map(w => ({ id: w.pin.id, collapsed: !!w.pin.collapsed, redraws: w.redraws,
      area: [w.pin.x0, w.pin.y0, w.pin.x1, w.pin.y1], win: [w.pin.wx, w.pin.wy, w.pin.ww] })),
  };
}

export type Pins = ReturnType<typeof initPins>;

/**
 * The pins of the screen being followed, read-only: no head, no handles, no pointer events. Each
 * sits at the same place in the followed view as on the sender's screen, scaled with it into this
 * screen's (letterboxed) copy of that view. Never stored; gone when the view stops being followed.
 */
export function initRemotePins(ink: Ink) {
  if (!document.getElementById('pin-css')) document.head.append(h('style', { id: 'pin-css' }, CSS));
  const els = new Map<string, { el: HTMLElement; cv: HTMLCanvasElement; box: Box; dirty: boolean }>();
  let list: LivePin[] = [], raf = 0;
  const paint = () => {
    raf = 0;
    for (const e of els.values()) if (e.dirty) { e.dirty = false; ink.paintRegion(e.cv, e.box); }
  };
  function layout() {
    const r = ink.followRect();
    const shown = new Set<string>();
    if (r) for (const p of list) {
      if (p.c || p.x1 <= p.x0 || p.y1 <= p.y0) continue;
      shown.add(p.id);
      let e = els.get(p.id);
      if (!e) {
        const cv = h('canvas', {}), el = h('div', { class: 'pin pin-remote', 'data-testid': 'pin-remote', 'data-pin': p.id }, cv);
        document.body.append(el);
        els.set(p.id, e = { el, cv, box: p, dirty: true });
      }
      const w = Math.max(1, p.w * r.w), ch = Math.max(1, w * (p.y1 - p.y0) / (p.x1 - p.x0)), dpr = devicePixelRatio || 1;
      e.el.style.left = r.x + p.x * r.w + 'px'; e.el.style.top = Math.max(0, r.y + p.y * r.h) + 'px'; e.el.style.width = w + 'px';
      e.cv.style.width = w + 'px'; e.cv.style.height = ch + 'px';
      const cw = Math.round(w * dpr), chp = Math.round(ch * dpr);
      if (e.cv.width !== cw || e.cv.height !== chp) { e.cv.width = cw; e.cv.height = chp; e.dirty = true; }
      if (e.box.x0 !== p.x0 || e.box.y0 !== p.y0 || e.box.x1 !== p.x1 || e.box.y1 !== p.y1) { e.box = p; e.dirty = true; }
    }
    for (const [id, e] of els) if (!shown.has(id)) { e.el.remove(); els.delete(id); }
    if (!raf && [...els.values()].some(e => e.dirty)) raf = requestAnimationFrame(paint);
  }
  const unwatch = ink.watch(b => {
    for (const e of els.values()) if (!b || (b.x0 < e.box.x1 && b.x1 > e.box.x0 && b.y0 < e.box.y1 && b.y1 > e.box.y0)) e.dirty = true;
    if (els.size && !raf) raf = requestAnimationFrame(paint);
  });
  ink.onFollow(layout);
  addEventListener('resize', layout);
  return {
    set(pins: LivePin[]) { list = pins; layout(); },
    destroy() { list = []; layout(); unwatch(); ink.onFollow(() => {}); removeEventListener('resize', layout); cancelAnimationFrame(raf); },
    debug: () => [...els.values()].map(e => ({ id: e.el.dataset.pin!, area: [e.box.x0, e.box.y0, e.box.x1, e.box.y1],
      rect: (r => [r.left, r.top, r.width, r.height])(e.el.getBoundingClientRect()), events: getComputedStyle(e.el).pointerEvents,
      buttons: e.el.querySelectorAll('button').length })),
  };
}

export type RemotePins = ReturnType<typeof initRemotePins>;

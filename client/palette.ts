// Floating palette (an option, off by default): the chosen tools in a full circle around a centre
// button showing the current tool. Two modes. Fixed: a round button that stays where you drag it
// (kept per device and per screen orientation); a tap opens the ring. Hold a finger: no button; a
// finger held still on the page opens the ring centred on it (the note calls openAt). The top bar
// keeps all tools; the palette holds copies. Loaded only while the palette is switched on.
// A solid panel: no opacity or blending over the ink. Taps on it never draw (it lies above the
// ink canvas and takes its own pointer events).

import * as pens from './pens.ts';
import { h, menuClosedBy, popMenu } from './ui.ts';

export interface PaletteSettings {
  on: boolean;
  keep: boolean;
  /** Where the palette is: a button that stays in place, or a ring opened by a held finger. */
  mode: 'fixed' | 'hold';
  /** Tools and actions in the palette: "pen:<preset id>", "shape", "lasso", "eraser", and the optional ones (see device.ts). */
  tools: string[];
}
export interface PaletteItem { id: string; label: string; icon: Node; active: boolean; pick(): void; toggle?: boolean }
export interface PaletteHost {
  settings(): PaletteSettings;
  items(): PaletteItem[];
  /** Icon of the current tool. */
  current(): Node;
  topInset: number;
  /** The colour item: the colour of the current pen (or of the selection), and how to change it. */
  color?: { get(): string; set(c: string): void; more(anchor: Element): void };
  /** Whether a long press just showed the button's name (then the release does not open the ring). */
  longPressed?(): boolean;
}

const POS = 'jw-palette-pos', HUB = 52, ITEM = 44;
const CELL = ITEM + 6;
/** The rings for n items: one up to 13 items, else an inner and an outer ring (a full circle each). */
function rings(n: number): { r: number; n: number }[] {
  if (n <= 13) return [{ r: Math.max(HUB / 2 + ITEM / 2 + 10, (n * (ITEM + 8)) / (2 * Math.PI)), n }];
  const cap = (r: number) => Math.floor(2 * Math.PI * r / CELL);
  for (let r1 = HUB / 2 + ITEM / 2 + 8; ; r1 += 2) {
    const r2 = r1 + CELL, k = Math.min(cap(r1), Math.round(n * r1 / (r1 + r2)));
    if (n - k <= cap(r2)) return [{ r: r1, n: k }, { r: r2, n: n - k }];
  }
}
const orient = () => innerWidth > innerHeight ? 'landscape' : 'portrait';

const CSS = `
.palette { position: fixed; z-index: 4; width: 0; height: 0; touch-action: none; }
/* hold mode: no button until the ring is open */
.palette.hold:not(.opened) .hub { display: none; }
.palette.hold .hub { cursor: pointer; }
.palette button { position: absolute; border-radius: 50%; border: 1px solid #c9ccd2; background: #f4f5f7;
  box-shadow: 0 3px 10px #0003; display: flex; align-items: center; justify-content: center; padding: 0;
  color: #1d2026; touch-action: none; }
.palette .hub { width: ${HUB}px; height: ${HUB}px; left: ${-HUB / 2}px; top: ${-HUB / 2}px; z-index: 2; cursor: grab; }
.palette .hub.open { box-shadow: 0 0 0 2px #1a56db, 0 3px 10px #0003; }
.palette .it { width: ${ITEM}px; height: ${ITEM}px; }
.palette .it.on, .palette .it.hot { background: #dfe7fb; box-shadow: inset 0 0 0 2px #1a56db, 0 3px 10px #0003; }
.palette .it svg, .palette .hub svg { width: 24px; height: 24px; }
`;

export function initPalette(host: PaletteHost) {
  if (!document.getElementById('palette-css')) document.head.append(h('style', { id: 'palette-css' }, CSS));
  const slots: { b: HTMLElement; r: number; a: number; act(slid?: boolean): void }[] = [];
  const el = h('div', { class: 'palette floating', 'data-testid': 'palette' });
  const hub = h('button', { class: 'hub', 'aria-label': 'Palette', 'aria-expanded': 'false', 'data-testid': 'palette-hub' });
  el.append(hub);
  document.body.append(el);
  let open = false, x = 0, y = 0, mode = host.settings().mode;

  /** Distance from the centre to the outside of the open rings. */
  const extent = (n: number) => rings(n).at(-1)!.r + ITEM / 2 + 6;
  /** Keeps the button (and the open ring) on the screen, below the toolbar. */
  function clamp() {
    const m = extent(host.settings().tools.length);
    x = Math.min(Math.max(x, m), innerWidth - m);
    y = Math.min(Math.max(y, host.topInset + m), innerHeight - m);
  }
  function place() { clamp(); el.style.left = x + 'px'; el.style.top = y + 'px'; }
  function loadPos() {
    let all: any = {};
    try { all = JSON.parse(localStorage.getItem(POS) ?? '{}') ?? {}; } catch { /* default */ }
    const p = all[orient()];
    if (p && typeof p.x === 'number' && typeof p.y === 'number') { x = p.x; y = p.y; }
    else { x = 90; y = innerHeight / 2; }
    place();
  }
  function savePos() {
    let all: any = {};
    try { all = JSON.parse(localStorage.getItem(POS) ?? '{}') ?? {}; } catch { /* new */ }
    all[orient()] = { x: Math.round(x), y: Math.round(y) };
    localStorage.setItem(POS, JSON.stringify(all));
  }

  function build() {
    for (const b of el.querySelectorAll('.it')) b.remove();
    slots.length = 0;
    hub.replaceChildren(host.current());
    hub.classList.toggle('open', open);
    el.classList.toggle('hold', mode === 'hold'); el.classList.toggle('opened', open);
    hub.setAttribute('aria-expanded', String(open));
    if (!open) return;
    const items = host.items(), rs = rings(items.length), at = items.map((_, i) => {
      let k = i, ri = 0;
      while (k >= rs[ri].n) k -= rs[ri++].n;
      return { r: rs[ri].r, a: (-90 + 360 * k / rs[ri].n + (ri ? 180 / rs[ri].n : 0)) * Math.PI / 180 };
    });
    items.forEach((it, i) => {
      const { r, a } = at[i];
      const b = h('button', { class: 'it' + (it.active ? ' on' : ''), 'aria-label': 'Palette: ' + it.label, title: it.label, 'data-pal': it.id, ...(it.toggle && { 'aria-pressed': String(it.active) }) }, it.icon);
      b.style.left = Math.round(Math.cos(a) * r - ITEM / 2) + 'px';
      b.style.top = Math.round(Math.sin(a) * r - ITEM / 2) + 'px';
      b.addEventListener('pointerdown', e => e.stopPropagation());
      // a slide pick always closes the ring (one gesture); a tap closes it unless "keep open"
      const act = (slid = false) => {
        if (it.id === 'color') { if (!menuClosedBy(b)) colors(b); return; }
        it.pick();
        if (slid || !host.settings().keep) open = false;
        build();
      };
      b.addEventListener('click', () => act());
      slots.push({ b, r, a, act });
      el.append(b);
    });
  }

  /** The colour chooser, next to the palette: recent colours, the pen editor's swatches, the full sliders. */
  async function colors(anchor: HTMLElement) {
    const c = host.color;
    if (!c) return;
    const { PALETTE } = await import('./style-editor.ts');
    const cur = c.get().toLowerCase();
    const sw = (col: string) => {
      const b = h('button', { class: 'sw' + (col.toLowerCase() === cur ? ' on' : ''), style: `--c:${col}`, 'aria-label': 'Colour ' + pens.colorName(col), 'data-color': col });
      b.addEventListener('click', () => { m.remove(); c.set(col); });
      return b;
    };
    const recent = pens.recent();
    const m = popMenu(anchor, [
      ...(recent.length ? [h('div', { class: 'ed-label' }, 'Recent'), h('div', { class: 'swatches' }, ...recent.map(sw))] : []),
      h('div', { class: 'ed-label' }, 'Colours'), h('div', { class: 'swatches' }, ...PALETTE.map(sw)),
      h('button', { class: 'ed-more', 'aria-label': 'More colours', onclick: () => { m.remove(); c.more(anchor); } }, 'More colours…'),
    ], { stay: true, cls: 'editor palcolors' });
    // beside the ring (right, left), else below or above it, kept on the screen
    const w = m.offsetWidth, ht = m.offsetHeight, R = extent(host.settings().tools.length), top = host.topInset;
    const fit = (l: number, t: number) => l >= 6 && t >= top && l + w <= innerWidth - 6 && t + ht <= innerHeight - 6;
    const cl = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(v, hi));
    const side = (l: number) => [l, cl(y - ht / 2, top, innerHeight - 6 - ht)];
    const vert = (t: number) => [cl(x - w / 2, 6, innerWidth - 6 - w), t];
    const [l, t] = [side(x + R + 4), side(x - R - 4 - w), vert(y + R + 4), vert(y - R - 4 - ht)].find(p => fit(p[0], p[1])) ?? side(x + R + 4);
    m.style.left = l + 'px'; m.style.top = Math.max(top, t) + 'px'; m.style.bottom = 'auto'; m.style.maxHeight = innerHeight - 12 + 'px';
  }

  // the button: a tap opens or closes the ring; a drag moves the palette
  hub.addEventListener('pointerdown', e => {
    e.preventDefault();
    try { hub.setPointerCapture(e.pointerId); } catch { /* gone */ }
    const id = e.pointerId, sx = e.clientX, sy = e.clientY, ox = x, oy = y;
    let moved = false;
    const mv = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      if (Math.hypot(ev.clientX - sx, ev.clientY - sy) > 8) moved = true;
      if (moved && mode === 'fixed') { x = ox + ev.clientX - sx; y = oy + ev.clientY - sy; place(); }
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      hub.removeEventListener('pointermove', mv); hub.removeEventListener('pointerup', up); hub.removeEventListener('pointercancel', up);
      if (moved) { if (mode === 'fixed') savePos(); }
      else if (ev.type === 'pointerup' && !host.longPressed?.()) { open = !open; build(); place(); }
    };
    hub.addEventListener('pointermove', mv); hub.addEventListener('pointerup', up); hub.addEventListener('pointercancel', up);
  });

  // hold mode: a tap on the page outside the ring or a stroke outside it closes the ring
  const outside = (e: PointerEvent) => {
    if (open && mode === 'hold' && !(e.target as Element).closest?.('.palette, .menu')) { open = false; build(); }
  };
  document.addEventListener('pointerdown', outside, true);
  // hold and slide: the finger that opened the ring slides toward a tool and lifts to pick it. The
  // item in the finger's direction (nearest angle on the nearest ring) is lit; under 30 px from the
  // centre nothing is. The canvas has the finger captured, so the events are read on the document.
  let slideOff: (() => void) | null = null;
  function slide(fx: number, fy: number) {
    slideOff?.();
    let hot: typeof slots[number] | null = null, went = false;
    const pick = (px: number, py: number) => {
      const dx = px - x, dy = py - y, d = Math.hypot(dx, dy);
      let best: typeof slots[number] | null = null;
      if (d >= 30) {
        const a = Math.atan2(dy, dx), rs = [...new Set(slots.map(t => t.r))];
        const r = rs.reduce((m, v) => Math.abs(v - d) < Math.abs(m - d) ? v : m, rs[0]);
        let bd = 9;
        for (const t of slots) if (t.r === r) { const k = Math.abs(Math.atan2(Math.sin(t.a - a), Math.cos(t.a - a))); if (k < bd) { bd = k; best = t; } }
      }
      return best;
    };
    const mv = (e: PointerEvent) => {
      if (e.pointerType !== 'touch') return;
      if (Math.hypot(e.clientX - fx, e.clientY - fy) > 10) went = true;
      const t = went ? pick(e.clientX, e.clientY) : null;
      if (t !== hot) { hot?.b.classList.remove('hot'); hot = t; hot?.b.classList.add('hot'); }
    };
    const end = (e: PointerEvent) => {
      if (e.pointerType !== 'touch' && e.type !== 'pointerdown') return;
      const t = e.type === 'pointerup' ? hot : null;
      off();
      t?.act(true);
    };
    const off = () => {
      hot?.b.classList.remove('hot');
      document.removeEventListener('pointermove', mv, true); document.removeEventListener('pointerup', end, true);
      document.removeEventListener('pointercancel', end, true); document.removeEventListener('pointerdown', end, true);
      slideOff = null;
    };
    document.addEventListener('pointermove', mv, true); document.addEventListener('pointerup', end, true);
    document.addEventListener('pointercancel', end, true); document.addEventListener('pointerdown', end, true);
    slideOff = off;
  }
  const onResize = () => { if (mode === 'hold') { open = false; build(); } else loadPos(); };
  addEventListener('resize', onResize);
  loadPos();
  build();

  return {
    /** The tool or the settings changed. */
    refresh() {
      const m = host.settings().mode;
      if (m !== mode) { mode = m; open = false; slideOff?.(); if (m === 'fixed') loadPos(); }
      build(); place();
    },
    /** Hold mode: opens the ring centred on screen point (px, py), kept inside the screen. */
    openAt(px: number, py: number, touch = false) {
      if (mode !== 'hold') return;
      x = px; y = py; open = true; build(); place();
      if (touch) slide(px, py);
    },
    /** A stroke ended: a ring left open by "keep open" off closes (fixed mode). */
    strokeEnd() {
      const st = host.settings();
      if (st.on && open && !st.keep) { open = false; build(); }
    },
    destroy() { slideOff?.(); removeEventListener('resize', onResize); document.removeEventListener('pointerdown', outside, true); el.remove(); },
    /** For tests. */
    debug: () => ({ open, x, y, edge: extent(host.items().length), mode }),
  };
}

export type Palette = ReturnType<typeof initPalette>;

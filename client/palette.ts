// Floating palette (an option, off by default): a round button showing the current tool; a tap
// opens the chosen tools in a full circle around it. Drag the button to move it (the place is kept
// per device and per screen orientation). With "follow my hand", it glides next to the hand when a
// stroke ends more than `radius` px from the button: to `dist` px from the stroke end, on the side
// where it was (so it keeps its side of the hand). The top bar
// keeps all tools; the palette holds copies. Loaded only while the palette is switched on.
// A solid panel: no opacity or blending over the ink. Taps on it never draw (it lies above the
// ink canvas and takes its own pointer events).

import * as pens from './pens.ts';
import { h, menuClosedBy, popMenu } from './ui.ts';

export interface PaletteSettings {
  on: boolean;
  keep: boolean;
  follow: boolean;
  /** With follow: how far (CSS px) a stroke may end from the button before the palette moves. */
  radius: number;
  /** With follow: how far from the end of the stroke the palette lands. */
  dist: number;
  hand: 'left' | 'right';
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

const POS = 'jw-palette-pos', HUB = 52, ITEM = 44, GLIDE_MS = 300;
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
.palette.glide { transition: left ${GLIDE_MS}ms ease-out, top ${GLIDE_MS}ms ease-out; }
.palette button { position: absolute; border-radius: 50%; border: 1px solid #c9ccd2; background: #f4f5f7;
  box-shadow: 0 3px 10px #0003; display: flex; align-items: center; justify-content: center; padding: 0;
  color: #1d2026; touch-action: none; }
.palette .hub { width: ${HUB}px; height: ${HUB}px; left: ${-HUB / 2}px; top: ${-HUB / 2}px; z-index: 2; cursor: grab; }
.palette .hub.open { box-shadow: 0 0 0 2px #1a56db, 0 3px 10px #0003; }
.palette .it { width: ${ITEM}px; height: ${ITEM}px; }
.palette .it.on { background: #dfe7fb; box-shadow: inset 0 0 0 2px #1a56db, 0 3px 10px #0003; }
.palette .it svg, .palette .hub svg { width: 24px; height: 24px; }
/* the preview of the two follow circles: one box clipped to the screen, border-only circles */
.pal-preview { position: fixed; z-index: 3; overflow: hidden; pointer-events: none; }
.pal-preview .ring { position: absolute; border-radius: 50%; border: 2px dashed #1a56db; box-sizing: border-box; }
.pal-preview .ring.d { border-color: #8fa9e8; }
.pal-preview .ring span { position: absolute; transform: translate(-50%, -50%); background: #fff; color: #1a56db; border-radius: 8px;
  padding: 1px 6px; font: 600 12px system-ui, sans-serif; white-space: nowrap; }
.pal-preview .ring.d span { color: #5b73b8; }
`;

export function initPalette(host: PaletteHost) {
  if (!document.getElementById('palette-css')) document.head.append(h('style', { id: 'palette-css' }, CSS));
  const el = h('div', { class: 'palette floating', 'data-testid': 'palette' });
  const hub = h('button', { class: 'hub', 'aria-label': 'Palette', 'aria-expanded': 'false', 'data-testid': 'palette-hub' });
  el.append(hub);
  document.body.append(el);
  let open = false, x = 0, y = 0, glideTimer = 0, moves = 0, pv: HTMLElement | null = null, pvTimer = 0;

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
    else { x = host.settings().hand === 'left' ? innerWidth - 90 : 90; y = innerHeight / 2; }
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
    hub.replaceChildren(host.current());
    hub.classList.toggle('open', open);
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
      b.addEventListener('click', () => {
        if (it.id === 'color') { if (!menuClosedBy(b)) colors(b); return; }
        it.pick();
        if (!host.settings().keep) open = false;
        build();
      });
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
    el.classList.remove('glide');
    const mv = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      if (Math.hypot(ev.clientX - sx, ev.clientY - sy) > 8) moved = true;
      if (moved) { x = ox + ev.clientX - sx; y = oy + ev.clientY - sy; place(); }
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      hub.removeEventListener('pointermove', mv); hub.removeEventListener('pointerup', up); hub.removeEventListener('pointercancel', up);
      if (moved) savePos();
      else if (ev.type === 'pointerup' && !host.longPressed?.()) { open = !open; build(); place(); }
    };
    hub.addEventListener('pointermove', mv); hub.addEventListener('pointerup', up); hub.addEventListener('pointercancel', up);
  });

  const onResize = () => { el.classList.remove('glide'); loadPos(); };
  addEventListener('resize', onResize);
  loadPos();
  build();

  return {
    /** The tool or the settings changed. */
    refresh() { build(); place(); },
    /**
     * A stroke ended at screen point (sx, sy). With "follow my hand", distances count from the
     * palette's edge (its open ring), not its centre. It moves when the stroke ends more than
     * `radius` from the edge, on or right next to the palette, or on the far side of it (the palette
     * would then be on the writing hand's side). It lands `dist` from the stroke end, edge to hand,
     * in the direction it was, but never on the writing hand's side.
     */
    strokeEnd(sx: number, sy: number) {
      const st = host.settings();
      if (!st.on) return;
      if (open && !st.keep) { open = false; build(); }
      if (!st.follow) return;
      const E = extent(host.items().length), d = Math.hypot(sx - x, sy - y);
      const handSide = st.hand === 'right' ? x > sx : x < sx;
      if (d - E <= st.radius && d >= E + 20 && !handSide) return;
      let ux = x - sx, uy = y - sy;
      const n = Math.hypot(ux, uy);
      if (n) { ux /= n; uy /= n; } else { ux = 0; uy = -1; }
      // never on the writing hand's side: left of a right hand, right of a left hand
      if (st.hand === 'right' ? ux > 0 : ux < 0) ux = -ux;
      x = sx + ux * (st.dist + E); y = sy + uy * (st.dist + E);
      el.classList.add('glide');
      place(); savePos(); moves++;
      clearTimeout(glideTimer);
      glideTimer = window.setTimeout(() => el.classList.remove('glide'), GLIDE_MS + 50);
    },
    /**
     * Shows the two follow circles around the palette while a slider moves, and for 1.2 s after:
     * the circle of influence and the distance from the hand, both counted from the palette's edge.
     */
    preview() {
      const st = host.settings();
      if (!st.on) return;
      const E = extent(host.items().length), R = E + Math.max(st.radius, st.dist);
      const l = Math.max(0, x - R), t = Math.max(0, y - R), r = Math.min(innerWidth, x + R), b = Math.min(innerHeight, y + R);
      if (!pv) { pv = h('div', { class: 'pal-preview', 'data-testid': 'pal-preview' }); document.body.append(pv); }
      const ring = (cls: string, v: number, a: number) => {
        const c = h('div', { class: 'ring ' + cls, 'data-testid': 'pal-preview-' + (cls === 'r' ? 'radius' : 'dist') }, h('span', {}, v + ' px'));
        const w = E + v;   // counted from the palette's edge
        c.style.cssText = `width:${2 * w}px;height:${2 * w}px;left:${x - w - l}px;top:${y - w - t}px`;
        const s = c.firstElementChild as HTMLElement, rad = a * Math.PI / 180;
        s.style.left = w + w * Math.cos(rad) + 'px'; s.style.top = w + w * Math.sin(rad) + 'px';
        return c;
      };
      pv.style.cssText = `left:${l}px;top:${t}px;width:${r - l}px;height:${b - t}px`;
      pv.replaceChildren(ring('d', st.dist, 225), ring('r', st.radius, 45));
      clearTimeout(pvTimer);
      pvTimer = window.setTimeout(() => { pv?.remove(); pv = null; }, 1200);
    },
    destroy() { removeEventListener('resize', onResize); clearTimeout(glideTimer); clearTimeout(pvTimer); pv?.remove(); el.remove(); },
    /** For tests. */
    debug: () => ({ open, x, y, moves, edge: extent(host.items().length) }),
  };
}

export type Palette = ReturnType<typeof initPalette>;

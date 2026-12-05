// Menu pieces shared by the More menu of a note and the menus of the notes list: the background
// menu and the floating palette settings, with their buttons and switches. Loaded with them.

import { BG_GAP_MAX, BG_GAP_MIN, BG_KINDS, bgStep, type BgKind, type NoteMeta } from '../shared/ops.ts';
import type { Look } from './note-meta.ts';
import type { PaletteSettings } from './palette.ts';
import { h, icon, popMenu } from './ui.ts';

const BG_NAMES: Record<BgKind, string> = { blank: 'Blank', lined: 'Lined', grid: 'Grid', dots: 'Dots' };
/** Background line widths offered, pt; undefined = the default thin line. */
const WIDTHS: (number | undefined)[] = [undefined, 0.5, 0.75, 1, 1.5, 2, 3];

export const btn = (label: string, fn: () => void, attrs: Record<string, string> = {}, ic?: string) =>
  h('button', { 'aria-label': label, ...attrs, onclick: fn }, ...(ic ? [icon(ic)] : []), label);
/** A submenu entry with a grey hint beside its name. */
export const sub = (label: string, hint: string, fn: () => void, attrs: Record<string, string> = {}) =>
  h('button', { 'aria-label': label, ...attrs, onclick: fn }, label, h('span', { class: 'hint' }, hint));
/** A row of choices, one of them on; `pick` gets the index. */
export const choiceRow = (labels: string[], on: number, pick: (i: number) => void, attrs: Record<string, string> = {}) =>
  h('div', { class: 'row kinds', ...attrs }, ...labels.map((l, i) =>
    h('button', { class: i === on ? 'on' : '', 'aria-pressed': String(i === on), onclick: () => pick(i) }, l)));
export const toggle = (label: string, on: boolean, fn: () => void) =>
  h('button', { class: 'toggle' + (on ? ' on' : ''), role: 'switch', 'aria-checked': String(on), 'aria-label': label,
    // flips in place: a switch keeps its menu open
    onclick: (e: Event) => { const b = e.currentTarget as HTMLElement; fn(); const v = b.getAttribute('aria-checked') !== 'true'; b.classList.toggle('on', v); b.setAttribute('aria-checked', String(v)); } },
    h('span', { class: 'knob' }), label);

// ---------- background ----------

/** What the background menu needs: the meta as it is now, and a way to change the look. */
export interface LookCtx {
  meta(): NoteMeta | undefined;
  setLook(change: Look): Promise<void>;
}
/** What the palette menu needs. */
export interface PaletteCtx {
  palette(): PaletteSettings;
  setPalette(change: Partial<PaletteSettings>): void;
  paletteChoices(): { id: string; label: string; icon: Node }[];
  paletteIds(): string[];
}

/** `top` adds controls above the background ones (the page kind of "Page style"); it is drawn again on every change. */
export function bgMenu(anchor: Element, c: LookCtx, top?: (redraw: () => void) => HTMLElement[]) {
  const m = popMenu(anchor, [], { stay: true, cls: 'bgmenu' });
  const draw = () => {
    const meta = c.meta(), bg = meta?.bg ?? 'blank', gap = bgStep(bg, meta?.bgGap), w = meta?.bgW;
    const set = (change: Look) => { c.setLook(change).then(draw); };
    const wi = WIDTHS.indexOf(w);
    const stepper = (label: string, value: string, minus: () => void, plus: () => void, off: boolean) =>
      h('div', { class: 'stepper' + (off ? ' off' : '') }, h('span', { class: 'st-label' }, label),
        h('button', { 'aria-label': label + ' smaller', onclick: minus, disabled: off }, '−'),
        h('span', { class: 'st-value', 'data-testid': label === 'Line spacing' ? 'bg-gap' : 'bg-w' }, value),
        h('button', { 'aria-label': label + ' larger', onclick: plus, disabled: off }, '+'));
    const blank = bg === 'blank';
    const clampGap = (v: number) => Math.min(BG_GAP_MAX, Math.max(BG_GAP_MIN, v));
    m.replaceChildren(
      ...(top ? top(draw) : []),
      h('div', { class: 'menu-head' }, 'Background'),
      h('div', { class: 'row kinds' }, ...BG_KINDS.map(k =>
        h('button', { class: k === bg ? 'on' : '', 'aria-pressed': String(k === bg), onclick: () => set({ bg: k }) }, BG_NAMES[k]))),
      stepper('Line spacing', blank ? '' : `${gap} pt`,
        () => set({ bgGap: clampGap(gap - 2) }), () => set({ bgGap: clampGap(gap + 2) }), blank),
      stepper('Line width', blank ? '' : w === undefined ? 'thin' : `${w} pt`,
        () => set({ bgW: wi <= 1 ? null : WIDTHS[wi - 1] }), () => set({ bgW: WIDTHS[Math.min(WIDTHS.length - 1, wi + 1)] ?? null }), blank),
      btn('Default spacing and width', () => set({ bgGap: null, bgW: null }), { class: 'small' }),
    );
  };
  draw();
}

// ---------- palette settings ----------

export function paletteMenu(anchor: Element, c: PaletteCtx) {
  const m = popMenu(anchor, [], { stay: true, cls: 'bgmenu palmenu' });
  const draw = () => {
    const st = c.palette(), ids = c.paletteIds(), off = !st.on, side = st.style === 'side';
    const set = (change: Partial<PaletteSettings>) => { c.setPalette(change); draw(); };
    const pick = (id: string) => {
      const all = c.paletteChoices().map(x => x.id);
      const next = ids.includes(id) ? ids.filter(x => x !== id) : all.filter(x => x === id || ids.includes(x));
      if (next.length) set({ tools: next });
    };
    m.replaceChildren(
      h('div', { class: 'menu-head' }, 'Palette'),
      toggle(side ? 'Side bar' : 'Floating palette', st.on, () => set({ on: !st.on })),
      h('div', { class: 'menu-head' }, 'Style'),
      h('div', { class: 'row kinds', 'data-testid': 'pal-style' }, ...(['float', 'side'] as const).map(k =>
        h('button', { class: k === st.style ? 'on' : '', 'aria-pressed': String(k === st.style), onclick: () => set({ style: k }) }, k === 'float' ? 'Floating' : 'Side bar'))),
      ...(side ? [
        h('div', { class: 'menu-head' }, 'Side'),
        h('div', { class: 'row kinds', 'data-testid': 'pal-side' }, ...(['left', 'right'] as const).map(k =>
          h('button', { class: k === st.side ? 'on' : '', 'aria-pressed': String(k === st.side), onclick: () => set({ side: k }) }, k === 'left' ? 'Left' : 'Right'))),
        h('div', { class: 'menu-head' }, 'Tap a tool on the bar. Drag the grip to move it; the tab hides it. Left is for right-handed writers.'),
      ] : [
        h('div', { class: 'menu-head' }, 'Double tap the page to bring it there.'),
        toggle('Keep open after picking', st.keep, () => set({ keep: !st.keep })),
      ]),
      h('div', { class: 'menu-head' }, 'Tools in the palette'),
      h('div', { class: 'row paltools' }, ...c.paletteChoices().map(it =>
        h('button', { class: ids.includes(it.id) ? 'on' : '', 'aria-pressed': String(ids.includes(it.id)), 'aria-label': 'In palette: ' + it.label,
          title: it.label, onclick: () => pick(it.id) }, it.icon, it.label))),
    );
    m.classList.toggle('pal-off', off);
  };
  draw();
}


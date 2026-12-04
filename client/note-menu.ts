// The "More" menu of a note: title (rename), paste, follow, page actions (insert, duplicate, delete, clear), view (fit width,
// zoom and scroll locks), page kind and background, PDF export. Loaded on the first tap on
// "More", so it is not in the startup bundle.

import {
  BG_GAP_MAX, BG_GAP_MIN, BG_KINDS, INS_TOP, bgStep,
  type BgKind, type Img, type NoteMeta, type Op, type PageKind, type Stroke,
} from '../shared/ops.ts';
import type { NoteState } from '../shared/state.ts';
import type { Ink } from './ink.ts';
import type { Action } from './note.ts';
import type { PaletteItem, PaletteSettings } from './palette.ts';
import { h, icon, popMenu } from './ui.ts';
import { versionRow } from './update.ts';

type Item = { stroke?: Stroke; img?: Img };

export interface MenuCtx {
  state: NoteState;
  ink(): Ink;
  meta(): NoteMeta | undefined;
  whiteboard: boolean;
  /** "Pin area": drag a rectangle; it is shown in a floating window. */
  pinArea(): void;
  palette(): PaletteSettings;
  setPalette(change: Partial<PaletteSettings>): void;
  paletteChoices(): PaletteItem[];
  paletteIds(): string[];
  /** "Insert image": opens the file picker. */
  pickImage(): void;
  newOp(build: (id: string) => Op): string | null;
  addItems(items: Item[], place?: (it: Item) => { off: number; pg?: string }): string[];
  did(a: Action): void;
  didAll(parts: Action[]): void;
  setLook(change: { pages?: PageKind; bg?: BgKind; bgGap?: number | null; bgW?: number | null }): Promise<void>;
  exportPdf(): void;
  locks(): { zoom: boolean; pan: boolean };
  setLock(k: 'zoom' | 'pan', on: boolean): void;
  title(): string;
  rename(): void;
  paste(): void;
  canPaste(): boolean;
  follow(): boolean;
  setFollow(on: boolean): void;
  dim(): boolean;
  setDim(on: boolean): void;
  /** One finger draws (two fingers pan and zoom). */
  finger(): boolean;
  setFinger(on: boolean): void;
  /** Opens the help page. */
  help(): void;
  /** Toolbar buttons hidden for lack of room (narrow screens): shown as a row in this menu. */
  foldedTools(): { label: string; icon: Node; on: boolean; run(): void }[];
}

const BG_NAMES: Record<BgKind, string> = { blank: 'Blank', lined: 'Lined', grid: 'Grid', dots: 'Dots' };
/** Background line widths offered, pt; undefined = the default thin line. */
const WIDTHS: (number | undefined)[] = [undefined, 0.5, 0.75, 1, 1.5, 2, 3];

const btn = (label: string, fn: () => void, attrs: Record<string, string> = {}, ic?: string) =>
  h('button', { 'aria-label': label, ...attrs, onclick: fn }, ...(ic ? [icon(ic)] : []), label);
const toggle = (label: string, on: boolean, fn: () => void) =>
  h('button', { class: 'toggle' + (on ? ' on' : ''), role: 'switch', 'aria-checked': String(on), 'aria-label': label, onclick: fn },
    h('span', { class: 'knob' }), label);

// ---------- page actions ----------

/** Visible items on a page (the page they were written on). */
const itemsOn = (c: MenuCtx, page: string) => c.state.visible().filter(e => c.state.ownerOf(e.id) === page);

function insertPage(c: MenuCtx, i: number) {
  const after = c.state.layout().ids[i];
  const id = c.newOp(id => ({ id, t: 'pgins', after }));
  if (id) c.did({ kind: 'pgadd', pages: [id] });
}

/** A new page right after page i, with copies of its items. */
function duplicatePage(c: MenuCtx, i: number) {
  const L = c.state.layout(), src = L.ids[i], top = L.tops[i];
  const items = itemsOn(c, src);
  const page = c.newOp(id => ({ id, t: 'pgins', after: src }));
  if (!page) return;
  // the copies keep their place on the page: y relative to the page top, from INS_TOP
  const off = top - INS_TOP;
  const ids = c.addItems(items.map(e => e.stroke ? { stroke: e.stroke } : { img: e.img }), () => ({ off, pg: page }));
  c.didAll([{ kind: 'pgadd', pages: [page] }, ...(ids.length ? [{ kind: 'add' as const, ids }] : [])]);
}

function deletePage(c: MenuCtx, i: number) {
  const page = c.state.layout().ids[i];
  const ids = itemsOn(c, page).map(e => e.id);
  const parts: Action[] = [];
  // the items are deleted too, so an app without pages does not show them
  if (ids.length && c.newOp(id => ({ id, t: 'del', ids }))) parts.push({ kind: 'del', ids });
  if (c.newOp(id => ({ id, t: 'pgdel', pages: [page] }))) parts.push({ kind: 'pgdel', pages: [page] });
  c.didAll(parts);
}

function clear(c: MenuCtx, page?: string) {
  const ids = (page ? itemsOn(c, page) : c.state.visible()).map(e => e.id);
  if (ids.length && c.newOp(id => ({ id, t: 'del', ids }))) c.did({ kind: 'del', ids });
}

function pageMenu(anchor: Element, c: MenuCtx) {
  const L = c.state.layout(), i = Math.max(0, c.ink().pageInView());
  const page = L.ids[i];
  popMenu(anchor, [
    h('div', { class: 'menu-head', 'data-testid': 'page-head' }, `Page ${i + 1} of ${L.count}`),
    btn('Insert page below', () => insertPage(c, i), {}, 'pgins'),
    btn('Duplicate page', () => duplicatePage(c, i), {}, 'dup'),
    btn('Delete page', () => deletePage(c, i), {}, 'trash'),
    h('hr'),
    btn('Clear page', () => clear(c, page), {}, 'eraser'),
    btn('Clear all pages', () => clear(c), {}, 'eraser'),
  ]);
}

// ---------- background ----------

function bgMenu(anchor: Element, c: MenuCtx) {
  const m = popMenu(anchor, [], { stay: true, cls: 'bgmenu' });
  const draw = () => {
    const meta = c.meta(), bg = meta?.bg ?? 'blank', gap = bgStep(bg, meta?.bgGap), w = meta?.bgW;
    const set = (change: Parameters<MenuCtx['setLook']>[0]) => { c.setLook(change).then(draw); };
    const wi = WIDTHS.indexOf(w);
    const stepper = (label: string, value: string, minus: () => void, plus: () => void, off: boolean) =>
      h('div', { class: 'stepper' + (off ? ' off' : '') }, h('span', { class: 'st-label' }, label),
        h('button', { 'aria-label': label + ' smaller', onclick: minus, disabled: off }, '−'),
        h('span', { class: 'st-value', 'data-testid': label === 'Line spacing' ? 'bg-gap' : 'bg-w' }, value),
        h('button', { 'aria-label': label + ' larger', onclick: plus, disabled: off }, '+'));
    const blank = bg === 'blank';
    const clampGap = (v: number) => Math.min(BG_GAP_MAX, Math.max(BG_GAP_MIN, v));
    m.replaceChildren(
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

// ---------- floating palette settings ----------

function paletteMenu(anchor: Element, c: MenuCtx) {
  const m = popMenu(anchor, [], { stay: true, cls: 'bgmenu palmenu' });
  const draw = () => {
    const st = c.palette(), ids = c.paletteIds(), off = !st.on;
    const set = (change: Partial<PaletteSettings>) => { c.setPalette(change); draw(); };
    const pick = (id: string) => {
      const all = c.paletteChoices().map(x => x.id);
      const next = ids.includes(id) ? ids.filter(x => x !== id) : all.filter(x => x === id || ids.includes(x));
      if (next.length) set({ tools: next });
    };
    m.replaceChildren(
      h('div', { class: 'menu-head' }, 'Floating palette'),
      toggle('Floating palette', st.on, () => set({ on: !st.on })),
      toggle('Keep open after picking', st.keep, () => set({ keep: !st.keep })),
      h('div', { class: 'menu-head' }, 'Tools in the palette'),
      h('div', { class: 'row paltools' }, ...c.paletteChoices().map(it =>
        h('button', { class: ids.includes(it.id) ? 'on' : '', 'aria-pressed': String(ids.includes(it.id)), 'aria-label': 'In palette: ' + it.label,
          title: it.label, onclick: () => pick(it.id) }, it.icon))),
      h('hr'),
      toggle('Follow my hand', st.follow, () => set({ follow: !st.follow })),
      h('div', { class: 'stepper' + (st.follow ? '' : ' off') }, h('span', { class: 'st-label' }, 'Circle of influence'),
        h('button', { 'aria-label': 'Circle smaller', disabled: !st.follow, onclick: () => set({ radius: Math.max(80, st.radius - 20) }) }, '−'),
        h('span', { class: 'st-value', 'data-testid': 'pal-radius' }, `${st.radius} px`),
        h('button', { 'aria-label': 'Circle larger', disabled: !st.follow, onclick: () => set({ radius: Math.min(400, st.radius + 20) }) }, '+')),
      h('div', { class: 'row kinds' }, ...(['left', 'right'] as const).map(k =>
        h('button', { class: st.hand === k ? 'on' : '', 'aria-pressed': String(st.hand === k), onclick: () => set({ hand: k }) },
          k === 'left' ? 'Left hand' : 'Right hand'))),
    );
    m.classList.toggle('pal-off', off);
  };
  draw();
}

// ---------- the menu ----------

export function openMore(anchor: Element, c: MenuCtx) {
  const meta = c.meta(), pages = meta?.pages ?? 'a4', lk = c.locks();
  const item = (label: string, on: boolean, fn: () => void) =>
    h('button', { class: on ? 'on' : '', 'aria-pressed': String(on), onclick: fn }, label);
  popMenu(anchor, [
    h('button', { class: 'note-title', 'data-testid': 'title', title: 'Rename', 'aria-label': 'Rename note', onclick: () => c.rename() },
      h('span', { class: 'tt' }, c.title()), icon('pencil')),
    h('hr'),
    ...(() => {
      const tools = c.foldedTools();
      return tools.length ? [h('div', { class: 'menu-tools', 'data-testid': 'menu-tools' }, ...tools.map(t =>
        h('button', { class: t.on ? 'on' : '', 'aria-label': t.label, title: t.label, onclick: () => t.run() }, t.icon))), h('hr')] : [];
    })(),
    h('button', { 'aria-label': 'Paste', onclick: () => c.paste(), disabled: !c.canPaste() }, icon('paste'), 'Paste'),
    btn('Insert image', () => c.pickImage(), {}, 'image'),
    toggle('Follow', c.follow(), () => c.setFollow(!c.follow())),
    toggle('Dim outside the followed view', c.dim(), () => c.setDim(!c.dim())),
    h('hr'),
    pages === 'a4' ? btn('Page…', () => pageMenu(anchor, c), { 'data-testid': 'page-menu' }, 'page') : null,
    c.whiteboard ? btn('Clear whiteboard', () => clear(c), {}, 'eraser') : null,
    btn('Pin area', () => c.pinArea(), {}, 'pin'),
    btn('Fit page width', () => c.ink().fitWidth(), {}, 'fit'),
    toggle('Lock zoom', lk.zoom, () => c.setLock('zoom', !lk.zoom)),
    btn('Reset view', () => c.ink().resetView(), {}, 'reset'),
    toggle('Scroll up and down only', lk.pan, () => c.setLock('pan', !lk.pan)),
    toggle('Draw with finger', c.finger(), () => c.setFinger(!c.finger())),
    h('hr'),
    item('A4 pages', pages === 'a4', () => c.setLook({ pages: 'a4' })),
    item('Infinite canvas', pages === 'infinite', () => c.setLook({ pages: 'infinite' })),
    btn('Background…', () => bgMenu(anchor, c), {}, 'lined'),
    btn('Palette…', () => paletteMenu(anchor, c), { 'data-testid': 'palette-menu' }, 'palette'),
    h('hr'),
    btn('Export PDF', () => c.exportPdf(), {}, 'pdf'),
    btn('Help', () => c.help(), { 'data-testid': 'help-menu' }, 'help'),
    h('hr'),
    versionRow(),
  ]);
}

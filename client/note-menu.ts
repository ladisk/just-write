// The "More" menu of a note: title (rename), paste, follow, page actions (insert, duplicate, delete, clear), view (fit width,
// zoom and scroll locks), page kind and background, PDF export. Loaded on the first tap on
// "More", so it is not in the startup bundle.

import { INS_TOP, type Img, type NoteMeta, type Op, type Stroke } from '../shared/ops.ts';
import type { NoteState } from '../shared/state.ts';
import type { Ink } from './ink.ts';
import type { Action } from './note.ts';
import type { PaletteItem, PaletteSettings } from './palette.ts';
import { bgMenu, btn, paletteMenu, toggle } from './menus.ts';
import type { Look } from './note-meta.ts';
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
  setLook(change: Look): Promise<void>;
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

// ---------- page actions ----------

/** Visible items on a page (the page they were written on). */
const itemsOn = (c: MenuCtx, page: string) => c.state.visible().filter(e => c.state.ownerOf(e.id) === page);

export function insertPage(c: MenuCtx, i: number) {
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
    toggle('Lock zoom', lk.zoom, () => c.setLock('zoom', !c.locks().zoom)),
    btn('Reset view', () => c.ink().resetView(), {}, 'reset'),
    toggle('Scroll up and down only', lk.pan, () => c.setLock('pan', !c.locks().pan)),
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

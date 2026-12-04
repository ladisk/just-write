// The "More" menu of a note: title (rename); Add (paste, image, pin, page actions); View (fit width, reset,
// zoom and scroll locks, follow); Page style (kind, background); PDF export; Settings (this device). Loaded on the first tap on
// "More", so it is not in the startup bundle.

import { INS_TOP, type Img, type NoteMeta, type Op, type Stroke } from '../shared/ops.ts';
import type { NoteState } from '../shared/state.ts';
import type { Ink } from './ink.ts';
import type { Action } from './note.ts';
import type { SettingsHooks } from './list-settings.ts';
import { bgMenu, btn, toggle } from './menus.ts';
import type { Look } from './note-meta.ts';
import { h, icon, popMenu } from './ui.ts';

type Item = { stroke?: Stroke; img?: Img };

export interface MenuCtx {
  state: NoteState;
  ink(): Ink;
  meta(): NoteMeta | undefined;
  whiteboard: boolean;
  /** "Pin area": drag a rectangle; it is shown in a floating window. */
  pinArea(): void;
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
  /** What the Settings menu needs from this note (see list-settings.ts). */
  settings(): SettingsHooks;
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

/** A compact button of a row: the icon above a short name; `name` is what it is called (aria-label). */
const rowBtn = (name: string, short: string, ic: string, fn: () => void, extra: Record<string, string | boolean> = {}) =>
  h('button', { class: 'rb', 'aria-label': name, ...extra, onclick: fn }, icon(ic), h('span', {}, short));
/** A switch in a row: blue when on, flips in place and keeps the menu open. */
const rowSwitch = (name: string, short: string, ic: string, on: boolean, fn: () => void) =>
  h('button', { class: 'rb' + (on ? ' on' : ''), role: 'switch', 'aria-checked': String(on), 'aria-label': name,
    onclick: (e: Event) => {
      const b = e.currentTarget as HTMLElement; fn();
      const v = b.getAttribute('aria-checked') !== 'true'; b.classList.toggle('on', v); b.setAttribute('aria-checked', String(v));
    } }, icon(ic), h('span', {}, short));
/** A submenu entry with a grey hint beside its name. */
const sub = (label: string, hint: string, fn: () => void, attrs: Record<string, string> = {}) =>
  h('button', { 'aria-label': label, ...attrs, onclick: fn }, label, h('span', { class: 'hint' }, hint));

/** "Page style...": A4 or infinite on top, the background below. */
function pageStyle(anchor: Element, c: MenuCtx) {
  bgMenu(anchor, c, redraw => {
    const pages = c.meta()?.pages ?? 'a4';
    const kind = (label: string, v: 'a4' | 'infinite') =>
      h('button', { class: v === pages ? 'on' : '', 'aria-pressed': String(v === pages), onclick: () => { c.setLook({ pages: v }).then(redraw); } }, label);
    return [h('div', { class: 'menu-head' }, 'Page style'), h('div', { class: 'row kinds' }, kind('A4 pages', 'a4'), kind('Infinite canvas', 'infinite'))];
  });
}

export function openMore(anchor: Element, c: MenuCtx) {
  const pages = c.meta()?.pages ?? 'a4', lk = c.locks();
  popMenu(anchor, [
    h('button', { class: 'note-title', 'data-testid': 'title', title: 'Rename', 'aria-label': 'Rename note', onclick: () => c.rename() },
      h('span', { class: 'tt' }, c.title()), icon('pencil')),
    h('hr'),
    ...(() => {
      const tools = c.foldedTools();
      return tools.length ? [h('div', { class: 'menu-tools', 'data-testid': 'menu-tools' }, ...tools.map(t =>
        h('button', { class: t.on ? 'on' : '', 'aria-label': t.label, title: t.label, onclick: () => t.run() }, t.icon))), h('hr')] : [];
    })(),
    h('div', { class: 'menu-head', 'data-testid': 'group-add' }, 'Add'),
    h('div', { class: 'row grid' },
      rowBtn('Paste', 'Paste', 'paste', () => c.paste(), { disabled: !c.canPaste() }),
      rowBtn('Insert image', 'Image', 'image', () => c.pickImage()),
      rowBtn('Pin area', 'Pin area', 'pin', () => c.pinArea())),
    pages === 'a4' ? sub('Page…', 'insert, duplicate, delete, clear', () => pageMenu(anchor, c), { 'data-testid': 'page-menu' }) : null,
    c.whiteboard ? btn('Clear whiteboard', () => clear(c), {}, 'eraser') : null,
    h('hr'),
    h('div', { class: 'menu-head', 'data-testid': 'group-view' }, 'View'),
    h('div', { class: 'row grid' },
      rowBtn('Fit width', 'Fit width', 'fit', () => c.ink().toggleFit()),
      rowBtn('Reset view', 'Reset', 'reset', () => c.ink().resetView()),
      rowSwitch('Lock zoom', 'Lock zoom', 'lock', lk.zoom, () => c.setLock('zoom', !c.locks().zoom)),
      rowSwitch('Scroll up and down only', 'Up/down only', 'updown', lk.pan, () => c.setLock('pan', !c.locks().pan))),
    toggle('Follow (others see my view)', c.follow(), () => c.setFollow(!c.follow())),
    h('hr'),
    sub('Page style…', 'A4 or infinite, background', () => pageStyle(anchor, c), { 'data-testid': 'pagestyle-menu' }),
    btn('Export PDF', () => c.exportPdf(), {}, 'pdf'),
    h('hr'),
    sub('Settings…', 'finger, palette, dim, pens, help, version', async () => {
      (await import('./list-settings.ts')).openSettings(anchor, c.settings());
    }, { 'data-testid': 'settings-menu' }),
  ], { cls: 'more' });
}

// Note view: toolbar plus the ink view, wired to the note state, the local store and sync.

import { applyM, isWhiteboard, invM, round2, type Dash, type Img, type LiveMsg, type LivePin, type Matrix, type NoteMeta, type Op, type Stroke } from '../shared/ops.ts';
import { NoteState } from '../shared/state.ts';
import * as assets from './assets.ts';
import * as clip from './clipboard.ts';
import * as db from './db.ts';
import * as dev from './device.ts';
import { showLogo } from './logo.ts';
import { gestures, run as runAction, type ActionCallbacks } from './gestures.ts';
import { createInk, SHAPES, type Ink, type SavedView, type ShapeKind, type ToolKind } from './ink.ts';
import { shown } from './look.ts';
import { dateButton, saveLook, saveTitle, type Look } from './note-meta.ts';
import * as pens from './pens.ts';
import { initPressNames } from './press-name.ts';
import { nextId, raiseCounter, type Sync } from './sync.ts';
import { alertBox, ask, h, icon, menuClosedBy, popMenu, setDot, statusDot } from './ui.ts';
import type { MenuCtx } from './note-menu.ts';
import type { Pins, RemotePins } from './pins.ts';
import type { PaletteHost, PaletteItem, PaletteSettings } from './palette.ts';

/** Whether a note has pinned areas on this device (pins.ts is loaded only then). */
function hasPins(note: string) {
  try { return (JSON.parse(localStorage.getItem('jw-pins') ?? '{}')[note]?.length ?? 0) > 0; } catch { return false; }
}

/** Where each note was left on this device (jw-views: note → view), the most recent last, for the latest MAX_VIEWS notes. */
const VIEWS = 'jw-views', MAX_VIEWS = 300;
function readViews(): Record<string, SavedView> {
  try { return JSON.parse(localStorage.getItem(VIEWS) ?? '{}'); } catch { return {}; }
}
function writeView(note: string, v: SavedView) {
  const all = readViews();
  delete all[note]; all[note] = v;
  const keys = Object.keys(all);
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX_VIEWS))) delete all[k];
  try { localStorage.setItem(VIEWS, JSON.stringify(all)); } catch { /* full: the note opens at the top next time */ }
}

const TOOLBAR_H = 56;
/** Shortcut keys shown in the button titles. */
const KEYS: Record<string, string> = { eraser: 'E', lasso: 'L', shape: 'S', laser: 'P' };

/** One entry per local action; undo and redo make new ops, so they sync. */
type Action =
  | { kind: 'add' | 'del'; ids: string[] }
  | { kind: 'move'; ids: string[]; dx: number; dy: number }
  | { kind: 'recolor'; ids: string[]; from: Record<string, string>; to: string }
  | { kind: 'xform'; ids: string[]; m: Matrix }
  | { kind: 'style'; ids: string[]; from: Record<string, StyleVal>; to: StyleVal }
  /** Items put on another page: new copies `to` replace `from`. */
  | { kind: 'replace'; from: string[]; to: string[] }
  /** Pages inserted (undo deletes them) or deleted (undo brings them back). */
  | { kind: 'pgadd' | 'pgdel'; pages: string[] }
  | { kind: 'multi'; parts: Action[] };
export type { Action };
type StyleVal = { w?: number; dash?: Dash | null; gap?: number | null };
type Item = { stroke?: Stroke; img?: Img };
const firstY = (e: Item) => e.stroke ? e.stroke.p[1] : e.img!.y;


let toolKind: ToolKind = 'pen';
/** The last used shape, per device: one tap on the shape button picks it again. */
let shapeKind: ShapeKind = dev.lastShape();
const LONG_PRESS = 400;
const SHAPE_NAMES = dev.SHAPE_NAMES;

export async function renderNote(root: HTMLElement, sync: Sync, noteId: string, back: () => void) {
  const state = new NoteState();
  const t0 = performance.now();
  state.applyAll(await db.loadOps(noteId));
  raiseCounter(Math.max(0, ...Object.values(state.have())));
  let meta: NoteMeta | undefined = await db.getNote(noteId);
  let follow = localStorage.getItem('jw-follow') !== 'off';
  const undoStack: Action[] = [], redoStack: Action[] = [];

  /**
   * Saves an op made here. Writing in a note that is in the trash brings it back first, so the
   * work is never in the trash.
   */
  function saveOp(op: Op) {
    if (meta?.deleted) restore();
    sync.saveOp(noteId, op);
  }
  async function restore() {
    if (!meta?.deleted) return;
    meta = { ...meta, deleted: undefined };
    showTrashed();
    await db.putNotes([meta]);
    await sync.saveMeta({ note: noteId, deleted: false });
  }
  const trashBar = h('div', { class: 'bar trashbar', 'data-testid': 'trashbar' },
    h('span', {}, 'This note is in the trash'), h('button', { onclick: () => restore() }, 'Restore'));
  /** The trash bar is in the page only while the note is in the trash. */
  function showTrashed() {
    const on = !!meta?.deleted;
    if (on && !trashBar.isConnected) root.append(trashBar);
    else if (!on) trashBar.remove();
    document.body.classList.toggle('note-trashed', on);
  }
  function makeOp(build: (id: string) => Op): boolean { return newOp(build) !== null; }
  /** Makes, applies and saves one op; returns its id, or null if this device cannot write yet. */
  function newOp(build: (id: string) => Op): string | null {
    const id = nextId();
    if (!id) return null;
    const op = build(id);
    ink.apply(state.apply(op));
    saveOp(op);
    return id;
  }
  /** An op that adds an item given in display coordinates, on page `pg` with offset `off`. */
  function itemOp(id: string, it: Item, off: number, pg?: string): Op {
    const on = pg ? { pg } : {};
    if (it.stroke) return { id, t: 'add', stroke: { ...it.stroke, p: off ? it.stroke.p.map((v, i) => i & 1 ? round2(v - off) : v) : it.stroke.p }, ...on };
    return { id, t: 'img', img: { ...it.img!, y: round2(it.img!.y - off) }, ...on };
  }
  /** Adds items given in display coordinates, each on the page under its first point; returns the new ids. */
  function addItems(items: Item[], place: (it: Item) => { off: number; pg?: string } = it => state.placeAt(firstY(it))): string[] {
    const ops: Op[] = [];
    for (const it of items) {
      const id = nextId();
      if (!id) break;
      const at = place(it);
      ops.push(itemOp(id, it, at.off, at.pg));
    }
    ink.apply(ops.flatMap(op => state.apply(op)));
    for (const op of ops) saveOp(op);
    return ops.map(op => op.id);
  }
  /**
   * After a move or xform: an item whose first point should now be at display y `want(id)` but
   * is not, or that is now over another page, is put right: by a move within base pages, or by a
   * copy on the new page that replaces it. Returns the ids that were replaced, old to new.
   */
  function rehome(ids: string[], want: Map<string, number>, parts: Action[]) {
    const moves = new Map<number, string[]>(), from: string[] = [], items: { it: Item; off: number; pg?: string }[] = [];
    for (const id of ids) {
      const f = state.frame(id), Y = want.get(id);
      if (!f || Y === undefined) continue;
      const at = state.placeAt(Y), fy = firstY(f), own = state.ownerOf(id);
      if (own === at.page && Math.abs(fy + at.off - Y) < 0.02) continue;
      if (!at.pg && parseSlotLike(own)) {
        const dy = round2(Y - at.off - fy);
        if (dy) { const l = moves.get(dy); if (l) l.push(id); else moves.set(dy, [id]); }
        continue;
      }
      // a page of its own (or onto one): a copy on that page, placed where it is seen
      const d = Y - at.off - fy;
      const it: Item = f.stroke ? { stroke: { ...f.stroke, p: f.stroke.p.map((v, i) => i & 1 ? round2(v + d) : v) } }
        : { img: { ...f.img!, y: round2(f.img!.y + d) } };
      from.push(id); items.push({ it, off: 0, pg: at.pg });
    }
    for (const [dy, g] of moves) if (makeOp(id => ({ id, t: 'move', ids: g, dx: 0, dy }))) parts.push({ kind: 'move', ids: g, dx: 0, dy });
    const map = new Map<string, string>();
    if (from.length) {
      let k = 0;
      const to = addItems(items.map(x => x.it), () => items[k++]);
      const old = from.slice(0, to.length);
      if (to.length && makeOp(id => ({ id, t: 'del', ids: old }))) {
        parts.push({ kind: 'replace', from: old, to });
        old.forEach((o, i) => map.set(o, to[i]));
      }
    }
    return map;
  }
  const parseSlotLike = (page: string | undefined) => !!page && page.startsWith('#');
  /** First points of items as shown. */
  const firstYs = (ids: string[]) => new Map(ids.flatMap(id => { const e = state.get(id); return e ? [[id, firstY(e)] as [string, number]] : []; }));
  function didAll(parts: Action[]) { if (parts.length) did(parts.length === 1 ? parts[0] : { kind: 'multi', parts }); }
  function reselect(ids: string[], map: Map<string, string>) { if (map.size) ink.select(ids.map(id => map.get(id) ?? id)); }
  function recolorOps(groups: Record<string, string[]>) {
    for (const [color, ids] of Object.entries(groups)) makeOp(id => ({ id, t: 'recolor', ids, color }));
  }
  function run(a: Action, forward: boolean) {
    switch (a.kind) {
      case 'add': case 'del': {
        const del = (a.kind === 'add') !== forward;
        makeOp(id => ({ id, t: del ? 'del' : 'undel', ids: a.ids }));
        break;
      }
      case 'move': {
        const k = forward ? 1 : -1;
        makeOp(id => ({ id, t: 'move', ids: a.ids, dx: k * a.dx, dy: k * a.dy }));
        break;
      }
      case 'recolor': {
        if (forward) recolorOps({ [a.to]: a.ids });
        else {
          const groups: Record<string, string[]> = {};
          for (const id of a.ids) (groups[a.from[id]] ??= []).push(id);
          recolorOps(groups);
        }
        break;
      }
      case 'xform':
        makeOp(id => ({ id, t: 'xform', ids: a.ids, m: forward ? a.m : invM(a.m) }));
        break;
      case 'style': {
        if (forward) { makeOp(id => ({ id, t: 'style', ids: a.ids, ...a.to })); break; }
        const groups = new Map<string, string[]>();
        for (const id of a.ids) { const k = JSON.stringify(a.from[id]); groups.set(k, [...(groups.get(k) ?? []), id]); }
        for (const [k, ids] of groups) makeOp(id => ({ id, t: 'style', ids, ...JSON.parse(k) }));
        break;
      }
      case 'replace':
        makeOp(id => ({ id, t: forward ? 'undel' : 'del', ids: a.to }));
        makeOp(id => ({ id, t: forward ? 'del' : 'undel', ids: a.from }));
        break;
      case 'pgadd': case 'pgdel': {
        const del = (a.kind === 'pgadd') !== forward;
        makeOp(id => ({ id, t: del ? 'pgdel' : 'pgundel', pages: a.pages }));
        break;
      }
      case 'multi':
        for (const p of forward ? a.parts : [...a.parts].reverse()) run(p, forward);
    }
  }
  function did(a: Action) { undoStack.push(a); redoStack.length = 0; }
  function undo() { const a = undoStack.pop(); if (!a) return; redoStack.push(a); run(a, false); }
  function redo() { const a = redoStack.pop(); if (!a) return; undoStack.push(a); run(a, true); }

  // ---------- selection actions ----------
  function recolor(color: string) {
    const colorOf = (id: string) => { const e = state.get(id); return e?.stroke?.color ?? e?.img?.tint; };
    const ids = ink.selection().filter(id => colorOf(id));
    if (!ids.length) return;
    const from: Record<string, string> = {};
    for (const id of ids) from[id] = colorOf(id)!;
    if (makeOp(id => ({ id, t: 'recolor', ids, color }))) did({ kind: 'recolor', ids, from, to: color });
  }
  /** Width or line type of the selected strokes. */
  function restyle(to: StyleVal) {
    const ids = ink.selection().filter(id => state.get(id)?.stroke);
    if (!ids.length) return;
    const from: Record<string, StyleVal> = {};
    for (const id of ids) {
      const st = state.get(id)!.stroke!;
      from[id] = { ...(to.w !== undefined && { w: st.w }), ...(to.dash !== undefined && { dash: st.dash ?? null }), ...(to.gap !== undefined && { gap: st.gap ?? null }) };
    }
    if (makeOp(id => ({ id, t: 'style', ids, ...to }))) did({ kind: 'style', ids, from, to });
  }
  function duplicate() {
    const d = 16;
    const ids = addItems(ink.selection().map(id => state.get(id)).filter(e => !!e).map((it): Item => it.stroke
      ? { stroke: { ...it.stroke, p: it.stroke.p.map(v => round2(v + d)) } }
      : { img: { ...it.img!, x: round2(it.img!.x + d), y: round2(it.img!.y + d) } }));
    if (!ids.length) return;
    did({ kind: 'add', ids });
    ink.select(ids);
  }
  function cut() { copySelection(); deleteSelection(); }
  function deleteSelection() {
    const ids = ink.selection();
    if (ids.length && makeOp(id => ({ id, t: 'del', ids }))) did({ kind: 'del', ids });
    ink.select([]);
  }
  function copySelection() {
    const items = ink.selection().map(id => state.get(id)!).filter(Boolean);
    clip.copy(items);
  }
  function paste() {
    const c = clip.get();
    if (!c) return;
    const [cx, cy] = ink.center();
    const ids = addItems(c.items.map((it): Item => it.stroke
      ? { stroke: { ...it.stroke, p: it.stroke.p.map((v, i) => round2(v + (i & 1 ? cy : cx))) } }
      : { img: { ...it.img!, x: round2(it.img!.x + cx), y: round2(it.img!.y + cy) } }));
    if (!ids.length) return;
    did({ kind: 'add', ids });
    toolKind = 'lasso'; markTool();
    ink.select(ids);
    // images from another note: this note gets its own copy of the files
    const shas = c.items.flatMap(it => it.img ? [it.img.asset] : []);
    if (shas.length) assets.adopt(noteId, shas);
  }

  // ---------- solve maths ----------
  /** "Solve maths": reads the selected handwriting, solves it, and can put the result to its right. */
  async function solveSelection() {
    const strokes = ink.selection().map(id => state.get(id)?.stroke).filter((st): st is Stroke => !!st);
    let mod: typeof import('./math.ts');
    // not in the offline cache (vite.config.ts): loaded from the server on first use
    try { mod = await import('./math.ts'); }
    catch { alertBox('Solve maths needs a connection to the server. Try again when online.'); return; }
    const written = mod.writing(strokes);
    if (!written.length) { alertBox('Select handwritten maths first.'); return; }
    const b = mod.strokeBounds(written);
    await mod.solveMaths(written, {
      color: written[0].color,
      em: lines => Math.min(40, Math.max(14, 0.45 * (b.y1 - b.y0) / Math.max(1, lines))),
      async insert(bytes, w, h) {
        const asset = await assets.store(noteId, bytes, 'image/png');
        const ids = addItems([{ img: { asset, x: round2(b.x1 + 12), y: round2(b.y0), w: round2(w), h: round2(h), tint: written[0].color } }]);
        if (!ids.length) throw new Error('this note cannot be changed on this device');
        did({ kind: 'add', ids });
        ink.select(ids);
      },
    });
  }

  // ---------- images ----------
  /** "Insert image": the file picker (on the iPad: camera, photos or files). */
  function pickImage() {
    const input = h('input', { type: 'file', accept: 'image/*', style: 'display:none' }) as HTMLInputElement;
    input.addEventListener('change', () => { if (input.files?.length) insertImages([...input.files]); input.remove(); });
    root.append(input);
    input.click();
  }
  /** Scales the images down, stores them, and places them at the middle of the view, selected. */
  async function insertImages(files: File[]) {
    const pics = files.filter(f => f.type.startsWith('image/'));
    if (!pics.length) return;
    const im = await import('./image.ts');
    const items: Item[] = [];
    const [cx, cy] = ink.center(), v = ink.viewSize(), maxW = (meta?.pages ?? 'a4') === 'a4' ? 476 : Infinity;
    for (const f of pics) {
      try {
        const p = await im.prepareImage(f);
        const asset = await assets.store(noteId, p.bytes, p.type);
        const [w, h] = im.placeSize(p.w, p.h, v.w, v.h, maxW), d = items.length * 16;
        items.push({ img: { asset, x: round2(cx - w / 2 + d), y: round2(cy - h / 2 + d), w, h } });
      } catch (e) { console.warn('image:', e); }
    }
    if (!items.length) { alertBox('The image could not be read.'); return; }
    const ids = addItems(items);
    if (!ids.length) return;
    did({ kind: 'add', ids });
    toolKind = 'lasso'; markTool();
    ink.select(ids);
  }
  /** Ctrl+V: an image from the system clipboard, else the app's own clipboard. */
  const onPaste = (e: ClipboardEvent) => {
    if ((e.target as Element)?.closest?.('input, textarea, [contenteditable]') || document.querySelector('.modal-back, .help')) return;
    const files = [...(e.clipboardData?.files ?? [])].filter(f => f.type.startsWith('image/'));
    e.preventDefault();
    if (files.length) insertImages(files); else paste();
  };
  document.addEventListener('paste', onPaste);
  // keyboard shortcuts (listed in the Help page); never in a text field or while a dialog is open
  const onKey = (e: KeyboardEvent) => {
    if (e.altKey || e.isComposing || (e.target as Element)?.closest?.('input, textarea, [contenteditable]') || document.querySelector('.modal-back, .help')) return;
    const k = e.key.toLowerCase(), sel = ink.selection().length;
    let ok = true;
    if (e.ctrlKey || e.metaKey) {
      if (k === 'z') { if (e.shiftKey) redo(); else undo(); }
      else if (k === 'y') redo();
      else if (k === 'c' && sel) copySelection();
      else if (k === 'x' && sel) cut();
      else if (k === 'a') selectAll();
      else if (k === '=' || k === '+') ink.zoomBy(1.25);
      else if (k === '-') ink.zoomBy(0.8);
      else if (k === '0') ink.toggleFit();
      else ok = false;
    } else if (e.shiftKey || (e.repeat && !sel)) ok = false;
    else if ((k === 'delete' || k === 'backspace') && sel) deleteSelection();
    else if (k === 'escape' && sel && !document.querySelector('.menu, .spanel')) ink.select([]);
    else if (k === '0') ink.toggleFit();
    else if (/^[1-9]$/.test(k) && presets[+k - 1]) usePreset(presets[+k - 1]);
    else if (k === 'e') setTool('eraser');
    else if (k === 'l') setTool('lasso');
    else if (k === 's') setTool(shapeKind);
    else if (k === 'p') setTool('laser');
    else if (k === 'h' && presets.some(x => x.tool === 'hl')) usePreset(presets.find(x => x.tool === 'hl')!);
    else if (k === 'f') setFollow(!follow);
    else ok = false;
    if (ok) e.preventDefault();
  };
  /** Ctrl+A: everything on the page in view, or on the whole infinite canvas. */
  function selectAll() {
    const page = ink.layout()?.ids[ink.pageInView()];
    const ids = state.visible().filter(e => !page || state.ownerOf(e.id) === page).map(e => e.id);
    if (!ids.length) return;
    toolKind = 'lasso'; markTool();
    ink.select(ids);
  }
  document.addEventListener('keydown', onKey);

  // ---------- toolbar ----------
  // a small title in the bottom-left corner (the pen passes through it), and at the top of the More menu
  let title = meta?.title ?? 'Untitled';
  const titleEl = h('div', { class: 'ntitle', 'data-testid': 'note-title' }, title);
  const showTitle = () => { titleEl.textContent = title; titleEl.title = title; };
  async function rename() {
    const t = await ask('Rename note', title, dateButton(meta?.created ?? Date.now()));
    if (!t) return;
    title = t; showTitle();
    await saveTitle(sync, noteId, t);
  }
  // ---------- pens ----------
  let presets = pens.load();
  let activeId = pens.loadActive() ?? '';
  if (!presets.some(p => p.id === activeId)) activeId = presets[0].id;
  const preset = () => presets.find(p => p.id === activeId) ?? presets[0];
  if (toolKind === 'pen' || toolKind === 'hl') toolKind = preset().tool;
  /** The tool shown now and the one before it ("Last tool" of the gestures toggles between them). */
  let shownTool = { kind: toolKind, preset: activeId }, prevTool: typeof shownTool | null = null;
  const strip = h('div', { class: 'pens', 'data-testid': 'pens' });
  const penBtn = (p: pens.Preset) => {
    const b = h('button', { class: 'tool pen', 'data-preset': p.id, 'data-tool': p.tool });
    paintPen(b, p);
    b.addEventListener('click', () => {
      if (menuClosedBy(b)) return;   // this tap closed the open editor
      const cur = presets.find(x => x.id === b.dataset.preset);
      if (!cur) return;
      if (activeId === cur.id && toolKind === cur.tool) editPen(b, cur);
      else usePreset(cur);
    });
    return b;
  };
  function paintPen(b: HTMLElement, p: pens.Preset) {
    const name = pens.label(p);
    b.setAttribute('aria-label', name);
    const i = presets.findIndex(x => x.id === p.id), key = [i < 9 ? String(i + 1) : '', p.tool === 'hl' && presets.find(x => x.tool === 'hl') === p ? 'H' : ''].filter(Boolean).join(' or ');
    b.title = `${name}, ${p.w} pt${key ? ` (${key})` : ''} (tap again to edit)`;
    b.dataset.tool = p.tool;
    b.replaceChildren(pens.penIcon(p));
  }
  const addBtn = h('button', { class: 'tool add', title: 'Add a pen', 'aria-label': 'Add pen' }, icon('plus'));
  addBtn.addEventListener('click', () => {
    const p = pens.copyOf(preset());
    presets = [...presets, p]; pens.save(presets);
    renderPens(); usePreset(p);
    const b = strip.querySelector<HTMLElement>(`[data-preset="${p.id}"]`)!;
    b.scrollIntoView({ inline: 'nearest', block: 'nearest' });
    editPen(b, p);
  });
  /** Fits the toolbar to the screen again (fitBar, set once the toolbar exists). */
  let refit = () => {};
  function renderPens() {
    strip.replaceChildren(...presets.map(penBtn)); markTool(); refit();
    strip.querySelector('.on')?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
    fade();
  }
  /** Fades the clipped edge of the pen row, so it shows that it scrolls. */
  function fade() {
    const w = strip.parentElement;
    if (!w) return;
    w.classList.toggle('fade-l', strip.scrollLeft > 1);
    w.classList.toggle('fade-r', strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 1);
  }
  strip.addEventListener('scroll', fade, { passive: true });
  addEventListener('resize', fade);
  /** The hint bar of "Pin area" while it waits for its drag (declared early: setTool reads it). */
  let pickHint: HTMLElement | null = null;
  function usePreset(p: pens.Preset) {
    if (pickHint) ink.cancelPick();   // another tool ends "Pin area"
    ink?.select([]);   // tapping a pen while something is selected switches pen
    activeId = p.id; pens.saveActive(p.id);
    toolKind = p.tool; markTool();
  }
  async function editPen(b: HTMLElement, p: pens.Preset, at: Element = b) {
    const ed = await import('./style-editor.ts');
    ed.openEditor(at, {
      title: 'Pen', value: p, kind: true,
      onChange(v) {
        const i = presets.findIndex(x => x.id === p.id);
        if (i < 0) return;
        const next = pens.fromStyle(p.id, v);
        presets = presets.map(x => x.id === p.id ? next : x); pens.save(presets);
        if (activeId === p.id) toolKind = next.tool;
        paintPen(b, next); markTool();
      },
      onDelete: presets.length > 1 ? () => {
        presets = presets.filter(x => x.id !== p.id); pens.save(presets);
        renderPens();
        if (activeId === p.id) usePreset(presets[0]);
      } : undefined,
    });
  }

  // ---------- toolbar ----------
  const toolButtons: [HTMLElement, ToolKind | 'shape'][] = [];
  const toolBtn = (kind: ToolKind | 'shape', label: string, content: Node, onTap?: (b: HTMLElement) => void) => {
    const b = h('button', { class: 'tool', title: label + (KEYS[kind] ? ` (${KEYS[kind]})` : ''), 'aria-label': label, 'data-tool': kind }, content);
    b.addEventListener('click', () => { if (onTap) onTap(b); else setTool(kind as ToolKind); });
    toolButtons.push([b, kind]);
    return b;
  };
  function setTool(kind: ToolKind) {
    if (pickHint) ink.cancelPick();
    if (kind !== 'lasso') ink?.select([]);
    toolKind = kind; markTool();
  }
  const markTool = () => {
    if (toolKind !== shownTool.kind || ((toolKind === 'pen' || toolKind === 'hl') && activeId !== shownTool.preset)) {
      prevTool = shownTool; shownTool = { kind: toolKind, preset: activeId };
    }
    const isShape = (SHAPES as string[]).includes(toolKind);
    for (const [b, kind] of toolButtons) b.classList.toggle('on', kind === 'shape' ? isShape : kind === toolKind);
    for (const b of strip.querySelectorAll<HTMLElement>('.pen'))
      b.classList.toggle('on', b.dataset.preset === activeId && b.dataset.tool === toolKind);
    shapeBtn.replaceChildren(icon(shapeKind));
    palette?.refresh();
  };
  // Shapes: a tap picks the last used shape; a long press, or a tap while a shape is the tool,
  // opens the menu of shapes. A long press does not also count as a tap.
  const shapeMenu = (b: HTMLElement) => popMenu(b, [h('div', { class: 'menu-head' }, 'Shapes'), ...SHAPES.map(k => {
    const it = h('button', { 'aria-label': SHAPE_NAMES[k], class: k === shapeKind ? 'on' : '' }, icon(k), SHAPE_NAMES[k]);
    it.addEventListener('click', () => useShape(k));
    return it;
  })]);
  function useShape(k: ShapeKind) { shapeKind = k; localStorage.setItem('jw-shape', k); setTool(k); }
  let pressTimer = 0, pressed = false;
  const shapeBtn = toolBtn('shape', 'Shapes', icon(shapeKind), b => {
    if (pressed) { pressed = false; return; }
    if (menuClosedBy(b)) return;   // this tap closed the open menu
    if ((SHAPES as string[]).includes(toolKind)) shapeMenu(b);
    else setTool(shapeKind);
  });
  shapeBtn.addEventListener('pointerdown', () => {
    pressed = false; clearTimeout(pressTimer);
    pressTimer = window.setTimeout(() => { pressed = true; shapeMenu(shapeBtn); }, LONG_PRESS);
  });
  for (const t of ['pointerup', 'pointercancel', 'pointerleave'])
    shapeBtn.addEventListener(t, () => clearTimeout(pressTimer));
  shapeBtn.addEventListener('contextmenu', e => e.preventDefault());
  shapeBtn.setAttribute('data-own-press', '');   // its long press opens the menu, which shows the name
  const moreBtn = h('button', { class: 'tool', title: 'Pages, view and export', 'aria-label': 'More' }, icon('more'));
  moreBtn.addEventListener('click', async () => {
    if (menuClosedBy(moreBtn)) return;
    (await import('./note-menu.ts')).openMore(moreBtn, menuCtx);   // menus load on first use
  });
  async function setLook(change: Look) {
    meta = await saveLook(sync, noteId, change, meta);
    ink.setLook();
  }
  // view locks: the note's own value once its switch in More > View was used, else the device default
  let ownLocks = dev.ownLocks(noteId);
  const locks = () => dev.effectiveLocks(ownLocks);
  // ---------- pinned areas (pins.ts, loaded on first use) ----------
  let pinsP: Promise<Pins> | null = null, pinsApi: Pins | null = null, destroyed = false;
  const pins = () => pinsP ??= import('./pins.ts').then(m => {
    pinsApi = m.initPins({ note: noteId, ink, topInset: () => topY,
      send: list => sync.live(noteId, { t: 'n', pins: list }) });
    if (destroyed) pinsApi.destroy();
    return pinsApi;
  });
  // the pins of the screen being followed (read-only); the module loads when the first message comes
  let remoteP: Promise<RemotePins> | null = null, remoteApi: RemotePins | null = null, remoteList: LivePin[] = [];
  let lead: string | undefined;   // the device whose view is followed
  const pinsBy = new Map<string | undefined, LivePin[]>();
  function remotePins(list: LivePin[]) {
    remoteList = list;
    if (!remoteP && !list.length) return;
    (remoteP ??= import('./pins.ts').then(m => {
      remoteApi = m.initRemotePins(ink);
      if (destroyed) remoteApi.destroy();
      return remoteApi;
    })).then(r => { if (!destroyed) r.set(remoteList); });
  }
  /** "Pin area": the next pen or mouse drag marks the area. */
  function pinArea() {
    ink.select([]);
    pickHint?.remove();
    const hint = pickHint = h('div', { class: 'bar selbar pick-hint', 'data-testid': 'pick-hint' },
      h('span', { class: 'count' }, 'Drag over the area to pin'),
      h('button', { onclick: () => ink.cancelPick() }, 'Cancel'));
    root.append(hint);
    palette?.refresh();   // the palette shows Pin area as the tool in use
    ink.pickRect(box => {
      hint.remove(); if (pickHint === hint) pickHint = null;
      palette?.refresh();
      if (box) pins().then(p => p.add(box));
    });
  }
  function pinSelection() {
    const b = ink.selectionBox();
    if (!b) return;
    const m = 8;
    pins().then(p => p.add({ x0: b.x0 - m, y0: b.y0 - m, x1: b.x1 + m, y1: b.y1 + m }));
    ink.select([]);
  }

  // ---------- floating palette (palette.ts, loaded only while it is on) ----------
  /** The floating palette or the side bar (they share these calls; only the palette moves on a double tap). */
  let palette: { refresh(): void; strokeEnd(): void; destroy(): void; debug(): object; openAt?(x: number, y: number): void } | null = null;
  let paletteP: Promise<void> | null = null, paletteStyle = '';
  let palSet = dev.paletteSettings();
  /** Tools and actions the palette can hold; each calls the function of its toolbar or More-menu twin. */
  function paletteChoices(): PaletteItem[] {
    const isShape = (SHAPES as string[]).includes(toolKind);
    // while "Pin area" waits for its drag, it is the tool in use: no other item is marked
    const picking = !!pickHint;
    const tool = (k: ToolKind): [boolean, () => void] => [!picking && toolKind === k, () => setTool(k)];
    const shape = (k: ShapeKind): [boolean, () => void] => [!picking && toolKind === k, () => useShape(k)];
    const none = () => {};
    // [active, pick]; actions are never active and leave the tool alone
    const pick: Record<string, [boolean, () => void]> = {
      shape: [!picking && isShape, () => setTool(shapeKind)], lasso: tool('lasso'), eraser: tool('eraser'), laser: tool('laser'),
      line: shape('line'), arrow: shape('arrow'), rect: shape('rect'), ellipse: shape('ellipse'),
      undo: [false, undo], redo: [false, redo], image: [false, pickImage], pin: [picking, () => picking ? ink.cancelPick() : pinArea()], paste: [false, paste],
      follow: [follow, () => setFollow(!follow)], finger: [fingerDraws(), () => setFinger(!fingerDraws())],
      addpage: [false, addPage], color: [false, none],
    };
    return dev.paletteBase(presets, shapeKind, preset().color).map(c => {
      const p = presets.find(x => 'pen:' + x.id === c.id);
      return p ? { ...c, active: !picking && activeId === p.id && toolKind === p.tool, pick: () => usePreset(p) }
        : { ...c, active: pick[c.id][0], pick: pick[c.id][1], toggle: c.id === 'follow' || c.id === 'finger' };
    });
  }
  /** "Add page" of the palette: a page after the one in view, as the page menu does. */
  async function addPage() {
    if ((meta?.pages ?? 'a4') !== 'a4') return;
    (await import('./note-menu.ts')).insertPage(menuCtx, Math.max(0, ink.pageInView()));
  }
  /** The palette's colour item: the selection takes the colour, else the current pen. */
  function setColor(c: string) {
    pens.addRecent(c);
    if (ink.selection().length) { recolor(c); renderQuick(); return; }
    presets = presets.map(x => x.id === activeId ? { ...x, color: c } : x); pens.save(presets);
    renderPens();
  }
  /** The full editor (sliders) for the selection, or for the current pen. */
  function moreColors(at: Element) {
    if (ink.selection().length) editSelection(at);
    else editPen(strip.querySelector<HTMLElement>(`[data-preset="${activeId}"]`) ?? (at as HTMLElement), preset(), at);
  }
  /** The ids in the palette: the chosen ones that still exist, or by default all of them. */
  const paletteIds = () => dev.paletteIds(palSet, paletteChoices().map(c => c.id));
  function currentIcon(): Node {
    if (pickHint) return icon('pin');
    if (toolKind === 'pen' || toolKind === 'hl') return pens.penIcon(preset());
    if ((SHAPES as string[]).includes(toolKind)) return icon(shapeKind);
    return icon(toolKind);
  }
  function setPalette(change: Partial<PaletteSettings>) {
    palSet = { ...palSet, ...change };
    dev.savePalette(palSet);
    applyPalette();
  }
  function applyPalette() {
    if (!palSet.on || (palette && paletteStyle !== palSet.style)) { palette?.destroy(); palette = null; paletteP = null; }
    if (!palSet.on) return;
    if (palette) { palette.refresh(); return; }
    const style = palSet.style;
    paletteP ??= (style === 'side' ? import('./sidebar.ts').then(m => m.initSideBar) : import('./palette.ts').then(m => m.initPalette)).then(init => {
      if (destroyed || palette) return;
      if (!palSet.on || palSet.style !== style) { paletteP = null; applyPalette(); return; }
      paletteStyle = style;
      const host: PaletteHost = {
        settings: () => ({ ...palSet, tools: paletteIds() }),
        items: () => { const ids = paletteIds(); return paletteChoices().filter(c => ids.includes(c.id)); },
        current: currentIcon,
        color: { get: () => preset().color, set: setColor, more: moreColors },
        get topInset() { return topY; },
        longPressed: press.pressed,
      };
      palette = init(host);
    });
  }

  // Drawing with a finger: an explicit choice (jw-finger) wins; without one it is on for a device
  // that has never shown a pen, and off once a pen has been seen (jw-pen-seen).
  let penSeen = localStorage.getItem('jw-pen-seen') === '1';
  const fingerDraws = () => dev.fingerDraws(penSeen);
  function setFinger(on: boolean) { dev.setFinger(on); markFinger(); palette?.refresh(); }
  function sawPen() { if (!penSeen) { penSeen = true; localStorage.setItem('jw-pen-seen', '1'); markFinger(); } }

  const menuCtx: MenuCtx = {
    foldedTools,
    settings: () => ({
      palette: { palette: () => palSet, setPalette, paletteChoices, paletteIds },
      finger: fingerDraws, setFinger,
      setDim(on) { dev.setDim(on); ink.redraw(); },
      pensChanged() {
        presets = pens.load();
        if (!presets.some(p => p.id === activeId)) activeId = presets[0].id;
        if (toolKind === 'pen' || toolKind === 'hl') toolKind = preset().tool;
        renderPens(); palette?.refresh();
      },
      help: () => { import('./help.ts').then(m => m.openHelp()); },
    }),
    state, ink: () => ink, meta: () => meta, whiteboard: isWhiteboard(noteId), pinArea, pickImage,
    newOp, addItems, did, didAll, setLook, exportPdf,
    title: () => title, rename, paste, canPaste: () => !!clip.get(),
    follow: () => follow, setFollow,
    locks,
    setLock(k, on) { ownLocks = { ...ownLocks, [k]: on }; dev.setOwnLock(noteId, k, on); },
  };
  async function exportPdf() {
    (await import('./pdf-export.ts')).exportNote({ id: noteId, title, meta, state: () => state });
  }
  const followBtn = h('button', { class: 'tool follow', title: 'Follow the screen that moved last (F)', 'aria-pressed': String(follow),
    'aria-label': 'Follow', 'data-testid': 'follow' }, icon('follow'));
  function setFollow(on: boolean) {
    follow = on;
    localStorage.setItem('jw-follow', follow ? 'on' : 'off');
    followBtn.setAttribute('aria-pressed', String(follow));
    if (!follow) { ink.stopFollowing(); lead = undefined; remotePins([]); }
    palette?.refresh();
  }
  followBtn.addEventListener('click', () => setFollow(!follow));

  // ---------- gestures (the actions are chosen in Settings > Gestures, gestures.ts) ----------
  const actions: ActionCallbacks = {
    undo, redo,
    penEraser: () => { if (toolKind === 'eraser') { usePreset(preset()); return pens.label(preset()); } setTool('eraser'); return 'Eraser'; },
    lastTool: () => {
      const p = prevTool;
      if (!p) return false;
      const pr = presets.find(x => x.id === p.preset);
      if ((p.kind === 'pen' || p.kind === 'hl') && pr) usePreset(pr);
      else if ((SHAPES as string[]).includes(p.kind)) useShape(p.kind as ShapeKind);
      else setTool(p.kind);
    },
    eraser: () => setTool('eraser'), lasso: () => setTool('lasso'), laser: () => setTool('laser'),
    arrow: () => useShape('arrow'), shape: () => setTool(shapeKind),
    palette: at => { if (!at || !palSet.on || palSet.style !== 'float' || !palette?.openAt) return false; palette.openAt(at.x, at.y); },
    fit: () => ink.toggleFit(),
    follow: () => { setFollow(!follow); return follow ? 'Follow on' : 'Follow off'; },
  };
  /** A short label near the top centre for 0.8 s: what a gesture did. In the page only while shown. */
  let flashEl: HTMLElement | null = null, flashTimer = 0;
  function flash(text: string) {
    flashEl ??= h('div', { class: 'zoom-label', role: 'status', 'data-testid': 'gesture-label' });
    flashEl.style.top = bar.getBoundingClientRect().bottom + 12 + 'px';
    flashEl.textContent = text;
    if (!flashEl.isConnected) document.body.append(flashEl);
    clearTimeout(flashTimer);
    flashTimer = window.setTimeout(() => { flashEl?.remove(); flashEl = null; }, 800);
  }
  /** One-shot tools: after one shape or one eraser stroke, back to the pen in use before. */
  function oneDone(kind: 'shape' | 'eraser') {
    const was = kind === 'eraser' ? toolKind === 'eraser' : (SHAPES as string[]).includes(toolKind);
    if (was && dev.oneShot()[kind]) usePreset(preset());
  }
  const dotBtn = statusDot(), dot = dotBtn.firstElementChild!;
  // "Draw with finger" as a toolbar switch on phones (touch, small screen): with it off a phone can only read
  const phone = navigator.maxTouchPoints > 0 && Math.min(screen.width, screen.height) < 600;
  const fingerBtn = h('button', { class: 'tool finger', title: 'One finger draws; two fingers move the page',
    'aria-label': 'Draw with finger', 'data-testid': 'finger' }, icon('hand'));
  fingerBtn.addEventListener('click', () => setFinger(!fingerDraws()));
  const markFinger = () => fingerBtn.setAttribute('aria-pressed', String(fingerDraws()));
  const eraserBtn = toolBtn('eraser', 'Stroke eraser', icon('eraser')), lassoBtn = toolBtn('lasso', 'Lasso', icon('lasso'));
  const laserBtn = toolBtn('laser', 'Laser pointer', icon('laser'));
  const undoBtn = h('button', { class: 'tool', title: 'Undo (Ctrl+Z)', 'aria-label': 'Undo', onclick: undo }, icon('undo'));
  const redoBtn = h('button', { class: 'tool', title: 'Redo (Ctrl+Shift+Z)', 'aria-label': 'Redo', onclick: redo }, icon('redo'));
  const sep0 = h('span', { class: 'sep' }), sep1 = h('span', { class: 'sep' }), sep2 = h('span', { class: 'sep' });
  // Full screen, next to Back in both bar styles; where the browser has no full screen for a page (for
  // example an iPhone) it is not shown at all.
  const de = document.documentElement as HTMLElement & { webkitRequestFullscreen?: () => void };
  const doc = document as Document & { webkitFullscreenElement?: Element | null; webkitExitFullscreen?: () => void; webkitFullscreenEnabled?: boolean };
  const isFull = () => !!(document.fullscreenElement ?? doc.webkitFullscreenElement);
  const fsBtn = h('button', { class: 'tool fs', 'data-testid': 'fullscreen', onclick: () => {
    if (isFull()) (document.exitFullscreen ? document.exitFullscreen() : doc.webkitExitFullscreen?.())?.catch?.(() => {});
    else (de.requestFullscreen ? de.requestFullscreen() : de.webkitRequestFullscreen?.())?.catch?.(() => {});
  } });
  const markFull = () => {
    const on = isFull(), label = on ? 'Exit full screen' : 'Full screen';
    fsBtn.replaceChildren(icon(on ? 'shrink' : 'expand'));
    fsBtn.setAttribute('aria-label', label); fsBtn.title = label;
  };
  markFull();
  const fsOk = !!(document.fullscreenEnabled || doc.webkitFullscreenEnabled);
  fsBtn.hidden = !fsOk;
  // Hide the tools, in both bar styles: only Back and these two switches stay, as a small panel at the
  // top left, and the page goes up to the top; the tools are on the palette or the side bar. Kept per
  // device (jw-bar-tools).
  const toolsBtn = h('button', { class: 'tool fs', 'data-testid': 'tools-toggle', onclick: () => {
    localStorage.setItem('jw-bar-tools', toolsOn() ? 'off' : 'on'); markTools(); fitBar();
  } });
  const toolsOn = () => localStorage.getItem('jw-bar-tools') !== 'off';
  const markTools = () => {
    const on = toolsOn(), label = on ? 'Hide the tools' : 'Show the tools';
    document.body.classList.toggle('bar-tools-off', !on);
    toolsBtn.replaceChildren(icon(on ? 'tools-hide' : 'tools-show'));
    toolsBtn.setAttribute('aria-label', label); toolsBtn.title = label;
    toolsBtn.setAttribute('aria-pressed', String(!on));
  };
  markTools();
  // two groups: Back on the left, the rest on the right (the Floating bar shapes them as two panels; the
  // full bar lays them out as if they were not there)
  const bar = h('header', { class: 'bar toolbar' },
    h('div', { class: 'bgrp' }, h('button', { class: 'tool', title: 'Notes', 'aria-label': 'Back to notes', onclick: back }, icon('back')), fsBtn, toolsBtn),
    h('span', { class: 'grow' }),
    h('div', { class: 'bgrp tools' }, h('span', { class: 'pens-wrap' }, strip), addBtn, sep0,   // the pens on the right, by the tools
      eraserBtn, lassoBtn, shapeBtn, laserBtn, sep1, undoBtn, redoBtn,
      ...(phone ? [fingerBtn] : []),
      moreBtn, sep2, followBtn, dotBtn));
  bar.style.height = TOOLBAR_H + 'px';
  /** Where the page starts (CSS px from the top): below the bar, including the iPad status bar area; with
   * the tools hidden only the status bar area, so the page goes up to the top and the small Back panel
   * floats over it. Measured here, when it can change (fitBar), so reading it costs nothing. */
  let topY = 0;
  const measureTop = () => {
    topY = toolsOn() ? bar.getBoundingClientRect().bottom : Math.max(0, parseFloat(getComputedStyle(bar).paddingTop) - 10);
  };
  // A narrow screen: the buttons that do not fit are hidden, least needed first, and shown as a
  // row at the top of the More menu. Back, the pens, More and Follow always stay. Full screen and
  // Hide the tools go first, also when the pens would have to scroll for them (iPad portrait). With
  // the tools hidden everything fits, so these two are never folded then.
  const FOLD: HTMLElement[] = [fsBtn, toolsBtn, laserBtn, redoBtn, shapeBtn, lassoBtn, eraserBtn, undoBtn, sep1, addBtn, sep0, sep2];
  let folded: HTMLElement[] = [];
  function fitBar() {
    for (const b of FOLD) b.hidden = b === fsBtn && !fsOk;
    folded = [];
    for (const b of [fsBtn, toolsBtn]) {
      if (strip.scrollWidth <= strip.clientWidth + 1) break;
      if (!b.hidden) { b.hidden = true; folded.push(b); }
    }
    for (const b of FOLD) {
      if (bar.scrollWidth <= bar.clientWidth + 1) break;
      if (b.hidden) continue;
      b.hidden = true; folded.push(b);
    }
    measureTop();
  }
  refit = fitBar;
  const onFull = () => { markFull(); fitBar(); };
  // before the ink's own listeners (createInk below), so it reads the new value
  addEventListener('resize', fitBar);
  addEventListener('jw-look', fitBar);
  document.addEventListener('fullscreenchange', onFull);
  document.addEventListener('webkitfullscreenchange', onFull);
  /** The hidden buttons, for the row at the top of the More menu. */
  function foldedTools() {
    return folded.filter(b => b.tagName === 'BUTTON').map(b => ({
      label: b.getAttribute('aria-label') ?? '', icon: (b.firstElementChild ?? b).cloneNode(true),
      on: b.classList.contains('on'),
      run: b === shapeBtn ? () => shapeMenu(moreBtn) : () => b.click(),
    }));
  }
  const count = h('span', { class: 'count' });
  const quick = h('span', { class: 'quick' });
  const selBtn = (label: string, ic: string, fn: () => void) => h('button', { 'aria-label': label, title: label, onclick: fn }, icon(ic));
  const styleBtn = selBtn('Colour, width and line', 'style', () => editSelection());
  const selbar = h('div', { class: 'bar selbar', 'data-testid': 'selbar' }, count, quick, styleBtn,
    h('span', { class: 'sep' }),
    selBtn('Copy selection', 'copy', copySelection),
    selBtn('Cut selection', 'cut', cut),
    selBtn('Duplicate selection', 'dup', duplicate),
    selBtn('Pin selection', 'pin', pinSelection),
    selBtn('Solve maths', 'math', solveSelection),
    selBtn('Mirror left-right', 'mirrorh', () => ink.mirror('h')),
    selBtn('Mirror upside down', 'mirrorv', () => ink.mirror('v')),
    selBtn('Delete selection', 'trash', deleteSelection),
    selBtn('Deselect', 'close', () => ink.select([])));
  selbar.style.display = 'none';
  /** Colour buttons of the selection bar: recent colours, then the pens' colours. */
  const penColors = () => [...new Set(presets.map(p => p.color))];
  function renderQuick() {
    const cs = [...new Set([...pens.recent(), ...penColors()])].slice(0, 4);
    quick.replaceChildren(...cs.map(c => {
      const b = h('button', { class: 'sw', style: `--c:${shown(c)}`, 'aria-label': 'Recolour ' + pens.colorName(c), title: pens.colorName(c) });
      b.addEventListener('click', () => { recolor(c); });
      return b;
    }));
  }
  async function editSelection(at: Element = styleBtn) {
    const first = ink.selection().map(id => state.get(id)?.stroke).find(st => !!st);
    if (!first) return;
    const ed = await import('./style-editor.ts');
    ed.openEditor(at, {
      title: 'Selection', value: first, quick: penColors(),
      onChange(v, field, final) {
        if (!final) return;
        if (field === 'color') { recolor(v.color); renderQuick(); }
        else if (field === 'w') restyle({ w: Math.round(v.w * 10) / 10 });
        else if (field === 'dash') restyle({ dash: v.dash ?? null });
        else if (field === 'gap') restyle({ gap: v.gap ?? null });
      },
    });
  }
  root.append(bar, selbar, titleEl, h('img', { class: 'logo', alt: '', hidden: true, 'data-testid': 'logo' }));
  showLogo();
  fitBar(); markFinger();
  showTrashed();
  renderPens();
  // Settings > Look: pen buttons, colour buttons and the palette show ink as the page does
  const onLook = () => { renderPens(); renderQuick(); palette?.refresh(); };
  addEventListener('jw-look', onLook);
  requestAnimationFrame(fade);   // after the toolbar is laid out
  setDot(dot, sync.currentStatus);

  // ---------- ink ----------
  // the view is written half a second after it stops moving, and at once when the note closes or the page goes
  let viewNow: SavedView | null = null, viewTimer = 0;
  const flushView = () => { clearTimeout(viewTimer); if (viewNow) { writeView(noteId, viewNow); viewNow = null; } };
  addEventListener('pagehide', flushView);
  const ink: Ink = createInk({
    tool: () => { const p = preset(); return { kind: toolKind, ink: p.tool, color: p.color, w: p.w, ...(p.dash && { dash: p.dash, ...(p.gap !== undefined && { gap: p.gap }) }) }; },
    newId: nextId,
    commit(id: string, stroke: Stroke) {
      const at = state.placeAt(stroke.p[1]);
      const op = itemOp(id, { stroke }, at.off, at.pg);
      ink.apply(state.apply(op));
      did({ kind: 'add', ids: [id] });
      saveOp(op);
    },
    erase(ids: string[]) {
      if (makeOp(id => ({ id, t: 'del', ids }))) did({ kind: 'del', ids }); else ink.unhide(ids);
    },
    move(ids, dx, dy) {
      const want = firstYs(ids);
      for (const [id, y] of want) want.set(id, y + dy);
      if (!makeOp(id => ({ id, t: 'move', ids, dx, dy }))) return false;
      const parts: Action[] = [{ kind: 'move', ids, dx, dy }];
      const map = rehome(ids, want, parts);
      didAll(parts); reselect(ids, map);
      return true;
    },
    xform(ids, m) {
      // the matrix is in display coordinates; each page's items get it in their own coordinates
      const want = new Map<string, number>(), groups = new Map<number, string[]>();
      for (const id of ids) {
        const e = state.get(id); if (!e) continue;
        want.set(id, applyM(m, e.stroke ? e.stroke.p[0] : e.img!.x, firstY(e))[1]);
        const o = state.itemOffset(id) ?? 0, l = groups.get(o);
        if (l) l.push(id); else groups.set(o, [id]);
      }
      const parts: Action[] = [];
      for (const [o, g] of groups) {
        const r4 = (v: number) => Math.round(v * 1e4) / 1e4;
        const mf: Matrix = o ? [m[0], m[1], m[2], m[3], r4(m[4] + m[2] * o), r4(m[5] + (m[3] - 1) * o)] : m;
        if (makeOp(id => ({ id, t: 'xform', ids: g, m: mf }))) parts.push({ kind: 'xform', ids: g, m: mf });
      }
      const map = rehome(ids, want, parts);
      didAll(parts); reselect(ids, map);
    },
    selection(ids) {
      if (ids.length && selbar.style.display === 'none') renderQuick();
      selbar.style.display = ids.length ? '' : 'none';
      count.textContent = ids.length === 1 ? '1 item' : `${ids.length} items`;
    },
    live: (m: LiveMsg) => sync.live(noteId, m),
    look: () => ({ pages: meta?.pages ?? 'a4', bg: meta?.bg ?? 'blank', bgGap: meta?.bgGap, bgW: meta?.bgW, nums: !!meta?.pageNums }),
    locks,
    dim: dev.dimOn,
    smooth: dev.smoothOn,
    laserMs: dev.laserMs,
    // images are fetched once (kept on the device) and decoded; PDF page backgrounds are not loaded yet
    image: asset => assets.fetchAsset(noteId, asset, () => !destroyed).then(row => row ? assets.decode(row) : null),
    pdfPage: () => Promise.resolve(null),
    get topInset() { return topY; },
    ended: () => palette?.strokeEnd(),
    // a finger that draws never makes a double tap; the side button counts as used when it has an action
    gesture: (g, at) => { const a = gestures()[g], ran = runAction(a, actions, at, flash); return g === 'pen2' ? a !== 'none' : ran; },
    openFit: () => dev.viewDefaults().fit,
    openView: () => readViews()[noteId] ?? null,
    keepView: v => { viewNow = v; clearTimeout(viewTimer); viewTimer = window.setTimeout(flushView, 500); },
    oneDone,
    fingerDraws, penSeen: sawPen,
  }, state);
  sync.open(noteId, () => state.have());
  if (hasPins(noteId)) pins();
  // button names on long press; once per device, a small tip that says so
  const press = initPressNames();
  if (palSet.on) applyPalette();
  let tip: HTMLElement | null = null;
  if (!localStorage.getItem('jw-tip-seen')) {
    localStorage.setItem('jw-tip-seen', '1');
    tip = h('div', { class: 'tip floating', role: 'status', 'data-testid': 'tip' },
      'Long-press a button to see its name. Help is in More > Settings.',
      h('button', { 'aria-label': 'Close tip', onclick: () => { tip?.remove(); tip = null; } }, icon('close')));
    document.body.append(tip);
    setTimeout(() => { tip?.remove(); tip = null; }, 15_000);
  }
  console.debug(`note ${noteId}: ${state.visible().length} strokes in ${(performance.now() - t0).toFixed(0)} ms`);

  (window as any).__jw = {
    note: noteId, state, ink: () => ink.debug(),
    visibleIds: () => state.visible().map(e => e.id),
    status: () => sync.currentStatus,
    pins: () => pinsApi?.debug() ?? [],
    remotePins: () => remoteApi?.debug() ?? [],
    palette: () => palette?.debug() ?? null,
    locks,
    tool: () => toolKind,
    topInset: () => topY,
  };

  return {
    ops(note: string, ops: Op[]) { if (note === noteId) ink.apply(state.applyAll(ops)); },
    live(note: string, m: LiveMsg) {
      if (note !== noteId) return;
      if (m.t === 'v' && !follow) return;
      if (m.t === 'n') {   // pins of device m.d; shown while that device's view is the one followed
        if (!Array.isArray(m.pins)) return;
        if (m.pins.length) pinsBy.set(m.d, m.pins); else pinsBy.delete(m.d);
        if (follow && m.d === lead) remotePins(m.pins);
        return;
      }
      ink.receiveLive(m);
      if (m.t === 'v' && m.d !== lead) { lead = m.d; remotePins(pinsBy.get(lead) ?? []); }
    },
    status(s: string) { setDot(dot, s); },
    /** Follow on, and the latest view of the other screens in this note at once. */
    follow() { setFollow(true); sync.reopen(); },
    meta(m: NoteMeta) {
      if (m.id !== noteId) return;
      title = m.title; showTitle();
      const old = meta; meta = m;
      showTrashed();
      if (old?.pages !== m.pages || old?.bg !== m.bg || old?.bgGap !== m.bgGap || old?.bgW !== m.bgW || !!old?.pageNums !== !!m.pageNums) ink.setLook();
    },
    gone(ids: string[]) { if (ids.includes(noteId)) back(); },
    destroy() { destroyed = true; flushView(); removeEventListener('pagehide', flushView); press.destroy(); tip?.remove(); flashEl?.remove(); clearTimeout(flashTimer); palette?.destroy(); document.removeEventListener('paste', onPaste); document.removeEventListener('keydown', onKey); pinsApi?.destroy(); remoteApi?.destroy(); pickHint?.remove(); document.body.classList.remove('note-trashed'); document.body.classList.remove('bar-tools-off'); sync.close(); ink.destroy(); removeEventListener('resize', fade); removeEventListener('resize', fitBar); removeEventListener('jw-look', fitBar); removeEventListener('jw-look', onLook); document.removeEventListener('fullscreenchange', onFull); document.removeEventListener('webkitfullscreenchange', onFull); document.querySelector('.menu')?.remove(); delete (window as any).__jw; },
  };
}


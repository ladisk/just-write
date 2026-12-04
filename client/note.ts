// Note view: toolbar plus the ink view, wired to the note state, the local store and sync.

import { BG_KINDS, invM, round2, type BgKind, type Dash, type PageKind, type LiveMsg, type Matrix, type NoteMeta, type Op, type Stroke } from '../shared/ops.ts';
import { NoteState } from '../shared/state.ts';
import * as clip from './clipboard.ts';
import * as db from './db.ts';
import { createInk, SHAPES, type Ink, type ShapeKind, type ToolKind } from './ink.ts';
import * as pens from './pens.ts';
import { nextId, raiseCounter, type Sync } from './sync.ts';
import { actionBox, alertBox, ask, h, icon, menuClosedBy, optionBox, popMenu, setDot, statusDot } from './ui.ts';

const TOOLBAR_H = 56;

/** One entry per local action; undo and redo make new ops, so they sync. */
type Action =
  | { kind: 'add' | 'del'; ids: string[] }
  | { kind: 'move'; ids: string[]; dx: number; dy: number }
  | { kind: 'recolor'; ids: string[]; from: Record<string, string>; to: string }
  | { kind: 'xform'; ids: string[]; m: Matrix }
  | { kind: 'style'; ids: string[]; from: Record<string, StyleVal>; to: StyleVal };
type StyleVal = { w?: number; dash?: Dash | null; gap?: number | null };

let toolKind: ToolKind = 'pen';
let shapeKind: ShapeKind = 'line';
const BG_NAMES: Record<BgKind, string> = { blank: 'Blank', lined: 'Lined', grid: 'Grid', dots: 'Dots' };
const SHAPE_NAMES: Record<ShapeKind, string> = { line: 'Line', arrow: 'Arrow', rect: 'Rectangle', ellipse: 'Circle or ellipse' };

export async function renderNote(root: HTMLElement, sync: Sync, noteId: string, back: () => void) {
  const state = new NoteState();
  const t0 = performance.now();
  state.applyAll(await db.loadOps(noteId));
  raiseCounter(Math.max(0, ...Object.values(state.have())));
  let meta: NoteMeta | undefined = await db.getNote(noteId);
  let follow = localStorage.getItem('jw-follow') !== 'off';
  const undoStack: Action[] = [], redoStack: Action[] = [];

  function makeOp(build: (id: string) => Op): boolean {
    const id = nextId();
    if (!id) return false;
    const op = build(id);
    ink.apply(state.apply(op));
    sync.saveOp(noteId, op);
    return true;
  }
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
      }
    }
  }
  function did(a: Action) { undoStack.push(a); redoStack.length = 0; }
  function undo() { const a = undoStack.pop(); if (!a) return; redoStack.push(a); run(a, false); }
  function redo() { const a = redoStack.pop(); if (!a) return; undoStack.push(a); run(a, true); }

  // ---------- selection actions ----------
  function recolor(color: string) {
    const ids = ink.selection().filter(id => state.get(id)?.stroke);
    if (!ids.length) return;
    const from: Record<string, string> = {};
    for (const id of ids) from[id] = state.get(id)!.stroke!.color;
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
    const ids: string[] = [], d = 16;
    for (const it of ink.selection().map(id => state.get(id)).filter(e => !!e)) {
      const id = nextId();
      if (!id) break;
      const op: Op = it.stroke
        ? { id, t: 'add', stroke: { ...it.stroke, p: it.stroke.p.map(v => round2(v + d)) } }
        : { id, t: 'img', img: { ...it.img!, x: round2(it.img!.x + d), y: round2(it.img!.y + d) } };
      ink.apply(state.apply(op));
      sync.saveOp(noteId, op);
      ids.push(id);
    }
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
    markPaste();
  }
  function paste() {
    const c = clip.get();
    if (!c) return;
    const [cx, cy] = ink.center(), ids: string[] = [];
    for (const it of c.items) {
      const id = nextId();
      if (!id) break;
      let op: Op;
      if (it.stroke) op = { id, t: 'add', stroke: { ...it.stroke, p: it.stroke.p.map((v, i) => round2(v + (i & 1 ? cy : cx))) } };
      else {
        const g = it.img!;
        op = { id, t: 'img', img: { ...g, x: round2(g.x + cx), y: round2(g.y + cy) } };
      }
      ink.apply(state.apply(op));
      sync.saveOp(noteId, op);
      ids.push(id);
    }
    if (!ids.length) return;
    did({ kind: 'add', ids });
    toolKind = 'lasso'; markTool();
    ink.select(ids);
  }

  // ---------- toolbar ----------
  const title = h('button', { class: 'title', 'data-testid': 'title' }, meta?.title ?? 'Untitled');
  title.addEventListener('click', async () => {
    const t = await ask('Rename note', title.textContent ?? '');
    if (!t) return;
    title.textContent = t;
    const m = await db.getNote(noteId);
    if (m) await db.putNotes([{ ...m, title: t }]);
    await sync.saveMeta({ note: noteId, title: t });
  });
  // ---------- pens ----------
  let presets = pens.load();
  let activeId = pens.loadActive() ?? '';
  if (!presets.some(p => p.id === activeId)) activeId = presets[0].id;
  const preset = () => presets.find(p => p.id === activeId) ?? presets[0];
  if (toolKind === 'pen' || toolKind === 'hl') toolKind = preset().tool;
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
    b.title = `${name}, ${p.w} pt (tap again to edit)`;
    b.dataset.tool = p.tool;
    b.replaceChildren(pens.sample(p));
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
  function renderPens() {
    strip.replaceChildren(...presets.map(penBtn)); markTool();
    strip.querySelector('.on')?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }
  function usePreset(p: pens.Preset) {
    ink?.select([]);   // tapping a pen while something is selected switches pen
    activeId = p.id; pens.saveActive(p.id);
    toolKind = p.tool; markTool();
  }
  async function editPen(b: HTMLElement, p: pens.Preset) {
    const ed = await import('./style-editor.ts');
    ed.openEditor(b, {
      title: 'Pen', value: p, kind: true,
      onChange(v) {
        const i = presets.findIndex(x => x.id === p.id);
        if (i < 0) return;
        const next: pens.Preset = { id: p.id, tool: v.tool, color: v.color, w: Math.round(v.w * 10) / 10, ...(v.dash && { dash: v.dash, ...(v.gap !== undefined && { gap: v.gap }) }) };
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
    const b = h('button', { class: 'tool', title: label, 'aria-label': label, 'data-tool': kind }, content);
    b.addEventListener('click', () => { if (onTap) onTap(b); else setTool(kind as ToolKind); });
    toolButtons.push([b, kind]);
    return b;
  };
  function setTool(kind: ToolKind) {
    if (kind !== 'lasso') ink?.select([]);
    toolKind = kind; markTool();
  }
  const markTool = () => {
    const isShape = (SHAPES as string[]).includes(toolKind);
    for (const [b, kind] of toolButtons) b.classList.toggle('on', kind === 'shape' ? isShape : kind === toolKind);
    for (const b of strip.querySelectorAll<HTMLElement>('.pen'))
      b.classList.toggle('on', b.dataset.preset === activeId && b.dataset.tool === toolKind);
    shapeBtn.replaceChildren(icon(shapeKind));
  };
  const shapeBtn = toolBtn('shape', 'Shapes', icon(shapeKind), b => {
    popMenu(b, SHAPES.map(k => {
      const it = h('button', { 'aria-label': SHAPE_NAMES[k], class: k === shapeKind ? 'on' : '' }, icon(k), SHAPE_NAMES[k]);
      it.addEventListener('click', () => { shapeKind = k; setTool(k); });
      return it;
    }));
  });
  const pasteBtn = h('button', { class: 'tool', title: 'Paste', 'aria-label': 'Paste', onclick: paste }, icon('paste')) as HTMLButtonElement;
  const markPaste = () => { pasteBtn.disabled = !clip.get(); };
  const moreBtn = h('button', { class: 'tool', title: 'Page and export', 'aria-label': 'More' }, icon('more'));
  moreBtn.addEventListener('click', () => popMenu(moreBtn, moreItems()));
  async function setLook(change: { pages?: PageKind; bg?: BgKind }) {
    const m = await db.getNote(noteId);
    const next: NoteMeta = { ...(m ?? meta ?? { id: noteId, title: 'Untitled', created: Date.now(), changed: Date.now() }), ...change };
    await db.putNotes([next]);
    meta = next; ink.setLook();
    await sync.saveMeta({ note: noteId, ...change });
  }
  function moreItems(): HTMLElement[] {
    const pages = meta?.pages ?? 'a4', bg = meta?.bg ?? 'blank';
    const item = (label: string, on: boolean, fn: () => void) => {
      const b = h('button', { class: on ? 'on' : '', 'aria-pressed': String(on) }, label);
      b.addEventListener('click', fn);
      return b;
    };
    return [
      item('A4 pages', pages === 'a4', () => setLook({ pages: 'a4' })),
      item('Infinite canvas', pages === 'infinite', () => setLook({ pages: 'infinite' })),
      h('hr'),
      ...BG_KINDS.map(k => item(BG_NAMES[k], bg === k, () => setLook({ bg: k }))),
      h('hr'),
      h('button', { 'aria-label': 'Export PDF', onclick: exportPdf }, icon('pdf'), 'Export PDF'),
    ];
  }
  let exporting = false;
  async function exportPdf() {
    if (exporting) return;
    const background = (meta?.bg ?? 'blank') === 'blank' ? true : await optionBox('Export PDF', 'With background', true, 'Export');
    if (background === null) return;
    exporting = true;
    try {
      const pdf = await import('./pdf.ts');   // pdf-lib only when needed
      const bytes = await pdf.buildPdf(state, meta, { background });
      await pdf.deliverPdf(bytes, pdf.pdfName(title.textContent ?? meta?.title),
        share => actionBox('The PDF is ready.', 'Share', () => { share(); }));
    } catch (e) {
      console.warn('PDF export:', e);
      alertBox('The PDF could not be made.');
    } finally { exporting = false; }
  }
  const followBtn = h('button', { class: 'tool follow', title: 'Follow the screen that moved last', 'aria-pressed': String(follow) },
    icon('follow'), h('span', { class: 'label' }, 'Follow'));
  followBtn.addEventListener('click', () => {
    follow = !follow;
    localStorage.setItem('jw-follow', follow ? 'on' : 'off');
    followBtn.setAttribute('aria-pressed', String(follow));
    if (!follow) ink.stopFollowing();
  });
  const dot = statusDot();
  const bar = h('header', { class: 'bar toolbar' },
    h('button', { class: 'tool', title: 'Notes', 'aria-label': 'Back to notes', onclick: back }, icon('back')),
    title, h('span', { class: 'grow' }),
    strip, addBtn,
    toolBtn('eraser', 'Stroke eraser', icon('eraser')),
    toolBtn('lasso', 'Lasso', icon('lasso')),
    shapeBtn,
    toolBtn('laser', 'Laser pointer', icon('laser')),
    h('span', { class: 'sep' }),
    h('button', { class: 'tool', title: 'Undo', 'aria-label': 'Undo', onclick: undo }, icon('undo')),
    h('button', { class: 'tool', title: 'Redo', 'aria-label': 'Redo', onclick: redo }, icon('redo')),
    pasteBtn, moreBtn,
    h('span', { class: 'sep' }),
    followBtn, dot);
  bar.style.height = TOOLBAR_H + 'px';
  const count = h('span', { class: 'count' });
  const quick = h('span', { class: 'quick' });
  const selBtn = (label: string, ic: string, fn: () => void) => h('button', { 'aria-label': label, title: label, onclick: fn }, icon(ic));
  const styleBtn = selBtn('Colour, width and line', 'style', () => editSelection());
  const selbar = h('div', { class: 'bar selbar', 'data-testid': 'selbar' }, count, quick, styleBtn,
    h('span', { class: 'sep' }),
    selBtn('Copy selection', 'copy', copySelection),
    selBtn('Cut selection', 'cut', cut),
    selBtn('Duplicate selection', 'dup', duplicate),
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
      const b = h('button', { class: 'sw', style: `--c:${c}`, 'aria-label': 'Recolour ' + pens.colorName(c), title: pens.colorName(c) });
      b.addEventListener('click', () => { recolor(c); });
      return b;
    }));
  }
  async function editSelection() {
    const first = ink.selection().map(id => state.get(id)?.stroke).find(st => !!st);
    if (!first) return;
    const ed = await import('./style-editor.ts');
    ed.openEditor(styleBtn, {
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
  root.append(bar, selbar);
  renderPens(); markPaste();
  setDot(dot, sync.currentStatus);

  // ---------- ink ----------
  const ink: Ink = createInk({
    tool: () => { const p = preset(); return { kind: toolKind, ink: p.tool, color: p.color, w: p.w, ...(p.dash && { dash: p.dash, ...(p.gap !== undefined && { gap: p.gap }) }) }; },
    newId: nextId,
    commit(id: string, stroke: Stroke) {
      const op: Op = { id, t: 'add', stroke };
      ink.apply(state.apply(op));
      did({ kind: 'add', ids: [id] });
      sync.saveOp(noteId, op);
    },
    erase(ids: string[]) {
      if (makeOp(id => ({ id, t: 'del', ids }))) did({ kind: 'del', ids }); else ink.unhide(ids);
    },
    move(ids, dx, dy) {
      if (!makeOp(id => ({ id, t: 'move', ids, dx, dy }))) return false;
      did({ kind: 'move', ids, dx, dy });
      return true;
    },
    xform(ids, m) { if (makeOp(id => ({ id, t: 'xform', ids, m }))) did({ kind: 'xform', ids, m }); },
    selection(ids) {
      if (ids.length && selbar.style.display === 'none') renderQuick();
      selbar.style.display = ids.length ? '' : 'none';
      count.textContent = ids.length === 1 ? '1 item' : `${ids.length} items`;
    },
    live: (m: LiveMsg) => sync.live(noteId, m),
    undo, redo,
    look: () => ({ pages: meta?.pages ?? 'a4', bg: meta?.bg ?? 'blank' }),
    // images and PDF page backgrounds are not loaded yet (no asset store); they show as blank areas
    image: () => Promise.resolve(null),
    pdfPage: () => Promise.resolve(null),
    topInset: bar.getBoundingClientRect().bottom,   // includes the iPad status bar area
  }, state);
  sync.open(noteId, () => state.have());
  console.debug(`note ${noteId}: ${state.visible().length} strokes in ${(performance.now() - t0).toFixed(0)} ms`);
  const onStorage = (e: StorageEvent) => { if (e.key === clip.KEY) markPaste(); };
  addEventListener('storage', onStorage);

  (window as any).__jw = {
    note: noteId, state, ink: () => ink.debug(),
    visibleIds: () => state.visible().map(e => e.id),
    status: () => sync.currentStatus,
  };

  return {
    ops(note: string, ops: Op[]) { if (note === noteId) ink.apply(state.applyAll(ops)); },
    live(note: string, m: LiveMsg) {
      if (note !== noteId) return;
      if (m.t === 'v' && !follow) return;
      ink.receiveLive(m);
    },
    status(s: string) { setDot(dot, s); },
    meta(m: NoteMeta) {
      if (m.id !== noteId) return;
      title.textContent = m.title;
      const old = meta; meta = m;
      if (old?.pages !== m.pages || old?.bg !== m.bg) ink.setLook();
    },
    destroy() { sync.close(); ink.destroy(); removeEventListener('storage', onStorage); document.querySelector('.menu')?.remove(); delete (window as any).__jw; },
  };
}


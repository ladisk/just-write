// Note view: toolbar plus the ink view, wired to the note state, the local store and sync.

import { BG_KINDS, HL_COLOR, PEN_COLORS, round2, type BgKind, type PageKind, type LiveMsg, type NoteMeta, type Op, type Stroke } from '../shared/ops.ts';
import { NoteState } from '../shared/state.ts';
import * as clip from './clipboard.ts';
import * as db from './db.ts';
import { createInk, SHAPES, type Ink, type ShapeKind, type ToolKind } from './ink.ts';
import { nextId, raiseCounter, type Sync } from './sync.ts';
import { actionBox, alertBox, ask, h, icon, optionBox, popMenu, setDot, statusDot } from './ui.ts';

const TOOLBAR_H = 56;

/** One entry per local action; undo and redo make new ops, so they sync. */
type Action =
  | { kind: 'add' | 'del'; ids: string[] }
  | { kind: 'move'; ids: string[]; dx: number; dy: number }
  | { kind: 'recolor'; ids: string[]; from: Record<string, string>; to: string };

let tool: { kind: ToolKind; color: string } = { kind: 'pen', color: PEN_COLORS[0] };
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
    tool = { kind: 'lasso', color: tool.color }; markTool();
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
  const toolButtons: [HTMLElement, ToolKind | 'shape', string][] = [];
  const toolBtn = (kind: ToolKind | 'shape', color: string, label: string, content: Node, onTap?: (b: HTMLElement) => void) => {
    const b = h('button', { class: 'tool', title: label, 'aria-label': label, 'data-tool': kind, 'data-color': color }, content);
    b.addEventListener('click', () => {
      // with a lasso selection, a colour recolours it
      if (kind === 'pen' && tool.kind === 'lasso' && ink.selection().length) { recolor(color); return; }
      if (onTap) { onTap(b); return; }
      setTool(kind as ToolKind, color || tool.color);
    });
    toolButtons.push([b, kind, color]);
    return b;
  };
  function setTool(kind: ToolKind, color: string) {
    if (kind !== 'lasso') ink?.select([]);
    tool = { kind, color }; markTool();
  }
  const markTool = () => {
    const isShape = (SHAPES as string[]).includes(tool.kind);
    for (const [b, kind, color] of toolButtons)
      b.classList.toggle('on', kind === 'shape' ? isShape : kind === tool.kind && (kind !== 'pen' || color === tool.color));
    shapeBtn.replaceChildren(icon(shapeKind));
  };
  const shapeBtn = toolBtn('shape', '', 'Shapes', icon(shapeKind), b => {
    popMenu(b, SHAPES.map(k => {
      const it = h('button', { 'aria-label': SHAPE_NAMES[k], class: k === shapeKind ? 'on' : '' }, icon(k), SHAPE_NAMES[k]);
      it.addEventListener('click', () => { shapeKind = k; setTool(k, penColor()); });
      return it;
    }));
  });
  const penColor = () => PEN_COLORS.includes(tool.color) ? tool.color : PEN_COLORS[0];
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
    ...PEN_COLORS.map((c, i) => toolBtn('pen', c, ['Black', 'Blue', 'Red', 'Green'][i] + ' pen', h('span', { class: 'swatch', style: `background:${c}` }))),
    toolBtn('hl', HL_COLOR, 'Highlighter', icon('hl')),
    toolBtn('eraser', '', 'Stroke eraser', icon('eraser')),
    toolBtn('lasso', '', 'Lasso', icon('lasso')),
    shapeBtn,
    toolBtn('laser', '', 'Laser pointer', icon('laser')),
    h('span', { class: 'sep' }),
    h('button', { class: 'tool', title: 'Undo', 'aria-label': 'Undo', onclick: undo }, icon('undo')),
    h('button', { class: 'tool', title: 'Redo', 'aria-label': 'Redo', onclick: redo }, icon('redo')),
    pasteBtn, moreBtn,
    h('span', { class: 'sep' }),
    followBtn, dot);
  bar.style.height = TOOLBAR_H + 'px';
  const count = h('span', { class: 'count' });
  const selbar = h('div', { class: 'bar selbar', 'data-testid': 'selbar' }, count,
    h('button', { 'aria-label': 'Copy selection', onclick: copySelection }, icon('copy'), 'Copy'),
    h('button', { 'aria-label': 'Delete selection', onclick: deleteSelection }, icon('trash'), 'Delete'),
    h('button', { 'aria-label': 'Deselect', onclick: () => ink.select([]) }, icon('close')));
  selbar.style.display = 'none';
  root.append(bar, selbar);
  markTool(); markPaste();
  setDot(dot, sync.currentStatus);

  // ---------- ink ----------
  const ink: Ink = createInk({
    tool: () => tool,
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
    selection(ids) {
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


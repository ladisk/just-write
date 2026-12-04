// Note view: toolbar plus the ink view, wired to the note state, the local store and sync.

import { HL_COLOR, PEN_COLORS, type LiveMsg, type Op, type Stroke } from '../shared/ops.ts';
import { NoteState } from '../shared/state.ts';
import * as db from './db.ts';
import { createInk, type Ink, type ToolKind } from './ink.ts';
import { nextId, type Sync } from './sync.ts';
import { ask, h, icon, setDot, statusDot } from './ui.ts';

const TOOLBAR_H = 56;

/** One entry per local action; undo and redo make new ops, so they sync. */
type Action = { kind: 'add' | 'del'; ids: string[] };

let tool: { kind: ToolKind; color: string } = { kind: 'pen', color: PEN_COLORS[0] };

export async function renderNote(root: HTMLElement, sync: Sync, noteId: string, back: () => void) {
  const state = new NoteState();
  const t0 = performance.now();
  state.applyAll(await db.loadOps(noteId));
  const meta = await db.getNote(noteId);
  let follow = localStorage.getItem('jw-follow') !== 'off';
  const undoStack: Action[] = [], redoStack: Action[] = [];

  async function makeOp(build: (id: string) => Op): Promise<boolean> {
    const id = nextId();
    if (!id) return false;
    const op = build(id);
    ink.apply(state.apply(op));
    await sync.saveOp(noteId, op);
    return true;
  }
  function undo() {
    const a = undoStack.pop(); if (!a) return;
    redoStack.push(a);
    makeOp(id => a.kind === 'add' ? { id, t: 'del', ids: a.ids } : { id, t: 'undel', ids: a.ids });
  }
  function redo() {
    const a = redoStack.pop(); if (!a) return;
    undoStack.push(a);
    makeOp(id => a.kind === 'add' ? { id, t: 'undel', ids: a.ids } : { id, t: 'del', ids: a.ids });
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
  const toolButtons: [HTMLElement, ToolKind, string][] = [];
  const toolBtn = (kind: ToolKind, color: string, label: string, content: Node) => {
    const b = h('button', { class: 'tool', title: label, 'aria-label': label, 'data-tool': kind, 'data-color': color }, content);
    b.addEventListener('click', () => { tool = { kind, color }; markTool(); });
    toolButtons.push([b, kind, color]);
    return b;
  };
  const markTool = () => {
    for (const [b, kind, color] of toolButtons) b.classList.toggle('on', kind === tool.kind && (kind !== 'pen' || color === tool.color));
  };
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
    h('span', { class: 'sep' }),
    h('button', { class: 'tool', title: 'Undo', 'aria-label': 'Undo', onclick: undo }, icon('undo')),
    h('button', { class: 'tool', title: 'Redo', 'aria-label': 'Redo', onclick: redo }, icon('redo')),
    h('span', { class: 'sep' }),
    followBtn, dot);
  bar.style.height = TOOLBAR_H + 'px';
  root.append(bar);
  markTool();
  setDot(dot, sync.currentStatus);

  // ---------- ink ----------
  const ink: Ink = createInk({
    tool: () => tool,
    newId: nextId,
    commit(id: string, stroke: Stroke) {
      const op: Op = { id, t: 'add', stroke };
      ink.apply(state.apply(op));
      undoStack.push({ kind: 'add', ids: [id] }); redoStack.length = 0;
      sync.saveOp(noteId, op);
    },
    erase(ids: string[]) {
      makeOp(id => ({ id, t: 'del', ids })).then(ok => {
        if (ok) { undoStack.push({ kind: 'del', ids }); redoStack.length = 0; } else ink.unhide(ids);
      });
    },
    live: (m: LiveMsg) => sync.live(noteId, m),
    undo, redo,
    topInset: bar.getBoundingClientRect().bottom,   // includes the iPad status bar area
  }, state);
  sync.open(noteId, () => state.have());
  console.debug(`note ${noteId}: ${state.visible().length} strokes in ${(performance.now() - t0).toFixed(0)} ms`);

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
    meta(id: string, t: string) { if (id === noteId) title.textContent = t; },
    destroy() { sync.close(); ink.destroy(); delete (window as any).__jw; },
  };
}

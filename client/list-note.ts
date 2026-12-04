// The "Note actions" menu of a row in the notes list: rename, move, delete, page kind,
// background and PDF export. Changes go through the same meta messages as in the note itself
// (note-meta.ts), so other devices see them live. Loaded on first tap on a ⋯ button.

import { NoteState } from '../shared/state.ts';
import type { NoteMeta, PageKind } from '../shared/ops.ts';
import * as db from './db.ts';
import { bgMenu, btn, type LookCtx } from './menus.ts';
import { saveLook, saveTitle } from './note-meta.ts';
import { deleteNote, moveNote, type ListCtx } from './list-more.ts';
import { ask, h, popMenu } from './ui.ts';

/** A short line at the bottom of the screen that goes away by itself. */
function toast(text: string) {
  const t = h('div', { class: 'tip floating', role: 'status', 'data-testid': 'toast' }, text);
  document.body.append(t);
  setTimeout(() => t.remove(), 5000);
}

/** The state of a note for the export: the ops on this device, plus what the server has that this device lacks. */
async function latestState(c: ListCtx, id: string) {
  const load = async () => { const st = new NoteState(); st.applyAll(await db.loadOps(id)); return st; };
  const st = await load();
  if (!c.sync.connected) toast('Offline: exporting what this device has.');
  else if (await c.sync.pull(id, st.have())) return load();
  else toast('The server did not answer: exporting what this device has.');
  return st;
}

export function noteMenu(anchor: Element, c: ListCtx, n: NoteMeta, folders: string[]) {
  let cur = n;
  const look: LookCtx = { meta: () => cur, setLook: async change => { cur = await saveLook(c.sync, n.id, change, cur); } };
  const kind = (label: string, pages: PageKind) => {
    const on = (cur.pages ?? 'a4') === pages;
    return h('button', { class: on ? 'on' : '', 'aria-pressed': String(on), onclick: () => { look.setLook({ pages }); } }, label);
  };
  popMenu(anchor, [
    h('div', { class: 'menu-head nt' }, n.title),
    btn('Rename', async () => {
      const t = await ask('Rename note', n.title);
      if (!t || t === n.title) return;
      await saveTitle(c.sync, n.id, t);
      c.draw();
    }, {}, 'pencil'),
    btn('Move to folder', () => { moveNote(c, cur, folders); }, {}, 'move'),
    btn('Delete', () => { deleteNote(c, cur); }, {}, 'trash'),
    h('hr'),
    kind('A4 pages', 'a4'),
    kind('Infinite canvas', 'infinite'),
    btn('Background…', () => bgMenu(anchor, look), {}, 'lined'),
    h('hr'),
    btn('Export PDF', async () => {
      (await import('./pdf-export.ts')).exportNote({ id: n.id, title: cur.title, meta: cur, state: () => latestState(c, n.id) });
    }, { 'data-testid': 'export-pdf' }, 'pdf'),
  ]);
}

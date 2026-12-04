// The rarely used parts of the notes list, loaded on first use so they are not in the startup
// bundle: the trash view, select mode (move or delete several notes), the sort menu, and the
// dialogs that move or delete notes and rename, move or delete folders.

import { DAY_MS, TRASH_DAYS, type NoteMeta } from '../shared/ops.ts';
import * as db from './db.ts';
import type { Sync } from './sync.ts';
import { alertBox, ask, choose, confirmBox, h, icon, popMenu } from './ui.ts';
import { allFolders, fmt, getSort, nameOf, parentOf, inFolder, showFolder, SORTS } from './list.ts';

export interface ListCtx {
  sync: Sync;
  draw(): void;
  openNote(id: string): void;
}

const needsServer = () => alertBox('This can be done only while connected.');

// ---------- notes ----------

async function trashNotes(c: ListCtx, notes: NoteMeta[]) {
  const now = Date.now();
  await db.putNotes(notes.map(n => ({ ...n, deleted: now })));
  for (const n of notes) await c.sync.saveMeta({ note: n.id, deleted: true, at: now });
}
async function moveNotes(c: ListCtx, notes: NoteMeta[], to: string) {
  const moving = notes.filter(n => (n.folder ?? '') !== to);
  await db.putNotes(moving.map(n => ({ ...n, folder: to })));
  for (const n of moving) await c.sync.saveMeta({ note: n.id, folder: to });
}
async function pickFolder(title: string, folders: string[]) {
  const to = await choose(title, [{ label: 'All notes (top level)', value: '/' },
    ...folders.map(f => ({ label: f.split('/').join(' / '), value: f }))]);
  return to === null ? null : to === '/' ? '' : to;
}

export async function moveNote(c: ListCtx, n: NoteMeta, folders: string[]) {
  const to = await pickFolder(`Move "${n.title}" to`, folders);
  if (to === null || to === (n.folder ?? '')) return;
  await moveNotes(c, [n], to);
  c.draw();
}
export async function deleteNote(c: ListCtx, n: NoteMeta) {
  if (!(await confirmBox(`Move "${n.title}" to the trash?`, 'Delete'))) return;
  await trashNotes(c, [n]);
  c.draw();
}

// ---------- folders ----------

export async function renameFolder(c: ListCtx, f: string, folders: string[]) {
  const t = (await ask('Rename folder', nameOf(f)))?.replace(/\//g, '-');
  if (!t || t === nameOf(f)) return;
  const to = parentOf(f) ? parentOf(f) + '/' + t : t;
  if (folders.includes(to)) return alertBox(`There is a folder "${t}" there already.`);
  if (!(await c.sync.folderOp('rename', f, to))) return needsServer();
  c.draw();
}
export async function moveFolder(c: ListCtx, f: string, folders: string[]) {
  const targets = folders.filter(x => !inFolder(x, f) && x !== parentOf(f));
  const dest = await choose(`Move folder "${nameOf(f)}" to`, [
    ...(parentOf(f) ? [{ label: 'All notes (top level)', value: '/' }] : []),
    ...targets.map(x => ({ label: x.split('/').join(' / '), value: x }))]);
  if (dest === null) return;
  const to = dest === '/' ? nameOf(f) : dest + '/' + nameOf(f);
  if (folders.includes(to)) return alertBox(`There is a folder "${nameOf(f)}" there already.`);
  if (!(await c.sync.folderOp('rename', f, to))) return needsServer();
  c.draw();
}
/** `n`: the number of notes in the folder and its subfolders. */
export async function deleteFolder(c: ListCtx, f: string, n: number, folders: string[]) {
  if (!n && !folders.some(x => x.startsWith(f + '/'))) {
    if (!(await confirmBox(`Delete folder "${nameOf(f)}"?`, 'Delete'))) return;
    if (!(await c.sync.folderOp('del', f))) return needsServer();
  } else {
    const what = n === 1 ? '1 note' : `${n} notes`;
    if (!(await confirmBox(`Delete folder "${nameOf(f)}" with its ${what}? The notes go to the trash.`, 'Delete'))) return;
    if (!(await c.sync.folderOp('del', f, undefined, true))) return needsServer();
  }
  c.draw();
}

// ---------- sort ----------

export function sortMenu(anchor: Element, c: ListCtx) {
  const cur = getSort();
  popMenu(anchor, SORTS.map(s => h('button', { class: s.key === cur ? 'on' : '', 'aria-pressed': String(s.key === cur),
    onclick: () => { localStorage.setItem('jw-sort', s.key); c.draw(); } }, s.label)));
}

// ---------- trash ----------

const deletedAt = (n: NoteMeta) => typeof n.deleted === 'number' ? n.deleted : 0;

/** The rows of the trash view, after its heading. */
export function trashRows(c: ListCtx, every: NoteMeta[]): HTMLElement[] {
  const rows: HTMLElement[] = [];
  const trash = every.filter(n => n.deleted).sort((a, b) => deletedAt(b) - deletedAt(a));
  if (trash.length) rows.push(h('li', { class: 'hint' }, `Notes in the trash are removed for good ${TRASH_DAYS} days after they were deleted.`));
  for (const n of trash) rows.push(trashRow(c, n));
  if (!trash.length) rows.push(h('li', { class: 'empty' }, 'The trash is empty.'));
  return rows;
}
function trashRow(c: ListCtx, n: NoteMeta) {
  const at = deletedAt(n);
  const left = at ? Math.max(0, Math.ceil((at + TRASH_DAYS * DAY_MS - Date.now()) / DAY_MS)) : TRASH_DAYS;
  const restore = async () => {
    // its folder comes back with it: the folder list includes the folders of notes
    await db.putNotes([{ ...n, deleted: undefined }]);
    await c.sync.saveMeta({ note: n.id, deleted: false });
    c.draw();
  };
  const forever = async () => {
    if (!(await confirmBox(`Delete "${n.title}" forever? This cannot be undone.`, 'Delete forever'))) return;
    if (!c.sync.purge(n.id)) return needsServer();
  };
  return h('li', { class: 'trashed' },
    h('button', { class: 'open', onclick: () => c.openNote(n.id) },
      h('span', { class: 'title' }, n.title),
      h('span', { class: 'date' }, `${showFolder(n.folder)} · deleted ${at ? fmt.format(at) : ''} · ${left === 1 ? '1 day' : left + ' days'} left`)),
    h('button', { class: 'secondary', onclick: restore }, 'Restore'),
    h('button', { class: 'secondary danger-text', onclick: forever }, 'Delete forever'));
}

// ---------- select mode ----------

/** The select bar at the bottom and the rows of select mode; `done` leaves select mode. */
export function selectMode(c: ListCtx, picked: Set<string>, done: () => void) {
  const count = h('span', { class: 'sel-count', 'data-testid': 'sel-count' });
  const pickedNotes = async () => (await db.getNotes()).filter(n => picked.has(n.id) && !n.deleted);
  const move = h('button', { class: 'secondary', onclick: async () => {
    const notes = await pickedNotes();
    if (!notes.length) return;
    const to = await pickFolder(notes.length === 1 ? `Move "${notes[0].title}" to` : `Move ${notes.length} notes to`,
      allFolders((await db.getNotes()).filter(n => !n.deleted)));
    if (to === null) return;
    await moveNotes(c, notes, to);
    done();
  } }, 'Move to…');
  const del = h('button', { class: 'secondary danger-text', onclick: async () => {
    const notes = await pickedNotes();
    if (!notes.length) return;
    const what = notes.length === 1 ? `"${notes[0].title}"` : `${notes.length} notes`;
    if (!(await confirmBox(`Move ${what} to the trash?`, 'Delete'))) return;
    await trashNotes(c, notes);
    done();
  } }, 'Delete');
  const bar = h('div', { class: 'bar listsel', hidden: true },
    count, h('span', { class: 'grow' }), move, del,
    h('button', { class: 'primary', onclick: done }, 'Done'));
  const update = () => {
    count.textContent = picked.size === 1 ? '1 selected' : `${picked.size} selected`;
    for (const b of [move, del]) (b as HTMLButtonElement).disabled = !picked.size;
  };
  /** A row in select mode: the whole row is one button, so a Pencil tap anywhere on it works. */
  const row = (n: NoteMeta, title: HTMLElement, info: HTMLElement) => {
    const on = () => picked.has(n.id);
    const b = h('button', { class: 'open', role: 'checkbox', 'aria-checked': String(on()), 'aria-label': 'Select ' + n.title, onclick: () => {
      if (on()) picked.delete(n.id); else picked.add(n.id);
      b.setAttribute('aria-checked', String(on())); li.classList.toggle('picked', on()); update();
    } }, h('span', { class: 'pick-row' }, h('span', { class: 'box' }, icon('check')), h('span', { class: 'pick-text' }, title, info)));
    const li = h('li', { class: 'pick' + (on() ? ' picked' : '') }, b);
    return li;
  };
  return { bar, update, row };
}

// Notes list: folders (nested) and the notes of the open folder. Create, rename, delete, move.
// The open folder is in the URL (#f=VD/vaja 1), so the back button goes up again.

import type { NoteMeta } from '../shared/ops.ts';
import * as db from './db.ts';
import { knownFolders, type Sync } from './sync.ts';
import { alertBox, ask, choose, confirmBox, h, icon, statusDot } from './ui.ts';

const fmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

export function newNoteId() {
  const b = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(b, x => (x % 36).toString(36)).join('');
}

const parentOf = (f: string) => f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : '';
const nameOf = (f: string) => f.slice(f.lastIndexOf('/') + 1);
const inFolder = (f: string, parent: string) => f === parent || f.startsWith(parent + '/');

/** All folders: those the server knows and those that hold notes here, with their parents. */
function allFolders(notes: NoteMeta[]) {
  const out = new Set<string>();
  const add = (f: string) => { const p = f.split('/'); for (let i = 1; i <= p.length; i++) out.add(p.slice(0, i).join('/')); };
  for (const f of knownFolders()) add(f);
  for (const n of notes) if (n.folder) add(n.folder);
  return [...out].sort((a, b) => a.localeCompare(b));
}

export function renderList(root: HTMLElement, sync: Sync, folder: string, openNote: (id: string) => void, openFolder: (f: string) => void) {
  const list = h('ul', { class: 'notes scroll' });
  const create = async () => {
    const now = Date.now(), id = newNoteId();
    const title = fmt.format(now);
    await db.putNotes([{ id, title, created: now, changed: now, ...(folder && { folder }) }]);
    await sync.saveMeta({ note: id, title, ...(folder && { folder }) });
    openNote(id);
  };
  const needsServer = () => alertBox('Folders can be changed only while connected.');
  const createFolder = async () => {
    const name = (await ask('New folder', ''))?.replace(/\//g, '-');
    if (!name) return;
    if (!(await sync.folderOp('add', folder ? folder + '/' + name : name))) return needsServer();
    draw();
  };
  root.append(
    h('header', { class: 'bar' }, h('h1', {}, 'just-write'), h('span', { class: 'grow' }), statusDot(),
      h('button', { class: 'secondary', onclick: createFolder }, '+ Folder'),
      h('button', { class: 'primary', onclick: create }, '+ New note')),
    list);

  async function draw() {
    const all = (await db.getNotes()).filter(n => !n.deleted);
    const folders = allFolders(all);
    if (folder && !folders.includes(folder)) { openFolder(parentOf(folder)); return; }
    const subs = folders.filter(f => parentOf(f) === folder && f !== folder);
    const notes = all.filter(n => (n.folder ?? '') === folder).sort((a, b) => b.changed - a.changed);
    const rows: HTMLElement[] = [];
    if (folder) rows.push(crumbs());
    for (const f of subs) rows.push(folderRow(f, all, folders));
    for (const n of notes) rows.push(row(n, folders));
    if (!subs.length && !notes.length) rows.push(h('li', { class: 'empty' }, folder ? 'This folder is empty.' : 'No notes yet.'));
    list.replaceChildren(...rows);
  }
  function crumbs() {
    const parts = folder.split('/');
    const kids: (Node | string)[] = [h('button', { class: 'crumb', onclick: () => openFolder('') }, 'All notes')];
    parts.forEach((p, i) => {
      kids.push(h('span', { class: 'crumb-sep' }, '/'));
      const path = parts.slice(0, i + 1).join('/');
      kids.push(h('button', { class: 'crumb' + (i === parts.length - 1 ? ' here' : ''), onclick: () => openFolder(path) }, p));
    });
    return h('li', { class: 'crumbs', 'data-testid': 'crumbs' }, ...kids);
  }
  function folderRow(f: string, all: NoteMeta[], folders: string[]) {
    const n = all.filter(x => x.folder && inFolder(x.folder, f)).length;
    const rename = async () => {
      const t = (await ask('Rename folder', nameOf(f)))?.replace(/\//g, '-');
      if (!t || t === nameOf(f)) return;
      const to = parentOf(f) ? parentOf(f) + '/' + t : t;
      if (!(await sync.folderOp('rename', f, to))) return needsServer();
      draw();
    };
    const del = async () => {
      if (n || folders.some(x => x.startsWith(f + '/'))) return alertBox('Only an empty folder can be deleted.');
      if (!(await confirmBox(`Delete folder "${nameOf(f)}"?`, 'Delete'))) return;
      if (!(await sync.folderOp('del', f))) return needsServer();
      draw();
    };
    return h('li', { class: 'folder' },
      h('button', { class: 'open', onclick: () => openFolder(f) },
        h('span', { class: 'title' }, icon('folder'), ' ', nameOf(f)), h('span', { class: 'date' }, n === 1 ? '1 note' : `${n} notes`)),
      h('button', { class: 'icon', title: 'Rename folder', 'aria-label': 'Rename folder', onclick: rename }, icon('pencil')),
      h('button', { class: 'icon', title: 'Delete folder', 'aria-label': 'Delete folder', onclick: del }, icon('trash')));
  }
  function row(n: NoteMeta, folders: string[]) {
    const rename = async () => {
      const t = await ask('Rename note', n.title);
      if (t && t !== n.title) {
        await db.putNotes([{ ...n, title: t }]);
        await sync.saveMeta({ note: n.id, title: t });
        draw();
      }
    };
    const move = async () => {
      const to = await choose(`Move "${n.title}" to`, [{ label: 'All notes (top level)', value: '/' },
        ...folders.map(f => ({ label: f.split('/').join(' / '), value: f }))]);
      if (to === null) return;
      const f = to === '/' ? '' : to;
      if (f === (n.folder ?? '')) return;
      await db.putNotes([{ ...n, folder: f }]);
      await sync.saveMeta({ note: n.id, folder: f });
      draw();
    };
    const del = async () => {
      if (!(await confirmBox(`Delete "${n.title}"?`, 'Delete'))) return;
      await db.putNotes([{ ...n, deleted: true }]);
      await sync.saveMeta({ note: n.id, deleted: true });
      draw();
    };
    return h('li', {},
      h('button', { class: 'open', onclick: () => openNote(n.id) },
        h('span', { class: 'title' }, n.title), h('span', { class: 'date' }, fmt.format(n.changed))),
      h('button', { class: 'icon', title: 'Move to folder', 'aria-label': 'Move to folder', onclick: move }, icon('move')),
      h('button', { class: 'icon', title: 'Rename', 'aria-label': 'Rename', onclick: rename }, icon('pencil')),
      h('button', { class: 'icon', title: 'Delete', 'aria-label': 'Delete', onclick: del }, icon('trash')));
  }
  draw();
  return { refresh: draw };
}

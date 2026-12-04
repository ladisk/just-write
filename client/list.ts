// Notes list: create, rename, delete, sorted by last change.

import type { NoteMeta } from '../shared/ops.ts';
import * as db from './db.ts';
import type { Sync } from './sync.ts';
import { ask, confirmBox, h, icon, statusDot } from './ui.ts';

const fmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

export function newNoteId() {
  const b = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(b, x => (x % 36).toString(36)).join('');
}

export function renderList(root: HTMLElement, sync: Sync, openNote: (id: string) => void) {
  const list = h('ul', { class: 'notes scroll' });
  const create = async () => {
    const now = Date.now(), id = newNoteId();
    const title = fmt.format(now);
    await db.putNotes([{ id, title, created: now, changed: now }]);
    await sync.saveMeta({ note: id, title });
    openNote(id);
  };
  root.append(
    h('header', { class: 'bar' }, h('h1', {}, 'just-write'), h('span', { class: 'grow' }), statusDot(),
      h('button', { class: 'primary', onclick: create }, '+ New note')),
    list);

  async function draw() {
    const notes = (await db.getNotes()).filter(n => !n.deleted).sort((a, b) => b.changed - a.changed);
    list.replaceChildren(...notes.map(row));
    if (!notes.length) list.append(h('li', { class: 'empty' }, 'No notes yet.'));
  }
  function row(n: NoteMeta) {
    const rename = async () => {
      const t = await ask('Rename note', n.title);
      if (t && t !== n.title) {
        await db.putNotes([{ ...n, title: t }]);
        await sync.saveMeta({ note: n.id, title: t });
        draw();
      }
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
      h('button', { class: 'icon', title: 'Rename', 'aria-label': 'Rename', onclick: rename }, icon('pencil')),
      h('button', { class: 'icon', title: 'Delete', 'aria-label': 'Delete', onclick: del }, icon('trash')));
  }
  draw();
  return { refresh: draw };
}

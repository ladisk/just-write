// Notes list: folders (nested) and the notes of the open folder; search over all folders, sort,
// the recently edited notes, the trash, select mode (move or delete several notes), and the
// whiteboard. The open folder or view is in the URL (#f=VD/vaja 1, #v=recent, #v=trash), so the
// back button goes up again.

import { DAY_MS, TRASH_DAYS, WHITEBOARD, fold, type NoteMeta } from '../shared/ops.ts';
import * as db from './db.ts';
import { knownFolders, type Sync } from './sync.ts';
import { versionRow } from './update.ts';
import { alertBox, ask, choose, confirmBox, h, icon, popMenu, statusDot } from './ui.ts';

const fmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const RECENT = 20;

export function newNoteId() {
  const b = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(b, x => (x % 36).toString(36)).join('');
}

const parentOf = (f: string) => f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : '';
const nameOf = (f: string) => f.slice(f.lastIndexOf('/') + 1);
const inFolder = (f: string, parent: string) => f === parent || f.startsWith(parent + '/');
const showFolder = (f: string | undefined) => f ? f.split('/').join(' / ') : 'All notes';

/** All folders: those the server knows and those that hold notes here, with their parents. */
function allFolders(notes: NoteMeta[]) {
  const out = new Set<string>();
  const add = (f: string) => { const p = f.split('/'); for (let i = 1; i <= p.length; i++) out.add(p.slice(0, i).join('/')); };
  for (const f of knownFolders()) add(f);
  for (const n of notes) if (n.folder) add(n.folder);
  return [...out].sort((a, b) => a.localeCompare(b));
}

// ---------- sort (per device) ----------

type SortKey = 'edit-desc' | 'edit-asc' | 'name-asc' | 'name-desc';
const SORTS: { key: SortKey; label: string }[] = [
  { key: 'edit-desc', label: 'Last edit, newest first' }, { key: 'edit-asc', label: 'Last edit, oldest first' },
  { key: 'name-asc', label: 'Name, A to Z' }, { key: 'name-desc', label: 'Name, Z to A' },
];
const getSort = (): SortKey => { const v = localStorage.getItem('jw-sort'); return SORTS.some(s => s.key === v) ? v as SortKey : 'edit-desc'; };
const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
function sortNotes(notes: NoteMeta[], key: SortKey) {
  const cmp = key.startsWith('name') ? (a: NoteMeta, b: NoteMeta) => byName(a.title, b.title) || a.changed - b.changed
    : (a: NoteMeta, b: NoteMeta) => a.changed - b.changed;
  return notes.sort(key.endsWith('desc') ? (a, b) => cmp(b, a) : cmp);
}

export interface ListLoc { folder: string; view: 'folder' | 'recent' | 'trash' }

export function renderList(root: HTMLElement, sync: Sync, loc: ListLoc, openNote: (id: string) => void,
  openFolder: (f: string) => void, setView: (v: '' | 'recent' | 'trash') => void) {
  const { folder, view } = loc;
  const list = h('ul', { class: 'notes scroll with-tools' });
  let query = '';
  let selecting = false;
  const picked = new Set<string>();

  const create = async () => {
    const now = Date.now(), id = newNoteId();
    const title = fmt.format(now);
    await db.putNotes([{ id, title, created: now, changed: now, ...(folder && view === 'folder' && { folder }) }]);
    await sync.saveMeta({ note: id, title, ...(folder && view === 'folder' && { folder }) });
    openNote(id);
  };
  const openWhiteboard = async () => {
    const m = await db.getNote(WHITEBOARD), now = Date.now();
    if (!m) {
      await db.putNotes([{ id: WHITEBOARD, title: 'Whiteboard', created: now, changed: now, pages: 'infinite' }]);
      await sync.saveMeta({ note: WHITEBOARD, title: 'Whiteboard', pages: 'infinite' });
    } else if (m.deleted) {
      await db.putNotes([{ ...m, deleted: undefined }]);
      await sync.saveMeta({ note: WHITEBOARD, deleted: false });
    }
    openNote(WHITEBOARD);
  };
  const needsServer = () => alertBox('This can be done only while connected.');
  const createFolder = async () => {
    const name = (await ask('New folder', ''))?.replace(/\//g, '-');
    if (!name) return;
    const base = view === 'folder' ? folder : '';
    if (!(await sync.folderOp('add', base ? base + '/' + name : name))) return needsServer();
    draw();
  };
  const trashNotes = async (notes: NoteMeta[]) => {
    const now = Date.now();
    await db.putNotes(notes.map(n => ({ ...n, deleted: now })));
    for (const n of notes) await sync.saveMeta({ note: n.id, deleted: true, at: now });
  };
  const moveNotes = async (notes: NoteMeta[], to: string) => {
    const moving = notes.filter(n => (n.folder ?? '') !== to);
    await db.putNotes(moving.map(n => ({ ...n, folder: to })));
    for (const n of moving) await sync.saveMeta({ note: n.id, folder: to });
  };
  const pickFolder = async (title: string, folders: string[]) => {
    const to = await choose(title, [{ label: 'All notes (top level)', value: '/' },
      ...folders.map(f => ({ label: f.split('/').join(' / '), value: f }))]);
    return to === null ? null : to === '/' ? '' : to;
  };

  // ---------- header, tools, select bar ----------

  const search = h('input', { type: 'search', class: 'search', placeholder: 'Search all notes', 'aria-label': 'Search notes',
    enterkeyhint: 'search', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false' }) as HTMLInputElement;
  search.addEventListener('input', () => { query = search.value; draw(); });
  const sortBtn = h('button', { class: 'tbtn', 'aria-label': 'Sort', title: 'Sort', onclick: () => {
    const cur = getSort();
    popMenu(sortBtn, SORTS.map(s => h('button', { class: s.key === cur ? 'on' : '', 'aria-pressed': String(s.key === cur),
      onclick: () => { localStorage.setItem('jw-sort', s.key); draw(); } }, s.label)));
  } }, icon('sort'), h('span', { class: 'label' }, 'Sort'));
  const viewBtn = (v: 'recent' | 'trash', label: string, ic: string) =>
    h('button', { class: 'tbtn', 'aria-pressed': String(view === v), 'aria-label': label, title: label,
      onclick: () => setView(view === v ? '' : v) }, icon(ic), h('span', { class: 'label' }, label));
  const selectBtn = h('button', { class: 'tbtn', 'aria-pressed': 'false', 'aria-label': 'Select', title: 'Select notes',
    onclick: () => setSelecting(!selecting) }, icon('check'), h('span', { class: 'label' }, 'Select'));

  const selCount = h('span', { class: 'sel-count', 'data-testid': 'sel-count' });
  const selMove = h('button', { class: 'secondary', onclick: async () => {
    const notes = await pickedNotes();
    if (!notes.length) return;
    const to = await pickFolder(notes.length === 1 ? `Move "${notes[0].title}" to` : `Move ${notes.length} notes to`,
      allFolders((await db.getNotes()).filter(n => !n.deleted)));
    if (to === null) return;
    await moveNotes(notes, to);
    setSelecting(false);
  } }, 'Move to…');
  const selDelete = h('button', { class: 'secondary danger-text', onclick: async () => {
    const notes = await pickedNotes();
    if (!notes.length) return;
    const what = notes.length === 1 ? `"${notes[0].title}"` : `${notes.length} notes`;
    if (!(await confirmBox(`Move ${what} to the trash?`, 'Delete'))) return;
    await trashNotes(notes);
    setSelecting(false);
  } }, 'Delete');
  const selBar = h('div', { class: 'bar listsel', hidden: true },
    selCount, h('span', { class: 'grow' }), selMove, selDelete,
    h('button', { class: 'primary', onclick: () => setSelecting(false) }, 'Done'));
  async function pickedNotes() { return (await db.getNotes()).filter(n => picked.has(n.id) && !n.deleted); }
  function setSelecting(on: boolean) {
    selecting = on; picked.clear();
    selectBtn.setAttribute('aria-pressed', String(on));
    selBar.hidden = !on;
    list.classList.toggle('selecting', on);
    draw();
  }
  const updateSel = () => {
    selCount.textContent = picked.size === 1 ? '1 selected' : `${picked.size} selected`;
    for (const b of [selMove, selDelete]) (b as HTMLButtonElement).disabled = !picked.size;
  };

  root.append(
    h('header', { class: 'bar' }, h('h1', {}, 'just-write'), h('span', { class: 'grow' }), statusDot(),
      h('button', { class: 'secondary', 'aria-label': 'Whiteboard', title: 'Whiteboard', onclick: openWhiteboard }, icon('board'), h('span', { class: 'label' }, 'Whiteboard')),
      h('button', { class: 'secondary', onclick: createFolder }, '+ Folder'),
      h('button', { class: 'primary', onclick: create }, '+ New note')),
    h('div', { class: 'bar listtools' }, h('span', { class: 'search-wrap' }, icon('search'), search),
      sortBtn, viewBtn('recent', 'Recent', 'clock'), viewBtn('trash', 'Trash', 'trash'), selectBtn),
    list, selBar);

  // ---------- rows ----------

  let drawing = 0;
  async function draw() {
    const seq = ++drawing;
    const every = (await db.getNotes()).filter(n => n.id !== WHITEBOARD);
    if (seq !== drawing) return;
    const all = every.filter(n => !n.deleted);
    const folders = allFolders(all);
    const sort = getSort();
    const rows: HTMLElement[] = [];
    for (const id of [...picked]) if (!all.some(n => n.id === id)) picked.delete(id);
    if (query.trim()) {
      const q = fold(query.trim());
      const found = sortNotes(all.filter(n => fold(n.title).includes(q)), sort);
      rows.push(h('li', { class: 'crumbs', 'data-testid': 'crumbs' }, h('span', { class: 'crumb here' },
        found.length === 1 ? '1 note found' : `${found.length} notes found`)));
      for (const n of found) rows.push(row(n, folders, true));
      if (!found.length) rows.push(h('li', { class: 'empty' }, 'No note has that in its title.'));
    } else if (view === 'recent') {
      rows.push(viewHead('Recent'));
      for (const n of [...all].sort((a, b) => b.changed - a.changed).slice(0, RECENT)) rows.push(row(n, folders, true));
      if (!all.length) rows.push(h('li', { class: 'empty' }, 'No notes yet.'));
    } else if (view === 'trash') {
      rows.push(viewHead('Trash'));
      const trash = every.filter(n => n.deleted).sort((a, b) => deletedAt(b) - deletedAt(a));
      if (trash.length) rows.push(h('li', { class: 'hint' }, `Notes in the trash are removed for good ${TRASH_DAYS} days after they were deleted.`));
      for (const n of trash) rows.push(trashRow(n));
      if (!trash.length) rows.push(h('li', { class: 'empty' }, 'The trash is empty.'));
    } else {
      if (folder && !folders.includes(folder)) { openFolder(parentOf(folder)); return; }
      const subs = folders.filter(f => parentOf(f) === folder && f !== folder);
      if (sort === 'name-desc') subs.reverse();
      const notes = sortNotes(all.filter(n => (n.folder ?? '') === folder), sort);
      if (folder) rows.push(crumbs());
      for (const f of subs) rows.push(folderRow(f, all, folders));
      for (const n of notes) rows.push(row(n, folders, false));
      if (!subs.length && !notes.length) rows.push(h('li', { class: 'empty' }, folder ? 'This folder is empty.' : 'No notes yet.'));
    }
    rows.push(h('li', { class: 'footer' }, versionRow()));
    list.replaceChildren(...rows);
    updateSel();
  }
  const deletedAt = (n: NoteMeta) => typeof n.deleted === 'number' ? n.deleted : 0;
  function viewHead(name: string) {
    return h('li', { class: 'crumbs', 'data-testid': 'crumbs' },
      h('button', { class: 'crumb', onclick: () => setView('') }, 'All notes'), h('span', { class: 'crumb-sep' }, '/'),
      h('span', { class: 'crumb here' }, name));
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
      if (folders.includes(to)) return alertBox(`There is a folder "${t}" there already.`);
      if (!(await sync.folderOp('rename', f, to))) return needsServer();
      draw();
    };
    const move = async () => {
      const targets = folders.filter(x => !inFolder(x, f) && x !== parentOf(f));
      const dest = await choose(`Move folder "${nameOf(f)}" to`, [
        ...(parentOf(f) ? [{ label: 'All notes (top level)', value: '/' }] : []),
        ...targets.map(x => ({ label: x.split('/').join(' / '), value: x }))]);
      if (dest === null) return;
      const to = dest === '/' ? nameOf(f) : dest + '/' + nameOf(f);
      if (folders.includes(to)) return alertBox(`There is a folder "${nameOf(f)}" there already.`);
      if (!(await sync.folderOp('rename', f, to))) return needsServer();
      draw();
    };
    const del = async () => {
      if (!n && !folders.some(x => x.startsWith(f + '/'))) {
        if (!(await confirmBox(`Delete folder "${nameOf(f)}"?`, 'Delete'))) return;
        if (!(await sync.folderOp('del', f))) return needsServer();
      } else {
        const what = n === 1 ? '1 note' : `${n} notes`;
        if (!(await confirmBox(`Delete folder "${nameOf(f)}" with its ${what}? The notes go to the trash.`, 'Delete'))) return;
        if (!(await sync.folderOp('del', f, undefined, true))) return needsServer();
      }
      draw();
    };
    return h('li', { class: 'folder' },
      h('button', { class: 'open', onclick: () => openFolder(f) },
        h('span', { class: 'title' }, icon('folder'), ' ', nameOf(f)), h('span', { class: 'date' }, n === 1 ? '1 note' : `${n} notes`)),
      ...(selecting ? [] : [
        h('button', { class: 'icon', title: 'Move folder', 'aria-label': 'Move folder', onclick: move }, icon('move')),
        h('button', { class: 'icon', title: 'Rename folder', 'aria-label': 'Rename folder', onclick: rename }, icon('pencil')),
        h('button', { class: 'icon', title: 'Delete folder', 'aria-label': 'Delete folder', onclick: del }, icon('trash'))]));
  }
  function row(n: NoteMeta, folders: string[], where: boolean) {
    const info = h('span', { class: 'date' }, (where ? showFolder(n.folder) + ' · ' : '') + fmt.format(n.changed));
    const title = h('span', { class: 'title' }, n.title);
    if (selecting) {
      // the whole row is one button, so a Pencil tap anywhere on it works
      const on = () => picked.has(n.id);
      const b = h('button', { class: 'open', role: 'checkbox', 'aria-checked': String(on()), 'aria-label': 'Select ' + n.title, onclick: () => {
        if (on()) picked.delete(n.id); else picked.add(n.id);
        b.setAttribute('aria-checked', String(on())); li.classList.toggle('picked', on()); updateSel();
      } }, h('span', { class: 'pick-row' }, h('span', { class: 'box' }, icon('check')), h('span', { class: 'pick-text' }, title, info)));
      const li = h('li', { class: 'pick' + (on() ? ' picked' : '') }, b);
      return li;
    }
    const rename = async () => {
      const t = await ask('Rename note', n.title);
      if (t && t !== n.title) {
        await db.putNotes([{ ...n, title: t }]);
        await sync.saveMeta({ note: n.id, title: t });
        draw();
      }
    };
    const move = async () => {
      const to = await pickFolder(`Move "${n.title}" to`, folders);
      if (to === null || to === (n.folder ?? '')) return;
      await moveNotes([n], to);
      draw();
    };
    const del = async () => {
      if (!(await confirmBox(`Move "${n.title}" to the trash?`, 'Delete'))) return;
      await trashNotes([n]);
      draw();
    };
    return h('li', {},
      h('button', { class: 'open', onclick: () => openNote(n.id) }, title, info),
      h('button', { class: 'icon', title: 'Move to folder', 'aria-label': 'Move to folder', onclick: move }, icon('move')),
      h('button', { class: 'icon', title: 'Rename', 'aria-label': 'Rename', onclick: rename }, icon('pencil')),
      h('button', { class: 'icon', title: 'Delete', 'aria-label': 'Delete', onclick: del }, icon('trash')));
  }
  function trashRow(n: NoteMeta) {
    const at = deletedAt(n);
    const left = at ? Math.max(0, Math.ceil((at + TRASH_DAYS * DAY_MS - Date.now()) / DAY_MS)) : TRASH_DAYS;
    const restore = async () => {
      // its folder comes back with it: the folder list includes the folders of notes
      await db.putNotes([{ ...n, deleted: undefined }]);
      await sync.saveMeta({ note: n.id, deleted: false });
      draw();
    };
    const forever = async () => {
      if (!(await confirmBox(`Delete "${n.title}" forever? This cannot be undone.`, 'Delete forever'))) return;
      if (!sync.purge(n.id)) return needsServer();
    };
    return h('li', { class: 'trashed' },
      h('button', { class: 'open', onclick: () => openNote(n.id) },
        h('span', { class: 'title' }, n.title),
        h('span', { class: 'date' }, `${showFolder(n.folder)} · deleted ${at ? fmt.format(at) : ''} · ${left === 1 ? '1 day' : left + ' days'} left`)),
      h('button', { class: 'secondary', onclick: restore }, 'Restore'),
      h('button', { class: 'secondary danger-text', onclick: forever }, 'Delete forever'));
  }
  draw();
  return { refresh: draw };
}

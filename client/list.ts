// Notes list: folders (nested) and the notes of the open folder; search over all folders, sort,
// the recently edited notes, the trash, select mode (move or delete several notes), and the
// whiteboard. The open folder or view is in the URL (#f=VD/vaja 1, #v=recent, #v=trash), so the
// back button goes up again. The trash, select mode, the sort menu and the move and delete dialogs
// are in list-more.ts, the Settings menu in list-settings.ts and the menu of a note row in
// list-note.ts, each loaded on first use.

import { WHITEBOARD, fold, type NoteMeta } from '../shared/ops.ts';
import * as db from './db.ts';
import { knownFolders, me, type Sync } from './sync.ts';
import { versionRow } from './update.ts';
import { alertBox, ask, h, icon, menuClosedBy, statusDot } from './ui.ts';
import type * as More from './list-more.ts';

export const fmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const RECENT = 20;

export function newNoteId() {
  const b = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(b, x => (x % 36).toString(36)).join('');
}

export const parentOf = (f: string) => f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : '';
export const nameOf = (f: string) => f.slice(f.lastIndexOf('/') + 1);
export const inFolder = (f: string, parent: string) => f === parent || f.startsWith(parent + '/');
export const showFolder = (f: string | undefined) => f ? f.split('/').join(' / ') : 'All notes';

/** All folders: those the server knows and those that hold notes here, with their parents. */
export function allFolders(notes: NoteMeta[]) {
  const out = new Set<string>();
  const add = (f: string) => { const p = f.split('/'); for (let i = 1; i <= p.length; i++) out.add(p.slice(0, i).join('/')); };
  for (const f of knownFolders()) add(f);
  for (const n of notes) if (n.folder) add(n.folder);
  return [...out].sort((a, b) => a.localeCompare(b));
}

// ---------- sort (per device) ----------

export type SortKey = 'edit-desc' | 'edit-asc' | 'name-asc' | 'name-desc';
export const SORTS: { key: SortKey; label: string }[] = [
  { key: 'edit-desc', label: 'Last edit, newest first' }, { key: 'edit-asc', label: 'Last edit, oldest first' },
  { key: 'name-asc', label: 'Name, A to Z' }, { key: 'name-desc', label: 'Name, Z to A' },
];
export const getSort = (): SortKey => { const v = localStorage.getItem('jw-sort'); return SORTS.some(s => s.key === v) ? v as SortKey : 'edit-desc'; };
const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
function sortNotes(notes: NoteMeta[], key: SortKey) {
  const cmp = key.startsWith('name') ? (a: NoteMeta, b: NoteMeta) => byName(a.title, b.title) || a.changed - b.changed
    : (a: NoteMeta, b: NoteMeta) => a.changed - b.changed;
  return notes.sort(key.endsWith('desc') ? (a, b) => cmp(b, a) : cmp);
}

export interface ListLoc { folder: string; view: 'folder' | 'recent' | 'trash' | 'shared' }

let more: Promise<typeof More> | null = null;
/** The rarely used parts of the list (loaded once, on first use). */
const loadMore = () => more ??= import('./list-more.ts');

export function renderList(root: HTMLElement, sync: Sync, loc: ListLoc, openNote: (id: string) => void,
  openFolder: (f: string) => void, setView: (v: '' | 'recent' | 'trash' | 'shared') => void) {
  const { folder, view } = loc;
  // each user has a whiteboard; the first user's keeps the old id
  const { id: uid, n: users } = me(), board = uid === 'owner' ? WHITEBOARD : WHITEBOARD + '-' + uid;
  const list = h('ul', { class: 'notes scroll with-tools' });
  let query = '';
  let selecting = false;
  const picked = new Set<string>();
  let sel: ReturnType<typeof More.selectMode> | null = null;
  const ctx: More.ListCtx = { sync, draw: () => draw(), openNote };
  /** Runs fn with the rarely used parts of the list. */
  const withMore = (fn: (m: typeof More) => unknown) => () => { loadMore().then(fn); };

  const create = async () => {
    const now = Date.now(), id = newNoteId();
    const title = fmt.format(now);
    const start = { title, ...(folder && view === 'folder' && { folder }),
      ...(localStorage.getItem('jw-page-nums') === 'on' && { pageNums: true }) };   // Settings > Defaults for notes
    await db.putNotes([{ id, created: now, changed: now, ...start }]);
    await sync.saveMeta({ note: id, ...start });
    openNote(id);
  };
  const openWhiteboard = async () => {
    const m = await db.getNote(board), now = Date.now();
    if (!m) {
      await db.putNotes([{ id: board, title: 'Whiteboard', created: now, changed: now, pages: 'infinite' }]);
      await sync.saveMeta({ note: board, title: 'Whiteboard', pages: 'infinite' });
    } else if (m.deleted) {
      await db.putNotes([{ ...m, deleted: undefined }]);
      await sync.saveMeta({ note: board, deleted: false });
    }
    openNote(board);
  };
  const createFolder = async () => {
    const name = (await ask('New folder', ''))?.replace(/\//g, '-');
    if (!name) return;
    const base = view === 'folder' ? folder : '';
    if (!(await sync.folderOp('add', base ? base + '/' + name : name))) return alertBox('This can be done only while connected.');
    draw();
  };

  // ---------- header and tools ----------

  const search = h('input', { type: 'search', class: 'search', placeholder: 'Search all notes', 'aria-label': 'Search notes',
    enterkeyhint: 'search', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false' }) as HTMLInputElement;
  search.addEventListener('input', () => { query = search.value; draw(); });
  const gearBtn: HTMLElement = h('button', { class: 'tbtn', 'aria-label': 'Settings', title: 'Settings',
    onclick: () => { if (!menuClosedBy(gearBtn)) import('./list-settings.ts').then(m => m.openSettings(gearBtn)); } },
    icon('gear'), h('span', { class: 'label' }, 'Settings'));
  const sortBtn: HTMLElement = h('button', { class: 'tbtn', 'aria-label': 'Sort', title: 'Sort', onclick: withMore(m => m.sortMenu(sortBtn, ctx)) },
    icon('sort'), h('span', { class: 'label' }, 'Sort'));
  const viewBtn = (v: 'recent' | 'trash', label: string, ic: string) =>
    h('button', { class: 'tbtn', 'aria-pressed': String(view === v), 'aria-label': label, title: label,
      onclick: () => setView(view === v ? '' : v) }, icon(ic), h('span', { class: 'label' }, label));
  const selectBtn = h('button', { class: 'tbtn', 'aria-pressed': 'false', 'aria-label': 'Select', title: 'Select notes',
    onclick: withMore(m => setSelecting(!selecting, m)) }, icon('check'), h('span', { class: 'label' }, 'Select'));
  function setSelecting(on: boolean, m: typeof More) {
    selecting = on; picked.clear();
    if (!sel) { sel = m.selectMode(ctx, picked, () => setSelecting(false, m)); root.append(sel.bar); }
    selectBtn.setAttribute('aria-pressed', String(on));
    sel.bar.hidden = !on;
    list.classList.toggle('selecting', on);
    draw();
  }

  root.append(
    h('header', { class: 'bar' }, h('h1', {}, 'just-write'), h('span', { class: 'grow' }), statusDot(),
      h('button', { class: 'secondary', 'aria-label': 'Whiteboard', title: 'Whiteboard', onclick: openWhiteboard }, icon('board'), h('span', { class: 'label' }, 'Whiteboard')),
      h('button', { class: 'secondary', onclick: createFolder }, '+ Folder'),
      h('button', { class: 'primary', onclick: create }, '+ New note')),
    h('div', { class: 'bar listtools' }, h('span', { class: 'search-wrap' }, icon('search'), search),
      sortBtn, viewBtn('recent', 'Recent', 'clock'), viewBtn('trash', 'Trash', 'trash'), selectBtn, gearBtn),
    list);

  // ---------- rows ----------

  let drawing = 0;
  async function draw() {
    const seq = ++drawing;
    const every = (await db.getNotes()).filter(n => n.id !== board);
    const m = view === 'trash' ? await loadMore() : null;
    const sh = view === 'shared' ? await import('./list-share.ts') : null;
    if (seq !== drawing) return;
    const all = every.filter(n => !n.deleted), own = all.filter(n => !n.access), shared = all.length - own.length;
    const folders = allFolders(own);
    const sort = getSort();
    const rows: HTMLElement[] = [];
    for (const id of [...picked]) if (!all.some(n => n.id === id)) picked.delete(id);
    if (query.trim()) {
      // every word of the query, in any order; folders by their path, notes by their title and folder,
      // with at least one word in the folder's own name or the note's title (not everything inside a match)
      const words = fold(query).split(/\s+/).filter(Boolean);
      const hit = (own: string, path: string) => { const o = fold(own), t = o + ' ' + fold(path);
        return words.every(w => t.includes(w)) && words.some(w => o.includes(w)); };
      const fFound = folders.filter(f => hit(nameOf(f), parentOf(f)));
      if (sort === 'name-desc') fFound.reverse();
      const found = sortNotes(all.filter(n => hit(n.title, n.folder ?? '')), sort);
      const count = (k: number, one: string) => `${k} ${one}${k === 1 ? '' : 's'}`;
      rows.push(h('li', { class: 'crumbs', 'data-testid': 'crumbs' }, h('span', { class: 'crumb here' },
        (fFound.length ? count(fFound.length, 'folder') + ', ' : '') + count(found.length, 'note') + ' found')));
      for (const f of fFound) rows.push(folderRow(f, own, folders, true));
      for (const n of found) rows.push(row(n, folders, true));
      if (!found.length && !fFound.length) rows.push(h('li', { class: 'empty' }, 'No note or folder has that in its name.'));
    } else if (view === 'recent') {
      rows.push(viewHead('Recent'));
      for (const n of [...all].sort((a, b) => b.changed - a.changed).slice(0, RECENT)) rows.push(row(n, folders, true));
      if (!all.length) rows.push(h('li', { class: 'empty' }, 'No notes yet.'));
    } else if (m) {
      rows.push(viewHead('Trash'), ...m.trashRows(ctx, every.filter(n => !n.access)));
    } else if (sh) {
      rows.push(viewHead('Shared with me'), ...sh.sharedRows(sortNotes(all.filter(n => n.access), sort), n => row(n, folders, true)));
    } else {
      if (folder && !folders.includes(folder)) { openFolder(parentOf(folder)); return; }
      const subs = folders.filter(f => parentOf(f) === folder && f !== folder);
      if (sort === 'name-desc') subs.reverse();
      const notes = sortNotes(own.filter(n => (n.folder ?? '') === folder), sort);
      if (folder) rows.push(crumbs());
      else if (shared) rows.push(h('li', { class: 'folder' }, h('button', { class: 'open', onclick: () => setView('shared') },
        h('span', { class: 'title' }, icon('share'), ' Shared with me'), h('span', { class: 'date' }, shared + (shared === 1 ? ' note' : ' notes')))));
      for (const f of subs) rows.push(folderRow(f, own, folders));
      for (const n of notes) rows.push(row(n, folders, false));
      if (!subs.length && !notes.length) rows.push(h('li', { class: 'empty' }, folder ? 'This folder is empty.' : 'No notes yet.'));
    }
    rows.push(h('li', { class: 'footer' }, versionRow()));
    list.replaceChildren(...rows);
    sel?.update();
  }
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
  function folderRow(f: string, all: NoteMeta[], folders: string[], where = false) {
    const n = all.filter(x => x.folder && inFolder(x.folder, f)).length;
    return h('li', { class: 'folder' },
      h('button', { class: 'open', onclick: () => openFolder(f) },
        h('span', { class: 'title' }, icon('folder'), ' ', nameOf(f)),
        h('span', { class: 'date' }, (where ? showFolder(parentOf(f) || undefined) + ' · ' : '') + (n === 1 ? '1 note' : `${n} notes`))),
      ...(selecting ? [] : [
        ...(users > 1 ? [h('button', { class: 'icon', title: 'Share folder', 'aria-label': 'Share folder', onclick: () => { import('./list-share.ts').then(m => m.shareDialog(sync, 'folder', f, nameOf(f))); } }, icon('share'))] : []),
        h('button', { class: 'icon', title: 'Move folder', 'aria-label': 'Move folder', onclick: withMore(m => m.moveFolder(ctx, f, folders)) }, icon('move')),
        h('button', { class: 'icon', title: 'Rename folder', 'aria-label': 'Rename folder', onclick: withMore(m => m.renameFolder(ctx, f, folders)) }, icon('pencil')),
        h('button', { class: 'icon', title: 'Delete folder', 'aria-label': 'Delete folder', onclick: withMore(m => m.deleteFolder(ctx, f, n, folders)) }, icon('trash'))]));
  }
  function row(n: NoteMeta, folders: string[], where: boolean) {
    const info = h('span', { class: 'date' }, (where ? showFolder(n.folder) + ' · ' : '') + fmt.format(n.changed));
    const title = h('span', { class: 'title' }, n.title);
    if (selecting && sel) return sel.row(n, title, info);
    const actions: HTMLElement = h('button', { class: 'icon', title: 'Note actions', 'aria-label': 'Note actions',
      onclick: () => { if (!menuClosedBy(actions)) import('./list-note.ts').then(m => m.noteMenu(actions, ctx, n, folders)); } }, icon('more'));
    return h('li', {}, h('button', { class: 'open', onclick: () => openNote(n.id) }, title, info), actions);
  }
  draw();
  // names of the icon buttons on long press (press-name.ts), once the list is on screen
  let press: { destroy(): void } | undefined, left = false;
  requestAnimationFrame(() => import('./press-name.ts').then(m => { if (!left) press = m.initPressNames(); }));
  return { refresh: draw, destroy() { left = true; press?.destroy(); } };
}

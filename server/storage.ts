// Notes on disk: data/notes/<note>/note.json and ops/<device>.jsonl (append only).
// Each note is loaded into memory on first use, so `open` answers without disk reads.
// Folders are per user: a user's folders are the explicit ones in folders.json and those of the
// user's notes. folders.json: {folders: [...], users?: {<user>: [...]}}; `folders` are the owner's.

import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  BG_GAP_MAX, BG_GAP_MIN, BG_KINDS, BG_W_MAX, BG_W_MIN, DAY_MS, NAME_RE, TRASH_DAYS, cleanBgNum, cleanFolder, parseId, validOp,
  type Have, type NoteMeta, type Op,
} from '../shared/ops.ts';
import { OWNER, ownerOf } from './users.ts';

interface NoteIndex {
  meta: NoteMeta;
  /** Ops per device, in counter order. */
  ops: Map<string, Op[]>;
  ids: Set<string>;
}

export class Storage {
  private notes = new Map<string, NoteIndex>();
  private root: string;
  private foldersFile: string;
  /** Folders made explicitly, per user (they may be empty); folders that hold notes exist anyway. */
  private folderSets = new Map<string, Set<string>>();

  constructor(dataDir: string, now = Date.now()) {
    this.root = join(dataDir, 'notes');
    mkdirSync(this.root, { recursive: true });
    for (const name of readdirSync(this.root)) if (NAME_RE.test(name)) this.load(name);
    // notes deleted by an older version have no time: their 30 days in the trash start now
    for (const idx of this.notes.values()) if (idx.meta.deleted === true) { idx.meta.deleted = now; this.writeMeta(idx); }
    this.foldersFile = join(dataDir, 'folders.json');
    const ff = existsSync(this.foldersFile) ? JSON.parse(readFileSync(this.foldersFile, 'utf8')) : {};
    this.folderSets.set(OWNER, new Set(ff.folders ?? []));
    for (const [u, list] of Object.entries(ff.users ?? {})) if (NAME_RE.test(u) && Array.isArray(list)) this.folderSets.set(u, new Set(list));
  }

  private folderSet(user: string) {
    let s = this.folderSets.get(user);
    if (!s) this.folderSets.set(user, s = new Set());
    return s;
  }

  private writeFolders() {
    const users: Record<string, string[]> = {};
    for (const [u, set] of this.folderSets) if (u !== OWNER && set.size) users[u] = [...set].sort();
    const data = { folders: [...this.folderSet(OWNER)].sort(), ...(Object.keys(users).length && { users }) };
    writeFileSync(this.foldersFile + '.tmp', JSON.stringify(data, null, 2) + '\n');
    renameSync(this.foldersFile + '.tmp', this.foldersFile);
  }

  /** The notes of one user. */
  private own(user: string) { return [...this.notes.values()].filter(n => ownerOf(n.meta) === user); }

  /** Every folder of a user: the explicit ones, those that hold the user's notes, and their parents. */
  folders(user = OWNER): string[] {
    const out = new Set<string>();
    const addWithParents = (f: string) => {
      const parts = f.split('/');
      for (let i = 1; i <= parts.length; i++) out.add(parts.slice(0, i).join('/'));
    };
    for (const f of this.folderSet(user)) addWithParents(f);
    for (const n of this.own(user)) if (n.meta.folder && !n.meta.deleted) addWithParents(n.meta.folder);
    return [...out].sort();
  }

  addFolder(path: unknown, user = OWNER): boolean {
    const f = cleanFolder(path);
    if (!f) return false;
    this.folderSet(user).add(f);
    this.writeFolders();
    return true;
  }

  /** Renames a folder and everything in it; returns the metas of moved notes, or null if not possible. */
  renameFolder(path: unknown, to: unknown, now = Date.now(), user = OWNER): NoteMeta[] | null {
    const from = cleanFolder(path), dest = cleanFolder(to);
    if (!from || !dest || dest === from || dest.startsWith(from + '/')) return null;
    // a folder of that name is there already: refuse, rather than mix two folders
    if (this.folders(user).includes(dest)) return null;
    const move = (f: string) => f === from ? dest : f.startsWith(from + '/') ? dest + f.slice(from.length) : null;
    const set = this.folderSet(user);
    for (const f of [...set]) { const m = move(f); if (m !== null) { set.delete(f); set.add(m); } }
    set.add(dest);
    this.writeFolders();
    const changed: NoteMeta[] = [];
    for (const idx of this.own(user)) {
      const m = idx.meta.folder ? move(idx.meta.folder) : null;
      if (m === null) continue;
      idx.meta.folder = m;
      idx.meta.changed = Math.max(idx.meta.changed, now);
      this.writeMeta(idx);
      changed.push(idx.meta);
    }
    return changed;
  }

  /** Deletes a folder that holds no notes and no other folders. */
  deleteFolder(path: unknown, user = OWNER): boolean {
    const f = cleanFolder(path);
    if (!f) return false;
    const inside = (x: string) => x === f || x.startsWith(f + '/');
    if (this.own(user).some(n => !n.meta.deleted && n.meta.folder && inside(n.meta.folder))) return false;
    if (this.folders(user).some(x => x.startsWith(f + '/'))) return false;
    this.folderSet(user).delete(f);
    this.writeFolders();
    return true;
  }

  /**
   * Deletes a folder, its subfolders and every note in them: the notes go to the trash (their
   * folder stays in the meta, so a restore puts them back). Returns the changed metas, or null.
   */
  deleteFolderAll(path: unknown, now = Date.now(), user = OWNER): NoteMeta[] | null {
    const f = cleanFolder(path);
    if (!f) return null;
    const inside = (x: string) => x === f || x.startsWith(f + '/');
    if (!this.folders(user).includes(f)) return null;
    const set = this.folderSet(user);
    for (const x of [...set]) if (inside(x)) set.delete(x);
    this.writeFolders();
    const changed: NoteMeta[] = [];
    for (const idx of this.own(user)) {
      if (idx.meta.deleted || !idx.meta.folder || !inside(idx.meta.folder)) continue;
      idx.meta.deleted = now;
      idx.meta.changed = Math.max(idx.meta.changed, now);
      this.writeMeta(idx);
      changed.push(idx.meta);
    }
    return changed;
  }

  /** Removes a note in the trash for good (its folder on disk too); false if it is not in the trash. */
  purge(note: string): boolean {
    const idx = this.notes.get(note);
    if (!idx?.meta.deleted || !NAME_RE.test(note)) return false;
    this.notes.delete(note);
    rmSync(this.dir(note), { recursive: true, force: true });
    return true;
  }

  /** Removes the notes that have been in the trash for TRASH_DAYS or longer; returns their ids. */
  purgeOld(now = Date.now()): string[] {
    const old = [...this.notes.values()]
      .filter(n => typeof n.meta.deleted === 'number' && now - n.meta.deleted >= TRASH_DAYS * DAY_MS)
      .map(n => n.meta.id);
    for (const id of old) this.purge(id);
    return old;
  }

  private dir(note: string) { return join(this.root, note); }

  private load(note: string): NoteIndex | undefined {
    const metaFile = join(this.dir(note), 'note.json');
    if (!existsSync(metaFile)) return undefined;
    const idx: NoteIndex = { meta: JSON.parse(readFileSync(metaFile, 'utf8')), ops: new Map(), ids: new Set() };
    const opsDir = join(this.dir(note), 'ops');
    if (existsSync(opsDir))
      for (const f of readdirSync(opsDir)) {
        if (!f.endsWith('.jsonl')) continue;
        const list: Op[] = [];
        for (const line of readFileSync(join(opsDir, f), 'utf8').split('\n')) {
          if (!line.trim()) continue;
          let op: Op | null = null;
          try { op = validOp(JSON.parse(line)); } catch { /* a torn last line after a crash */ }
          if (op && !idx.ids.has(op.id)) { idx.ids.add(op.id); list.push(op); }
        }
        list.sort((a, b) => parseId(a.id)!.n - parseId(b.id)!.n);
        idx.ops.set(f.slice(0, -6), list);
      }
    this.notes.set(note, idx);
    return idx;
  }

  private writeMeta(idx: NoteIndex) {
    const f = join(this.dir(idx.meta.id), 'note.json');
    mkdirSync(this.dir(idx.meta.id), { recursive: true });
    writeFileSync(f + '.tmp', JSON.stringify(idx.meta, null, 2) + '\n');
    renameSync(f + '.tmp', f);
  }

  list(): NoteMeta[] { return [...this.notes.values()].map(n => n.meta); }
  meta(note: string): NoteMeta | undefined { return this.notes.get(note)?.meta; }

  /** Creates the note if needed (owned by `owner`) and applies the given fields. */
  setMeta(note: string, fields: { title?: unknown; deleted?: unknown; folder?: unknown; pages?: unknown; bg?: unknown; bgGap?: unknown; bgW?: unknown; pageNums?: unknown },
    now = Date.now(), owner = OWNER): NoteMeta {
    if (!NAME_RE.test(note)) throw new Error('bad note id');
    let idx = this.notes.get(note);
    if (!idx) {
      idx = { meta: { id: note, title: 'Untitled', created: now, changed: now, ...(owner !== OWNER && { owner }) }, ops: new Map(), ids: new Set() };
      this.notes.set(note, idx);
    }
    if (typeof fields.title === 'string') idx.meta.title = fields.title.slice(0, 200);
    // true moves the note to the trash (the server sets the time), false brings it back
    if (fields.deleted === true && typeof idx.meta.deleted !== 'number') idx.meta.deleted = now;
    else if (fields.deleted === false) delete idx.meta.deleted;
    const folder = cleanFolder(fields.folder);
    if (folder !== null) idx.meta.folder = folder;
    if (fields.pages === 'a4' || fields.pages === 'infinite') idx.meta.pages = fields.pages;
    if (BG_KINDS.includes(fields.bg as any)) idx.meta.bg = fields.bg as NoteMeta['bg'];
    if (fields.pageNums === true) idx.meta.pageNums = true;
    else if (fields.pageNums === false) delete idx.meta.pageNums;
    for (const [k, lo, hi] of [['bgGap', BG_GAP_MIN, BG_GAP_MAX], ['bgW', BG_W_MIN, BG_W_MAX]] as const) {
      const v = cleanBgNum(fields[k], lo, hi);
      if (v === null) delete idx.meta[k];
      else if (v !== undefined) idx.meta[k] = v;
    }
    idx.meta.changed = Math.max(idx.meta.changed, now);
    this.writeMeta(idx);
    return idx.meta;
  }

  /** Appends new ops of one device; returns those that were not stored before. */
  append(note: string, device: string, ops: Op[], now = Date.now(), owner = OWNER): Op[] {
    if (!NAME_RE.test(note) || !NAME_RE.test(device)) throw new Error('bad name');
    const idx = this.notes.get(note) ?? (this.setMeta(note, {}, now, owner), this.notes.get(note)!);
    const fresh = ops.filter(op => !idx.ids.has(op.id) && parseId(op.id)?.device === device);
    if (!fresh.length) return [];
    const opsDir = join(this.dir(note), 'ops');
    mkdirSync(opsDir, { recursive: true });
    appendFileSync(join(opsDir, device + '.jsonl'), fresh.map(op => JSON.stringify(op) + '\n').join(''));
    let list = idx.ops.get(device);
    if (!list) idx.ops.set(device, list = []);
    for (const op of fresh) { idx.ids.add(op.id); list.push(op); }
    // opsSince relies on counter order; a client normally sends in order, so this rarely sorts
    for (let i = list.length - fresh.length; i > 0 && i < list.length; i++)
      if (parseId(list[i - 1].id)!.n > parseId(list[i].id)!.n) { list.sort((a, b) => parseId(a.id)!.n - parseId(b.id)!.n); break; }
    idx.meta.changed = Math.max(idx.meta.changed, now);
    this.writeMeta(idx);
    return fresh;
  }

  /** Every op whose counter is above `have` for its device. */
  opsSince(note: string, have: Have = {}): Op[] {
    const idx = this.notes.get(note);
    if (!idx) return [];
    const out: Op[] = [];
    for (const [device, list] of idx.ops) {
      const h = typeof have[device] === 'number' ? have[device] : 0;
      // lists are in counter order: binary search for the first op above h
      let lo = 0, hi = list.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (parseId(list[mid].id)!.n <= h) lo = mid + 1; else hi = mid; }
      for (let i = lo; i < list.length; i++) out.push(list[i]);
    }
    return out;
  }

  /** Highest counter of a device over all notes, so a device that lost its local data does not reuse ids. */
  maxCounter(device: string): number {
    let m = 0;
    for (const idx of this.notes.values()) {
      const list = idx.ops.get(device);
      if (list?.length) m = Math.max(m, parseId(list[list.length - 1].id)!.n);
    }
    return m;
  }
}

// Users and shares. data/users.json holds the users; without it there is one user, "owner", so a
// single-user install has no file and nothing changes. data/shares.json holds the shares of notes
// and folders. A note belongs to `meta.owner`, absent = "owner". See "Users and sharing" in ARCHITECTURE.md.

import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { NAME_RE, cleanFolder, type NoteMeta } from '../shared/ops.ts';

export const OWNER = 'owner';
export interface User { id: string; name: string; created: string }
export type Mode = 'read' | 'write';
export interface Share { owner: string; kind: 'note' | 'folder'; target: string; user: string; mode: Mode; created: string }
/** What a user may do with a note: own it, write (draw) in it, read it, or nothing. */
export type Access = 'own' | Mode | null;

export const ownerOf = (m: Pick<NoteMeta, 'owner'>) => m.owner ?? OWNER;

/** Does a share cover a note? A folder share covers the folder and everything below it, also notes added later. */
export function covers(s: Share, m: NoteMeta): boolean {
  if (s.owner !== ownerOf(m)) return false;
  if (s.kind === 'note') return s.target === m.id;
  const f = m.folder ?? '';
  return f === s.target || f.startsWith(s.target + '/');
}

/** The access rule: the owner owns; others need a share; a note in the trash is not shared. */
export function access(user: string, m: NoteMeta | undefined, shares: readonly Share[]): Access {
  if (!m) return null;
  if (ownerOf(m) === user) return 'own';
  if (m.deleted) return null;
  let best: Access = null;
  for (const s of shares) if (s.user === user && covers(s, m)) { if (s.mode === 'write') return 'write'; best = 'read'; }
  return best;
}
export const canWrite = (a: Access) => a === 'own' || a === 'write';

function writeJson(file: string, data: unknown) {
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file + '.tmp', JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
  renameSync(file + '.tmp', file);
}
const readJson = (file: string) => existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;

export class Users {
  private usersFile: string;
  private sharesFile: string;
  private users: User[];
  private shareList: Share[];

  constructor(dataDir: string) {
    this.usersFile = join(dataDir, 'users.json');
    this.sharesFile = join(dataDir, 'shares.json');
    this.users = (readJson(this.usersFile)?.users ?? []).filter((u: User) => NAME_RE.test(u.id));
    if (!this.users.some(u => u.id === OWNER)) this.users.unshift({ id: OWNER, name: 'Owner', created: new Date(0).toISOString() });
    this.shareList = readJson(this.sharesFile)?.shares ?? [];
  }

  list(): User[] { return this.users; }
  get(id: string): User | undefined { return this.users.find(u => u.id === id); }
  name(id: string) { return this.get(id)?.name ?? id; }
  /** More than one user: only then does the app show user names and sharing. */
  multi() { return this.users.length > 1; }
  shares(): readonly Share[] { return this.shareList; }

  private saveUsers() { writeJson(this.usersFile, { users: this.users }); }
  private saveShares() { writeJson(this.sharesFile, { shares: this.shareList }); }

  add(name: unknown): User {
    const n = cleanName(name);
    if (!n) throw new Error('name: 1 to 40 characters');
    const u = { id: 'u' + randomBytes(5).toString('hex'), name: n, created: new Date().toISOString() };
    this.users.push(u);
    this.saveUsers();
    return u;
  }

  rename(id: string, name: unknown): boolean {
    const u = this.get(id), n = cleanName(name);
    if (!u || !n) return false;
    u.name = n;
    this.saveUsers();
    return true;
  }

  /** Adds a share or changes its mode. The target must be a note id or a folder path of the owner. */
  setShare(owner: string, kind: unknown, target: unknown, user: unknown, mode: unknown): Share | null {
    if (kind !== 'note' && kind !== 'folder') return null;
    if (mode !== 'read' && mode !== 'write') return null;
    if (typeof user !== 'string' || user === owner || !this.get(user) || !this.get(owner)) return null;
    const t = kind === 'note' ? (typeof target === 'string' && NAME_RE.test(target) ? target : null) : cleanFolder(target);
    if (!t) return null;
    let s = this.shareList.find(x => x.owner === owner && x.kind === kind && x.target === t && x.user === user);
    if (s) s.mode = mode;
    else this.shareList.push(s = { owner, kind, target: t, user, mode, created: new Date().toISOString() });
    this.saveShares();
    return s;
  }

  removeShare(owner: string, kind: unknown, target: unknown, user: unknown): boolean {
    const n = this.shareList.length;
    this.shareList = this.shareList.filter(x => !(x.owner === owner && x.kind === kind && x.target === target && x.user === user));
    if (this.shareList.length === n) return false;
    this.saveShares();
    return true;
  }

  /** A folder of `owner` was renamed: its shares, and those of its subfolders, follow. */
  renameFolder(owner: string, from: string, to: string) {
    let changed = false;
    for (const s of this.shareList) {
      if (s.owner !== owner || s.kind !== 'folder') continue;
      if (s.target === from) { s.target = to; changed = true; }
      else if (s.target.startsWith(from + '/')) { s.target = to + s.target.slice(from.length); changed = true; }
    }
    if (changed) this.saveShares();
  }
}

/** A user name: trimmed, no control characters, 1 to 40 characters. */
function cleanName(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const n = v.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return n && n.length <= 40 ? n : null;
}

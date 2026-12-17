// One WebSocket per device, for sync and live sharing (see "Protocol" in ARCHITECTURE.md).
// Every message is checked against the access rule of users.ts: a device acts as its user, sees
// the user's notes and the notes shared with the user, and writes only where it may.

import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { WebSocket } from 'ws';
import { NAME_RE, cleanFolder, parseId, validOp, type NoteMeta, type Op } from '../shared/ops.ts';
import { findKey } from './keys.ts';
import type { Storage } from './storage.ts';
import { OWNER, Users, access, canWrite, ownerOf, type Access } from './users.ts';

interface Client {
  ws: WebSocket;
  device: string | null;
  user: string;
  note: string | null;
}

/** Note ids and the users who may read each, taken before a change. */
type Audience = Map<string, Set<string>>;

export class Hub {
  private clients = new Set<Client>();
  /**
   * Last view message per user and note and device (as relayed, oldest first), so a screen of that
   * user that joins follows at once. Dropped when that device leaves the note.
   */
  private lastView = new Map<string, Map<string, string>>();
  /** Per user: each device's note where its view moved, the latest last (orders the screens menu of the status dot). */
  private moved = new Map<string, Map<string, string>>();
  /** Last pins message per user and note and device (as relayed), for a screen that joins. */
  private lastPins = new Map<string, Map<string, string>>();
  /** When each device was last connected (ms); kept in data/seen.json. */
  private seen: Record<string, number> = {};
  private seenDirty = false;
  private dataDir: string;
  private store: Storage;
  readonly users: Users;
  /** Where the admin page is (env ADMIN_URL); told only to devices of the owner. */
  private adminUrl: string;

  constructor(dataDir: string, store: Storage, users = new Users(dataDir), adminUrl = '') {
    this.adminUrl = adminUrl;
    this.dataDir = dataDir;
    this.store = store;
    this.users = users;
    try { this.seen = JSON.parse(readFileSync(join(dataDir, 'seen.json'), 'utf8')); } catch { /* none yet */ }
    setInterval(() => this.saveSeen(), 60_000).unref();
  }

  attach(ws: WebSocket) {
    const c: Client = { ws, device: null, user: OWNER, note: null };
    this.clients.add(c);
    // a socket that never authenticates is dropped
    const authTimer = setTimeout(() => { if (!c.device) ws.close(4001, 'auth timeout'); }, 10_000);
    ws.on('message', (raw, isBinary) => {
      if (isBinary) return;
      let m: any;
      try { m = JSON.parse(raw.toString()); } catch { return; }
      if (!m || typeof m !== 'object') return;
      try { this.handle(c, m, raw.toString()); }
      catch (err) { console.error('message failed:', err); }
    });
    ws.on('close', () => { clearTimeout(authTimer); this.leave(c); this.clients.delete(c); if (c.device) this.markSeen(c.device); });
    ws.on('error', () => {});
  }

  // ---------- devices (for the admin page) ----------

  private markSeen(device: string) { this.seen[device] = Date.now(); this.seenDirty = true; }
  saveSeen() {
    if (!this.seenDirty) return;
    this.seenDirty = false;
    const f = join(this.dataDir, 'seen.json');
    writeFileSync(f + '.tmp', JSON.stringify(this.seen) + '\n');
    renameSync(f + '.tmp', f);
  }
  /** Last seen time of a device: now while it is connected. */
  lastSeen(device: string): number | null {
    if ([...this.clients].some(o => o.device === device)) return Date.now();
    return this.seen[device] ?? null;
  }
  /** Closes the sockets of a device whose key was revoked; its reconnect then fails. */
  kick(device: string) {
    for (const o of this.clients) if (o.device === device) { o.device = null; o.ws.close(4001, 'revoked'); }
  }

  /**
   * A device that leaves a note takes its cached view and pins with it (followers were told about
   * the pins by its own empty message). Another socket of the same device in the note keeps them.
   */
  private leave(c: Client) {
    if (!c.note || !c.device) return;
    const note = c.note, device = c.device;
    c.note = null;
    if ([...this.clients].some(o => o !== c && o.device === device && o.note === note && o.user === c.user)) return;
    const k = this.key(c, note);
    for (const cache of [this.lastView, this.lastPins]) {
      const by = cache.get(k);
      if (by?.delete(device) && !by.size) cache.delete(k);
    }
  }
  private key(c: Client, note: string) { return c.user + '/' + note; }

  // ---------- access ----------

  private access(user: string, note: string | NoteMeta | undefined): Access {
    return access(user, typeof note === 'string' ? this.store.meta(note) : note, this.users.shares());
  }
  /** The meta as a user sees it: with the share's mode and the owner's name when it is not theirs; null if hidden. */
  private seenBy(user: string, m: NoteMeta): NoteMeta | null {
    const a = this.access(user, m);
    if (!a) return null;
    return a === 'own' ? m : { ...m, access: a, ownerName: this.users.name(ownerOf(m)) };
  }
  private connectedUsers() { return new Set([...this.clients].filter(o => o.device).map(o => o.user)); }
  /** Who may read each of the notes now (only users with a connected device count). */
  private audience(ids: string[]): Audience {
    const users = this.connectedUsers(), out: Audience = new Map();
    for (const id of ids) out.set(id, new Set([...users].filter(u => this.access(u, id))));
    return out;
  }
  /**
   * Sends changed metas to every device that may read them; a device whose user could read a
   * note before (`before`) but not now gets it as `gone`, so it drops its copy.
   */
  private publish(metas: NoteMeta[], before?: Audience, except?: Client) {
    for (const o of this.clients) {
      if (!o.device || o === except) continue;
      const notes: NoteMeta[] = [], gone: string[] = [];
      for (const m of metas) {
        const v = this.seenBy(o.user, m);
        if (v) notes.push(v); else if (before?.get(m.id)?.has(o.user)) gone.push(m.id);
      }
      if (notes.length) this.send(o, { t: 'notes', notes });
      if (gone.length) this.send(o, { t: 'gone', notes: gone });
    }
  }
  private sendFolders(user: string) {
    const msg = JSON.stringify({ t: 'folders', folders: this.store.folders(user) });
    for (const o of this.clients) if (o.device && o.user === user) this.send(o, msg);
  }
  /** Shares changed (`fn` changes them): every device gets the shared notes it sees now and loses the others. */
  changeShares<T>(fn: () => T): T {
    const shared = (u: string) => new Set(this.store.list().filter(m => { const a = this.access(u, m); return a && a !== 'own'; }).map(m => m.id));
    const users = this.connectedUsers(), before = new Map([...users].map(u => [u, shared(u)]));
    const out = fn();
    for (const u of users) {
      const now = shared(u), was = before.get(u)!;
      const notes = [...now].map(id => this.seenBy(u, this.store.meta(id)!)!), gone = [...was].filter(id => !now.has(id));
      for (const o of this.clients) {
        if (!o.device || o.user !== u) continue;
        if (notes.length) this.send(o, { t: 'notes', notes });
        if (gone.length) this.send(o, { t: 'gone', notes: gone });
        if (o.note && gone.includes(o.note)) this.leave(o);
      }
    }
    return out;
  }

  /** Removes notes that have been in the trash long enough and tells their owner's devices. */
  purgeOld(now = Date.now()) {
    const owners = new Map(this.store.list().map(m => [m.id, ownerOf(m)]));
    const gone = this.store.purgeOld(now);
    if (gone.length) {
      console.log('removed from the trash:', gone.join(' '));
      for (const o of this.clients) {
        const mine = gone.filter(id => owners.get(id) === o.user);
        if (o.device && mine.length) this.send(o, { t: 'gone', notes: mine });
      }
    }
    return gone;
  }

  private send(c: Client, m: unknown) {
    if (c.ws.readyState === c.ws.OPEN) c.ws.send(typeof m === 'string' ? m : JSON.stringify(m));
  }

  /** The other devices in a note's live room that may read it (of the same user only, if `sameUser`). */
  private room(note: string, except: Client, sameUser = false) {
    const meta = this.store.meta(note);   // a note not stored yet is the sender's own
    return [...this.clients].filter(o => o !== except && o.device && o.note === note &&
      (sameUser || !meta ? o.user === except.user : !!this.access(o.user, meta)));
  }

  /** The users a note or folder of `owner` can be shared with, and its shares. */
  private sharesMsg(owner: string, kind: string, target: string) {
    return {
      t: 'shares', kind, target,
      users: this.users.list().filter(u => u.id !== owner).map(u => ({ id: u.id, name: u.name })),
      shares: this.users.shares().filter(s => s.owner === owner && s.kind === kind && s.target === target).map(s => ({ user: s.user, mode: s.mode })),
    };
  }

  private handle(c: Client, m: any, raw: string) {
    if (m.t === 'ping') return this.send(c, { t: 'pong', at: m.at });
    if (!c.device) {
      const k = m.t === 'auth' ? findKey(this.dataDir, m.key) : null;
      const user = k?.user ?? OWNER;
      if (!k || !this.users.get(user)) { this.send(c, { t: 'auth', ok: false }); c.ws.close(4001, 'bad key'); return; }
      c.device = k.name; c.user = user;
      this.markSeen(k.name);
      return this.send(c, { t: 'auth', ok: true, device: k.name, next: this.store.maxCounter(k.name),
        user: { id: user, name: this.users.name(user), ...(user === OWNER && this.adminUrl && { admin: this.adminUrl }) }, users: this.users.list().length });
    }
    const device = c.device, user = c.user;
    switch (m.t) {
      case 'list':
        this.send(c, { t: 'folders', folders: this.store.folders(user) });
        return this.send(c, { t: 'notes', notes: this.store.list().map(n => this.seenBy(user, n)).filter(Boolean), full: true });
      case 'folder': {
        const from = cleanFolder(m.path);
        if (!from) return this.send(c, { t: 'folderAck', ok: false, act: m.act, path: m.path });
        const inside = this.store.list().filter(n => ownerOf(n) === user && n.folder && (n.folder === from || n.folder.startsWith(from + '/')));
        const before = this.audience(inside.map(n => n.id));
        let ok = false, moved: NoteMeta[] = [];
        if (m.act === 'add') ok = this.store.addFolder(m.path, user);
        else if (m.act === 'del' && m.all === true) { const r = this.store.deleteFolderAll(m.path, Date.now(), user); ok = !!r; moved = r ?? []; }
        else if (m.act === 'del') ok = this.store.deleteFolder(m.path, user);
        else if (m.act === 'rename') {
          const r = this.store.renameFolder(m.path, m.to, Date.now(), user);
          ok = !!r; moved = r ?? [];
          if (r) this.changeShares(() => this.users.renameFolder(user, from, cleanFolder(m.to)!));
        }
        this.send(c, { t: 'folderAck', ok, act: m.act, path: m.path });
        if (!ok) return;
        if (moved.length) this.publish(moved, before);
        this.sendFolders(user);
        return;
      }
      case 'purge': {
        // "Delete forever" of a note in the trash, by its owner
        if (typeof m.note !== 'string' || this.access(user, m.note) !== 'own') return;
        const before = this.audience([m.note]);
        if (!this.store.purge(m.note)) return;
        for (const o of this.clients) if (o.device && before.get(m.note)?.has(o.user)) this.send(o, { t: 'gone', notes: [m.note] });
        return;
      }
      case 'meta': {
        if (typeof m.note !== 'string' || !NAME_RE.test(m.note)) return;
        const old = this.store.meta(m.note);
        // only the owner changes a note's meta; a new note belongs to the user who makes it
        if (old && this.access(user, old) !== 'own') return this.send(c, { t: 'metaDenied', note: m.note });
        const before = old ? this.audience([m.note]) : undefined;
        const folders = this.store.folders(user).join('\n');
        const meta = this.store.setMeta(m.note, { title: m.title, deleted: m.deleted, folder: m.folder, pages: m.pages, bg: m.bg, bgGap: m.bgGap, bgW: m.bgW, pageNums: m.pageNums },
          Date.now(), user);
        if (this.store.folders(user).join('\n') !== folders) this.sendFolders(user);
        this.publish([meta], before);
        return;
      }
      case 'open': {
        if (typeof m.note !== 'string' || !NAME_RE.test(m.note)) return;
        if (c.note !== m.note) this.leave(c);
        // a note that is not there yet is the device's own new note
        if (this.store.meta(m.note) && !this.access(user, m.note)) return this.send(c, { t: 'ops', note: m.note, ops: [] });
        c.note = m.note;
        const have = m.have && typeof m.have === 'object' ? m.have : {};
        this.send(c, { t: 'ops', note: m.note, ops: this.store.opsSince(m.note, have) });
        // the views and pins of the user's other devices in the note, latest view last (that one is
        // followed); not the device's own, so a screen reopening a note does not jump to its old view
        const k = this.key(c, m.note);
        for (const [d, raw] of this.lastView.get(k) ?? []) if (d !== device) this.send(c, raw);
        for (const [d, raw] of this.lastPins.get(k) ?? []) if (d !== device) this.send(c, raw);
        return;
      }
      case 'close':
        this.leave(c);
        return;
      case 'devices': {
        // the user's other connected devices and the note each has open (the screens menu of the status dot)
        const mv = [...this.moved.get(user) ?? []].map(([d]) => d).reverse();   // moved last first
        const list = new Map<string, { device: string; note: string | null; title?: string }>();
        for (const o of this.clients) {
          if (!o.device || o.device === device || o.user !== user) continue;
          const e = list.get(o.device) ?? { device: o.device, note: null };
          if (o.note && this.access(user, o.note) && (!e.note || this.moved.get(user)?.get(o.device) === o.note)) e.note = o.note;
          list.set(o.device, e);
        }
        const out = [...list.values()].sort((x, y) => (mv.indexOf(x.device) + 1 || 1e9) - (mv.indexOf(y.device) + 1 || 1e9));
        for (const e of out) if (e.note) e.title = this.store.meta(e.note)?.title ?? '';
        return this.send(c, { t: 'devices', list: out });
      }
      case 'show': {
        // this screen asks another device of the same user to open a note it may read, and follow this screen;
        // always answered: ok, or why not (`device`: that screen is not connected, `note`: not on the server yet or not readable)
        const ack = (ok: boolean, reason?: string) => this.send(c, { t: 'shown', ok, ...(reason && { reason }) });
        if (typeof m.device !== 'string' || typeof m.note !== 'string' || !NAME_RE.test(m.note)) return ack(false, 'note');
        if (!this.access(user, m.note)) return ack(false, 'note');
        const to = [...this.clients].filter(o => o.device === m.device && o.device !== device && o.user === user);
        if (!to.length) return ack(false, 'device');
        for (const o of to) this.send(o, { t: 'go', note: m.note });
        return ack(true);
      }
      case 'ops': {
        if (typeof m.note !== 'string' || !NAME_RE.test(m.note) || !Array.isArray(m.ops)) return;
        const ok: Op[] = [];
        for (const raw of m.ops) {
          const op = validOp(raw);
          // a device may only write ops under its own name
          if (op && parseId(op.id)!.device === device) ok.push(op);
        }
        if (this.store.meta(m.note) && !canWrite(this.access(user, m.note))) {
          // refused: the device drops them from its outbox
          return this.send(c, { t: 'ack', note: m.note, ids: [], denied: ok.map(op => op.id) });
        }
        const fresh = this.store.append(m.note, device, ok, Date.now(), user);
        // ack everything valid, also ops stored before (a resend after a lost ack)
        this.send(c, { t: 'ack', note: m.note, ids: ok.map(op => op.id) });
        if (fresh.length) {
          const msg = JSON.stringify({ t: 'ops', note: m.note, ops: fresh });
          for (const o of this.room(m.note, c)) this.send(o, msg);
          this.publish([this.store.meta(m.note)!], undefined, c);
        }
        return;
      }
      case 'live': {
        if (typeof m.note !== 'string' || c.note !== m.note || !m.m || typeof m.m !== 'object') return;
        const a = this.access(user, m.note);
        if (!a && this.store.meta(m.note)) return;
        // view and pins messages get the sender's device, so a follower knows whose pins to show;
        // they go to the user's own devices only (Follow is between one user's devices)
        if (m.m.t === 'v' || m.m.t === 'n') {
          const out = JSON.stringify({ ...m, m: { ...m.m, d: device } }), k = this.key(c, m.note);
          if (m.m.t === 'v') {
            const mv = this.moved.get(user) ?? new Map<string, string>();
            mv.delete(device); mv.set(device, m.note);
            this.moved.set(user, mv);
            const by = this.lastView.get(k) ?? new Map<string, string>();
            by.delete(device); by.set(device, out);   // the latest last
            this.lastView.set(k, by);
          }
          if (m.m.t === 'n') {
            const by = this.lastPins.get(k) ?? new Map<string, string>();
            if (Array.isArray(m.m.pins) && m.m.pins.length) by.set(device, out); else by.delete(device);
            if (by.size) this.lastPins.set(k, by); else this.lastPins.delete(k);
          }
          for (const o of this.room(m.note, c, true)) this.send(o, out);
          return;
        }
        // strokes being drawn and the laser: only from a device that may write
        if (a && !canWrite(a)) return;
        for (const o of this.room(m.note, c)) this.send(o, raw);
        return;
      }
      case 'shares':
      case 'share': {
        const kind = m.kind, target = kind === 'folder' ? cleanFolder(m.target) : m.target;
        const mine = kind === 'note' ? typeof target === 'string' && this.access(user, target) === 'own' : kind === 'folder' && !!target;
        if (!mine || !this.users.multi()) return this.send(c, { t: 'shares', kind, target: m.target, users: [], shares: [], ok: false });
        if (m.t === 'share') this.changeShares(() => m.act === 'del'
          ? this.users.removeShare(user, kind, target, m.user)
          : this.users.setShare(user, kind, target, m.user, m.mode));
        return this.send(c, this.sharesMsg(user, kind, target!));
      }
    }
  }
}

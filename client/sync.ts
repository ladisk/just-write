// The one WebSocket to the server: auth, notes list, outbox, the open note, live messages.
// Everything written goes to IndexedDB first; the socket only carries it when it can.

import { makeId, type Have, type LiveMsg, type NoteMeta, type Op } from '../shared/ops.ts';
import * as db from './db.ts';

export type Status = 'offline' | 'pending' | 'synced';

export interface SyncHandlers {
  notes(metas: NoteMeta[]): void;
  folders(list: string[]): void;
  /** Notes removed for good. */
  gone(ids: string[]): void;
  ops(note: string, ops: Op[]): void;
  live(note: string, m: LiveMsg): void;
  status(s: Status): void;
  /** Another screen of this user asks this one to open a note and follow it. */
  go(note: string): void;
  badKey(): void;
}

const KEY = 'jw-key', DEVICE = 'jw-device', COUNTER = 'jw-counter', FOLDERS = 'jw-folders';

/** Folders as last heard from the server. */
export const knownFolders = (): string[] => { try { return JSON.parse(localStorage.getItem(FOLDERS) ?? '[]'); } catch { return []; } };

export const getKey = () => localStorage.getItem(KEY);
export const setKey = (k: string) => localStorage.setItem(KEY, k);
export const getDevice = () => localStorage.getItem(DEVICE);
/** This device's user, as the server said: id, name, the admin page address (owner only) and the number of users (n > 1: names and sharing show). */
export const me = (): { id: string; name: string; n: number; admin?: string } => {
  try { const u = JSON.parse(localStorage.getItem('jw-user')!); if (u) return u; } catch { /* the default */ }
  return { id: 'owner', name: '', n: 1 };
};
let readOnly = false;
/** A note shared read-only is open: no op can be made (the server refuses them too). */
export const setReadOnly = (v: boolean) => { readOnly = v; };

/** Next op id. localStorage is synchronous and shared by tabs, so two tabs do not reuse a counter. */
export function nextId(): string | null {
  const device = getDevice();
  if (!device || readOnly) return null;
  const n = (Number(localStorage.getItem(COUNTER)) || 0) + 1;
  localStorage.setItem(COUNTER, String(n));
  return makeId(device, n);
}
/** Raises the op counter; also called with counters of ops from other devices, so a later change
 * gets a higher counter than every change seen before it (needed where the last change wins). */
export const raiseCounter = (n: number) => {
  if (n > (Number(localStorage.getItem(COUNTER)) || 0)) localStorage.setItem(COUNTER, String(n));
};

export class Sync {
  private ws: WebSocket | null = null;
  private authed = false;
  private retry = 0;
  private retryTimer = 0;
  private lastPong = 0;
  private inFlight = new Set<string>();
  private flushing: Promise<void> = Promise.resolve();
  private queue: Promise<void> = Promise.resolve();
  private openNote: { note: string; have: () => Have } | null = null;
  private status: Status = 'offline';
  private pulls = new Map<string, () => void>();
  private folderWaits: { act: string; path: string; res: (ok: boolean) => void }[] = [];
  private waits = new Map<string, (m: any) => void>();
  private h: SyncHandlers;

  constructor(h: SyncHandlers) {
    this.h = h;
    // the IndexedDB counter survives a cleared localStorage
    db.getCounter().then(raiseCounter);
    addEventListener('online', () => { this.retry = 0; this.connect(); });
    addEventListener('offline', () => this.ws?.close());
    // iPad Safari keeps dead sockets after sleep; a missing pong closes them
    setInterval(() => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      if (performance.now() - this.lastPong > 15_000) { this.ws.close(); return; }
      this.send({ t: 'ping', at: performance.now() });
    }, 5_000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden && !this.ws) { this.retry = 0; this.connect(); } });
  }

  get connected() { return this.authed; }

  connect() {
    clearTimeout(this.retryTimer);
    if (this.ws || !getKey()) return;
    if (!navigator.onLine) return;   // the 'online' event calls connect again
    const url = new URL('api/ws', location.href);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.hash = '';
    const ws = this.ws = new WebSocket(url);
    ws.onopen = () => { this.lastPong = performance.now(); ws.send(JSON.stringify({ t: 'auth', key: getKey() })); };
    ws.onmessage = ev => {
      const m = JSON.parse(ev.data);
      if (m.t === 'live') { this.h.live(m.note, m.m); return; }   // never wait behind storage
      if (m.t === 'pong') { this.lastPong = performance.now(); return; }
      this.queue = this.queue.then(() => this.receive(m)).catch(err => console.error('receive failed', err));
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null; this.authed = false; this.inFlight.clear();
      this.setStatus('offline');
      const delay = Math.min(30_000, 1000 * 2 ** this.retry++) * (0.75 + Math.random() * 0.5);
      this.retryTimer = window.setTimeout(() => this.connect(), delay);
    };
  }

  private send(m: unknown) {
    if (this.ws?.readyState === WebSocket.OPEN) { this.ws.send(JSON.stringify(m)); return true; }
    return false;
  }

  private async receive(m: any) {
    switch (m.t) {
      case 'auth':
        if (!m.ok) { localStorage.removeItem(KEY); this.h.badKey(); this.ws?.close(); return; }
        this.authed = true; this.retry = 0;
        localStorage.setItem(DEVICE, m.device);
        if (m.user) localStorage.setItem('jw-user', JSON.stringify({ ...m.user, n: m.users }));
        raiseCounter(m.next ?? 0);
        this.send({ t: 'list' });
        if (this.openNote) this.send({ t: 'open', note: this.openNote.note, have: this.openNote.have() });
        await this.flush();
        break;
      case 'folders':
        localStorage.setItem(FOLDERS, JSON.stringify(m.folders));
        this.h.folders(m.folders);
        break;
      case 'folderAck': {
        const i = this.folderWaits.findIndex(w => w.act === m.act && w.path === m.path);
        if (i >= 0) this.folderWaits.splice(i, 1)[0].res(!!m.ok);
        break;
      }
      case 'notes': {
        const pending = await db.pendingMeta();
        // a local change not yet confirmed wins over the server's older meta
        const metas: NoteMeta[] = m.notes.map((n: NoteMeta) => {
          const p = pending.get(n.id);
          if (!p) return n;
          const out: any = { ...n };
          for (const k of db.META_FIELDS) if (p[k] !== undefined) { if (p[k] === null || p[k] === false) delete out[k]; else out[k] = p[k]; }
          // a pending delete keeps the server's time, or the time it was made here
          if (p.deleted === true) out.deleted = typeof n.deleted === 'number' ? n.deleted : p.at ?? Date.now();
          return out;
        });
        await db.putNotes(metas);
        await db.settleMeta(m.notes);
        // the full list: shared notes that are no longer shared go
        const ids = new Set(metas.map(n => n.id)), drop = m.full ? (await db.getNotes()).filter(n => n.access && !ids.has(n.id)).map(n => n.id) : [];
        if (drop.length) { await db.removeNotes(drop); this.h.gone(drop); }
        this.h.notes(metas);
        this.updateStatus();
        break;
      }
      case 'metaDenied':
        // only the owner changes a shared note's meta: drop the change and take the server's again
        await db.removeNotes([], [m.note]);
        this.send({ t: 'list' });
        break;
      case 'gone':
        await db.removeNotes(m.notes);
        this.h.gone(m.notes);
        break;
      case 'ops':
        raiseCounter(m.ops.reduce((a: number, o: Op) => Math.max(a, Number(o.id.split(':').pop()) || 0), 0));
        this.h.ops(m.note, m.ops);
        await db.saveRemoteOps(m.note, m.ops);
        this.pulls.get(m.note)?.();
        break;
      case 'ack': {
        // refused ops (a note that is read-only here) leave the outbox too
        const ids = [...m.ids, ...(m.denied ?? [])];
        for (const id of ids) this.inFlight.delete(id);
        await db.ackOps(m.note, ids);
        this.updateStatus();
        break;
      }
      case 'go':
        if (typeof m.note === 'string') this.h.go(m.note);
        break;
      default:
        this.waits.get(m.t)?.(m);
    }
  }

  /** Sends pending meta changes and ops, in counter order. */
  flush(): Promise<void> {
    this.flushing = this.flushing.then(async () => {
      if (!this.authed) return this.updateStatus();
      for (const mc of await db.metaOutbox()) this.send({ t: 'meta', ...mc });
      const rows = (await db.outbox()).filter(r => !this.inFlight.has(r.op.id));
      rows.sort((a, b) => Number(a.op.id.split(':').pop()) - Number(b.op.id.split(':').pop()));
      const byNote = new Map<string, Op[]>();
      for (const r of rows) { let l = byNote.get(r.note); if (!l) byNote.set(r.note, l = []); l.push(r.op); }
      for (const [note, ops] of byNote)
        for (let i = 0; i < ops.length; i += 500) {
          const chunk = ops.slice(i, i + 500);
          if (!this.send({ t: 'ops', note, ops: chunk })) return;
          for (const op of chunk) this.inFlight.add(op.id);
        }
      await this.updateStatus();
    }).catch(err => console.error('flush failed', err));
    return this.flushing;
  }

  async updateStatus() {
    if (!this.authed) return this.setStatus('offline');
    this.setStatus((await db.outboxCount()) || this.inFlight.size ? 'pending' : 'synced');
  }
  private setStatus(s: Status) { if (s !== this.status) { this.status = s; this.h.status(s); } }
  get currentStatus() { return this.status; }

  async saveOp(note: string, op: Op) {
    await db.saveLocalOp(note, op, Number(op.id.split(':').pop()));
    this.setStatus(this.authed ? 'pending' : 'offline');
    await this.flush();
  }

  /** Folder changes need the server (it moves the notes inside); false when offline or refused. */
  folderOp(act: 'add' | 'del' | 'rename', path: string, to?: string, all?: boolean): Promise<boolean> {
    if (!this.authed || !this.send({ t: 'folder', act, path, to, ...(all && { all }) })) return Promise.resolve(false);
    return new Promise(res => {
      this.folderWaits.push({ act, path, res });
      setTimeout(() => { const i = this.folderWaits.findIndex(w => w.res === res); if (i >= 0) { this.folderWaits.splice(i, 1); res(false); } }, 10_000);
    });
  }

  /** Deletes a note in the trash for good; needs the server, false when offline. */
  purge(note: string): boolean {
    return this.authed && this.send({ t: 'purge', note });
  }

  async saveMeta(change: db.MetaChange) {
    await db.queueMeta(change);
    await this.flush();
  }

  /** Joins the live room of a note and asks for ops this device does not have. */
  open(note: string, have: () => Have) {
    this.openNote = { note, have };
    if (this.authed) this.send({ t: 'open', note, have: have() });
  }
  /** Fetches the ops of a note that this device lacks, without opening it; false when offline or no answer in 8 s. */
  pull(note: string, have: Have): Promise<boolean> {
    if (!this.authed || !this.send({ t: 'open', note, have })) return Promise.resolve(false);
    return new Promise(res => {
      const end = (ok: boolean) => { clearTimeout(timer); this.pulls.delete(note); this.send({ t: 'close' }); res(ok); };
      const timer = setTimeout(end, 8000, false);
      this.pulls.set(note, () => end(true));
    });
  }
  /** Sends a request and waits for the answer of type `t`; null when offline or no answer in `ms` (8 s). */
  ask(m: unknown, t: string, ms = 8000): Promise<any> {
    if (!this.authed || !this.send(m)) return Promise.resolve(null);
    return new Promise(res => {
      const end = (v: any) => { clearTimeout(timer); this.waits.delete(t); res(v); };
      const timer = setTimeout(end, ms, null);
      this.waits.set(t, end);
    });
  }
  /** Asks another screen of this user to open a note and follow this one. The note's pending meta and ops go first
   * (the same socket keeps the order), so the server knows the note. Returns the server's `shown` answer, null if none. */
  async show(device: string, note: string): Promise<{ ok: boolean; reason?: string } | null> {
    await this.flush();
    return this.ask({ t: 'show', device, note }, 'shown', 3000);
  }
  /** Asks for the open note again: the server sends the latest views of the other screens in it. */
  reopen() {
    if (this.openNote && this.authed) this.send({ t: 'open', note: this.openNote.note, have: this.openNote.have() });
  }
  close() {
    if (this.openNote && this.authed) this.send({ t: 'close' });
    this.openNote = null;
  }
  live(note: string, m: LiveMsg) {
    if (this.authed && this.openNote?.note === note) this.send({ t: 'live', note, m });
  }
}

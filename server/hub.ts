// One WebSocket per device, for sync and live sharing (see "Protocol" in ARCHITECTURE.md).

import type { WebSocket } from 'ws';
import { NAME_RE, parseId, validOp, type NoteMeta, type Op } from '../shared/ops.ts';
import { checkKey } from './keys.ts';
import type { Storage } from './storage.ts';

interface Client {
  ws: WebSocket;
  device: string | null;
  note: string | null;
}

export class Hub {
  private clients = new Set<Client>();
  /** Last view message per note, so a screen that joins can follow at once. */
  private lastView = new Map<string, { device: string; raw: string }>();
  /** Last pins message per note and device (as relayed), for a screen that joins. */
  private lastPins = new Map<string, Map<string, string>>();
  private dataDir: string;
  private store: Storage;

  constructor(dataDir: string, store: Storage) {
    this.dataDir = dataDir;
    this.store = store;
  }

  attach(ws: WebSocket) {
    const c: Client = { ws, device: null, note: null };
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
    ws.on('close', () => { clearTimeout(authTimer); this.dropPins(c); this.clients.delete(c); });
    ws.on('error', () => {});
  }

  /** A device that leaves a note takes its pins with it (followers were told by its own empty message). */
  private dropPins(c: Client) {
    if (!c.note || !c.device) return;
    const by = this.lastPins.get(c.note);
    if (by?.delete(c.device) && !by.size) this.lastPins.delete(c.note);
  }

  /** Removes notes that have been in the trash long enough and tells every device. */
  purgeOld(now = Date.now()) {
    const gone = this.store.purgeOld(now);
    if (gone.length) { console.log('removed from the trash:', gone.join(' ')); this.broadcastGone(gone); }
    return gone;
  }

  private broadcastGone(notes: string[]) {
    const msg = JSON.stringify({ t: 'gone', notes });
    for (const o of this.clients) if (o.device) this.send(o, msg);
  }

  private send(c: Client, m: unknown) {
    if (c.ws.readyState === c.ws.OPEN) c.ws.send(typeof m === 'string' ? m : JSON.stringify(m));
  }

  private room(note: string, except: Client) {
    return [...this.clients].filter(o => o !== except && o.device && o.note === note);
  }

  private handle(c: Client, m: any, raw: string) {
    if (m.t === 'ping') return this.send(c, { t: 'pong', at: m.at });
    if (!c.device) {
      const device = m.t === 'auth' ? checkKey(this.dataDir, m.key) : null;
      if (!device) { this.send(c, { t: 'auth', ok: false }); c.ws.close(4001, 'bad key'); return; }
      c.device = device;
      return this.send(c, { t: 'auth', ok: true, device, next: this.store.maxCounter(device) });
    }
    switch (m.t) {
      case 'list':
        this.send(c, { t: 'folders', folders: this.store.folders() });
        return this.send(c, { t: 'notes', notes: this.store.list() });
      case 'folder': {
        let ok = false, moved: NoteMeta[] = [];
        if (m.act === 'add') ok = this.store.addFolder(m.path);
        else if (m.act === 'del' && m.all === true) { const r = this.store.deleteFolderAll(m.path); ok = !!r; moved = r ?? []; }
        else if (m.act === 'del') ok = this.store.deleteFolder(m.path);
        else if (m.act === 'rename') { const r = this.store.renameFolder(m.path, m.to); ok = !!r; moved = r ?? []; }
        this.send(c, { t: 'folderAck', ok, act: m.act, path: m.path });
        if (!ok) return;
        const msg = JSON.stringify({ t: 'folders', folders: this.store.folders() });
        const notes = moved.length ? JSON.stringify({ t: 'notes', notes: moved }) : null;
        for (const o of this.clients) if (o.device) { if (notes) this.send(o, notes); this.send(o, msg); }
        return;
      }
      case 'purge': {
        // "Delete forever" of a note in the trash
        if (typeof m.note !== 'string' || !this.store.purge(m.note)) return;
        return this.broadcastGone([m.note]);
      }
      case 'meta': {
        if (typeof m.note !== 'string' || !NAME_RE.test(m.note)) return;
        const before = this.store.folders().join('\n');
        const meta = this.store.setMeta(m.note, { title: m.title, deleted: m.deleted, folder: m.folder, pages: m.pages, bg: m.bg, bgGap: m.bgGap, bgW: m.bgW });
        if (this.store.folders().join('\n') !== before) {
          const fm = JSON.stringify({ t: 'folders', folders: this.store.folders() });
          for (const o of this.clients) if (o.device) this.send(o, fm);
        }
        const msg = JSON.stringify({ t: 'notes', notes: [meta] });
        for (const o of this.clients) if (o.device) this.send(o, msg);
        return;
      }
      case 'open': {
        if (typeof m.note !== 'string' || !NAME_RE.test(m.note)) return;
        c.note = m.note;
        const have = m.have && typeof m.have === 'object' ? m.have : {};
        this.send(c, { t: 'ops', note: m.note, ops: this.store.opsSince(m.note, have) });
        // a screen reopening a note should not jump to its own old view
        const v = this.lastView.get(m.note);
        if (v && v.device !== c.device) {
          this.send(c, v.raw);
          const pins = this.lastPins.get(m.note)?.get(v.device);
          if (pins) this.send(c, pins);
        }
        return;
      }
      case 'close':
        this.dropPins(c);
        c.note = null;
        return;
      case 'ops': {
        if (typeof m.note !== 'string' || !NAME_RE.test(m.note) || !Array.isArray(m.ops)) return;
        const ok: Op[] = [];
        for (const raw of m.ops) {
          const op = validOp(raw);
          // a device may only write ops under its own name
          if (op && parseId(op.id)!.device === c.device) ok.push(op);
        }
        const fresh = this.store.append(m.note, c.device, ok);
        // ack everything valid, also ops stored before (a resend after a lost ack)
        this.send(c, { t: 'ack', note: m.note, ids: ok.map(op => op.id) });
        if (fresh.length) {
          const msg = JSON.stringify({ t: 'ops', note: m.note, ops: fresh });
          for (const o of this.room(m.note, c)) this.send(o, msg);
          const meta = JSON.stringify({ t: 'notes', notes: [this.store.meta(m.note)] });
          for (const o of this.clients) if (o.device && o !== c) this.send(o, meta);
        }
        return;
      }
      case 'live': {
        if (typeof m.note !== 'string' || c.note !== m.note || !m.m || typeof m.m !== 'object') return;
        // view and pins messages get the sender's device, so a follower knows whose pins to show
        let out = raw;
        if (m.m.t === 'v' || m.m.t === 'n') out = JSON.stringify({ ...m, m: { ...m.m, d: c.device } });
        if (m.m.t === 'v') this.lastView.set(m.note, { device: c.device, raw: out });
        if (m.m.t === 'n') {
          const by = this.lastPins.get(m.note) ?? new Map<string, string>();
          if (Array.isArray(m.m.pins) && m.m.pins.length) by.set(c.device, out); else by.delete(c.device);
          if (by.size) this.lastPins.set(m.note, by); else this.lastPins.delete(m.note);
        }
        for (const o of this.room(m.note, c)) this.send(o, out);
        return;
      }
    }
  }
}

// Notes on disk: data/notes/<note>/note.json and ops/<device>.jsonl (append only).
// Each note is loaded into memory on first use, so `open` answers without disk reads.

import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { NAME_RE, parseId, validOp, type Have, type NoteMeta, type Op } from '../shared/ops.ts';

interface NoteIndex {
  meta: NoteMeta;
  /** Ops per device, in counter order. */
  ops: Map<string, Op[]>;
  ids: Set<string>;
}

export class Storage {
  private notes = new Map<string, NoteIndex>();
  private root: string;

  constructor(dataDir: string) {
    this.root = join(dataDir, 'notes');
    mkdirSync(this.root, { recursive: true });
    for (const name of readdirSync(this.root)) if (NAME_RE.test(name)) this.load(name);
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

  /** Creates the note if needed and applies the given fields. */
  setMeta(note: string, fields: { title?: unknown; deleted?: unknown }, now = Date.now()): NoteMeta {
    if (!NAME_RE.test(note)) throw new Error('bad note id');
    let idx = this.notes.get(note);
    if (!idx) {
      idx = { meta: { id: note, title: 'Untitled', created: now, changed: now }, ops: new Map(), ids: new Set() };
      this.notes.set(note, idx);
    }
    if (typeof fields.title === 'string') idx.meta.title = fields.title.slice(0, 200);
    if (typeof fields.deleted === 'boolean') idx.meta.deleted = fields.deleted;
    idx.meta.changed = Math.max(idx.meta.changed, now);
    this.writeMeta(idx);
    return idx.meta;
  }

  /** Appends new ops of one device; returns those that were not stored before. */
  append(note: string, device: string, ops: Op[], now = Date.now()): Op[] {
    if (!NAME_RE.test(note) || !NAME_RE.test(device)) throw new Error('bad name');
    const idx = this.notes.get(note) ?? (this.setMeta(note, {}, now), this.notes.get(note)!);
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

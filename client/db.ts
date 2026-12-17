// Local storage in IndexedDB: note metas, ops per note, the outbox of unsent ops and meta changes,
// small values (the op counter), and asset files with their upload queue (used by assets.ts).

import type { BgKind, NoteMeta, Op, PageKind } from '../shared/ops.ts';

export interface MetaChange {
  note: string; title?: string; deleted?: boolean; folder?: string; pages?: PageKind; bg?: BgKind;
  /** When `deleted` was set here (ms), shown in the trash until the server's time arrives. */
  at?: number;
  /** null = back to the default */
  bgGap?: number | null; bgW?: number | null;
  pageNums?: boolean;
}
export const META_FIELDS = ['title', 'deleted', 'folder', 'pages', 'bg', 'bgGap', 'bgW', 'pageNums'] as const;
/** The value of a meta field as the server keeps it, for comparing with a pending change. */
export const metaValue = (m: NoteMeta, k: typeof META_FIELDS[number]) =>
  k === 'deleted' || k === 'pageNums' ? !!m[k] : k === 'folder' ? m.folder ?? '' : k === 'bgGap' || k === 'bgW' ? m[k] ?? null : m[k];
interface OpRow { note: string; id: string; op: Op }

let dbp: Promise<IDBDatabase> | null = null;

export function db(): Promise<IDBDatabase> {
  return dbp ??= new Promise((res, rej) => {
    const r = indexedDB.open('just-write', 2);
    r.onupgradeneeded = e => {
      const d = r.result;
      if (e.oldVersion < 1) {
        d.createObjectStore('notes', { keyPath: 'id' });
        d.createObjectStore('ops', { keyPath: ['note', 'id'] });
        d.createObjectStore('outbox', { keyPath: ['note', 'id'] });
        d.createObjectStore('metaOut', { keyPath: 'note' });
        d.createObjectStore('kv');
      }
      if (e.oldVersion < 2) {
        // asset files by sha256: { sha, type, bytes: ArrayBuffer }; uploads not yet done: { note, sha }
        d.createObjectStore('assets', { keyPath: 'sha' });
        d.createObjectStore('assetOut', { keyPath: ['note', 'sha'] });
      }
    };
    // another tab with an older version open: it closes, so the upgrade can go on
    r.onblocked = () => console.warn('IndexedDB upgrade waits for another tab');
    r.onsuccess = () => {
      // a newer version of the app opens the database: let it upgrade
      r.result.onversionchange = () => { r.result.close(); dbp = null; };
      res(r.result);
    };
    r.onerror = () => rej(r.error);
  });
}

export const req = <T>(r: IDBRequest<T>) => new Promise<T>((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
export const done = (tx: IDBTransaction) => new Promise<void>((res, rej) => { tx.oncomplete = () => res(); tx.onerror = tx.onabort = () => rej(tx.error); });
const noteRange = (note: string) => IDBKeyRange.bound([note], [note, []]);

async function tx(stores: string[], mode: IDBTransactionMode = 'readonly') {
  return (await db()).transaction(stores, mode);
}

export async function getNotes(): Promise<NoteMeta[]> {
  return req((await tx(['notes'])).objectStore('notes').getAll());
}

export async function getNote(id: string): Promise<NoteMeta | undefined> {
  return req((await tx(['notes'])).objectStore('notes').get(id));
}

export async function putNotes(metas: NoteMeta[]) {
  const t = await tx(['notes'], 'readwrite');
  for (const m of metas) t.objectStore('notes').put(m);
  return done(t);
}

/** Removes notes for good (deleted forever, or removed from the trash by the server); `metaOnly` drops only their pending meta change. */
export async function removeNotes(ids: string[], metaOnly: string[] = []) {
  const t = await tx(['notes', 'ops', 'outbox', 'metaOut', 'assetOut'], 'readwrite');
  for (const id of metaOnly) t.objectStore('metaOut').delete(id);
  for (const id of ids) {
    t.objectStore('assetOut').delete(noteRange(id));
    t.objectStore('notes').delete(id);
    t.objectStore('metaOut').delete(id);
    t.objectStore('ops').delete(noteRange(id));
    t.objectStore('outbox').delete(noteRange(id));
  }
  return done(t);
}

export async function loadOps(note: string): Promise<Op[]> {
  const rows: OpRow[] = await req((await tx(['ops'])).objectStore('ops').getAll(noteRange(note)));
  return rows.map(r => r.op);
}

/** Saves an op made on this device together with its outbox entry and the counter. */
export async function saveLocalOp(note: string, op: Op, counter: number) {
  const t = await tx(['ops', 'outbox', 'kv', 'notes'], 'readwrite');
  t.objectStore('ops').put({ note, id: op.id, op });
  t.objectStore('outbox').put({ note, id: op.id, op });
  const kv = t.objectStore('kv');
  const old = await req(kv.get('counter'));
  if (!(typeof old === 'number' && old >= counter)) kv.put(counter, 'counter');
  const ns = t.objectStore('notes'), meta: NoteMeta | undefined = await req(ns.get(note));
  if (meta) ns.put({ ...meta, changed: Date.now() });
  return done(t);
}

export async function saveRemoteOps(note: string, ops: Op[]) {
  const t = await tx(['ops'], 'readwrite');
  const s = t.objectStore('ops');
  for (const op of ops) s.put({ note, id: op.id, op });
  return done(t);
}

export async function outbox(): Promise<{ note: string; op: Op }[]> {
  return req((await tx(['outbox'])).objectStore('outbox').getAll());
}

export async function outboxCount(): Promise<number> {
  const t = await tx(['outbox', 'metaOut']);
  const [a, b] = await Promise.all([req(t.objectStore('outbox').count()), req(t.objectStore('metaOut').count())]);
  return a + b;
}

export async function ackOps(note: string, ids: string[]) {
  const t = await tx(['outbox'], 'readwrite');
  for (const id of ids) t.objectStore('outbox').delete([note, id]);
  return done(t);
}

export async function queueMeta(change: MetaChange) {
  const t = await tx(['metaOut'], 'readwrite');
  const s = t.objectStore('metaOut');
  const old: MetaChange | undefined = await req(s.get(change.note));
  s.put({ ...old, ...change });
  return done(t);
}

export async function metaOutbox(): Promise<MetaChange[]> {
  return req((await tx(['metaOut'])).objectStore('metaOut').getAll());
}

/** Drops a pending meta change once the server's meta shows it. */
export async function settleMeta(metas: NoteMeta[]) {
  const t = await tx(['metaOut'], 'readwrite');
  const s = t.objectStore('metaOut');
  for (const m of metas) {
    const p: MetaChange | undefined = await req(s.get(m.id));
    if (p && META_FIELDS.every(k => p[k] === undefined || p[k] === metaValue(m, k)))
      s.delete(m.id);
  }
  return done(t);
}

export async function pendingMeta(): Promise<Map<string, MetaChange>> {
  return new Map((await metaOutbox()).map(m => [m.note, m]));
}

export async function getCounter(): Promise<number> {
  const v = await req((await tx(['kv'])).objectStore('kv').get('counter'));
  return typeof v === 'number' ? v : 0;
}

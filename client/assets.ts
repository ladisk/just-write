// Asset files (images) on this device: kept in IndexedDB by sha256, uploaded to the server over
// HTTP (api/assets/<note>/<sha>) from a queue that survives offline use, and fetched from the
// server when an `img` op names a file this device does not have. Asset bytes are never sent live.

import { db, done, req } from './db.ts';
import { getKey } from './sync.ts';

export interface AssetRow { sha: string; type: string; bytes: ArrayBuffer }

const url = (note: string, sha: string) => new URL(`api/assets/${encodeURIComponent(note)}/${sha}`, location.href).href;
const auth = () => ({ Authorization: 'Bearer ' + (getKey() ?? '') });
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));

export async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(d, b => b.toString(16).padStart(2, '0')).join('');
}

export async function getLocal(sha: string): Promise<AssetRow | undefined> {
  return req((await db()).transaction(['assets']).objectStore('assets').get(sha));
}

/** Keeps a file on this device and queues its upload to note `note`; returns its sha256. */
export async function store(note: string, bytes: ArrayBuffer, type: string): Promise<string> {
  const sha = await sha256Hex(bytes);
  const t = (await db()).transaction(['assets', 'assetOut'], 'readwrite');
  t.objectStore('assets').put({ sha, type, bytes });
  t.objectStore('assetOut').put({ note, sha });
  await done(t);
  flushUploads();
  return sha;
}

/** Queues uploads of files this device has to another note (pasted or copied images), so each note keeps its files. */
export async function adopt(note: string, shas: string[]) {
  const t = (await db()).transaction(['assets', 'assetOut'], 'readwrite');
  for (const sha of new Set(shas)) {
    if (await req(t.objectStore('assets').count(sha))) t.objectStore('assetOut').put({ note, sha });
  }
  await done(t);
  flushUploads();
}

let flushing = false, retryTimer = 0, retryDelay = 2000;
/** Sends the queued uploads; on a failure it tries again later (2 s, doubling up to a minute). */
export async function flushUploads(): Promise<void> {
  if (flushing || !getKey()) return;
  flushing = true; clearTimeout(retryTimer);
  let failed = false;
  try {
    const rows: { note: string; sha: string }[] = await req((await db()).transaction(['assetOut']).objectStore('assetOut').getAll());
    for (const row of rows) {
      const local = await getLocal(row.sha);
      let drop = !local;
      if (local) {
        if (!navigator.onLine) { failed = true; break; }
        let r: Response;
        try { r = await fetch(url(row.note, row.sha), { method: 'PUT', headers: { ...auth(), 'Content-Type': local.type }, body: local.bytes }); }
        catch { failed = true; break; }
        if (r.ok) drop = true;
        // refused for good (wrong hash, type or size): do not try again
        else if (r.status === 400 || r.status === 413 || r.status === 415) { console.warn('asset refused:', r.status, row.sha); drop = true; }
        else failed = true;   // no such note yet, key, server: later
      }
      if (drop) {
        const t = (await db()).transaction(['assetOut'], 'readwrite');
        t.objectStore('assetOut').delete([row.note, row.sha]);
        await done(t);
      }
    }
  } catch (e) { console.warn('asset upload:', e); failed = true; }
  finally { flushing = false; }
  if (failed) { retryTimer = window.setTimeout(flushUploads, retryDelay); retryDelay = Math.min(60_000, retryDelay * 2); }
  else retryDelay = 2000;
}
addEventListener('online', () => { retryDelay = 2000; flushUploads(); });

/**
 * The file of an asset: from this device, or fetched from the server and kept. A file that is not
 * on the server yet (its upload comes after the op) is asked for again, less often each time,
 * while `alive()` holds; null once it no longer does.
 */
export async function fetchAsset(note: string, sha: string, alive: () => boolean): Promise<AssetRow | null> {
  let delay = 2000;
  while (alive()) {
    const local = await getLocal(sha);
    if (local) return local;
    try {
      const r = await fetch(url(note, sha), { headers: auth() });
      if (r.ok) {
        const row: AssetRow = { sha, type: (r.headers.get('content-type') ?? '').split(';')[0], bytes: await r.arrayBuffer() };
        const t = (await db()).transaction(['assets'], 'readwrite');
        t.objectStore('assets').put(row);
        await done(t);
        return row;
      }
    } catch { /* offline */ }
    await wait(delay);
    delay = Math.min(60_000, delay * 2);
  }
  return null;
}

/** Decodes an image file; very large images are scaled down to save memory. */
export async function decode(row: AssetRow): Promise<ImageBitmap | null> {
  if (!row.type.startsWith('image/')) return null;
  const bm = await createImageBitmap(new Blob([row.bytes], { type: row.type }));
  const MAX = 2400, k = MAX / Math.max(bm.width, bm.height);
  if (k >= 1) return bm;
  try {
    const small = await createImageBitmap(bm, { resizeWidth: Math.round(bm.width * k), resizeHeight: Math.round(bm.height * k), resizeQuality: 'high' });
    bm.close();
    return small;
  } catch { return bm; }
}

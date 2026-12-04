// Asset files (images, PDFs) over HTTP: `PUT|GET|HEAD api/assets/<note>/<sha256>` with the device
// key in `Authorization: Bearer <key>`. Files live at data/notes/<note>/assets/<sha256>, named by
// the lowercase hex sha256 of their bytes. Assets never go through the WebSocket: an `img` op names
// the asset, and a device that needs the file fetches it here.

import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, openSync, readSync, closeSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { NAME_RE, SHA_RE } from '../shared/ops.ts';
import { findKey } from './keys.ts';
import type { Storage } from './storage.ts';
import { OWNER, Users, access, canWrite } from './users.ts';

export const MAX_ASSET = 10 * 1024 * 1024;
const TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf'] as const;

/** Content type from the first bytes of a file; null if it is none of the allowed kinds. */
export function sniff(b: Uint8Array): string | null {
  const at = (i: number, ...v: number[]) => v.every((x, k) => b[i + k] === x);
  if (at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return 'image/webp';
  if (at(0, 0x47, 0x49, 0x46, 0x38)) return 'image/gif';
  if (at(0, 0x25, 0x50, 0x44, 0x46)) return 'application/pdf';
  return null;
}

function head(file: string): Uint8Array {
  const fd = openSync(file, 'r'), b = new Uint8Array(16);
  try { readSync(fd, b, 0, 16, 0); } finally { closeSync(fd); }
  return b;
}

/**
 * The file of an asset: in the note's folder, or else in the folder of another note the user may
 * read (an image pasted from another note).
 */
function findAsset(dataDir: string, note: string, sha: string, readable: (n: string) => boolean): string | null {
  const own = join(dataDir, 'notes', note, 'assets', sha);
  if (existsSync(own)) return own;
  const root = join(dataDir, 'notes');
  for (const n of existsSync(root) ? readdirSync(root) : []) {
    const f = join(root, n, 'assets', sha);
    if (NAME_RE.test(n) && readable(n) && existsSync(f)) return f;
  }
  return null;
}

const send = (res: ServerResponse, code: number, text = '') =>
  res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }).end(text);

/**
 * Handles a request whose app path starts with /api/assets/. `path` is the path inside the app.
 */
export function handleAssets(req: IncomingMessage, res: ServerResponse, path: string, dataDir: string, store: Storage,
  users: Users = new Users(dataDir)) {
  const m = /^\/api\/assets\/([^/]+)\/([^/]+)$/.exec(path);
  if (!m || !NAME_RE.test(m[1]) || !SHA_RE.test(m[2])) return send(res, 404, 'not found');
  const [, note, sha] = m;
  const auth = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
  const entry = auth ? findKey(dataDir, auth[1]) : null;
  if (!entry) return send(res, 401, 'bad key');
  const user = entry.user ?? OWNER;
  const may = (n: string) => access(user, store.meta(n), users.shares());

  if (req.method === 'GET' || req.method === 'HEAD') {
    // a note the user may not read answers as a missing one, so its existence is not told
    if (!may(note)) return send(res, 404, 'not found');
    const f = findAsset(dataDir, note, sha, n => !!may(n));
    if (!f) return send(res, 404, 'not found');
    res.writeHead(200, {
      'Content-Type': sniff(head(f)) ?? 'application/octet-stream', 'Content-Length': statSync(f).size,
      'Cache-Control': 'private, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff',
    });
    if (req.method === 'HEAD') { res.end(); return; }
    createReadStream(f).pipe(res);
    return;
  }

  if (req.method !== 'PUT') return send(res, 405, 'method not allowed');
  // the note must exist (its meta comes over the WebSocket; a device retries an early upload)
  const a = may(note);
  if (!store.meta(note) || !a) { req.resume(); return send(res, 404, 'no such note'); }
  if (!canWrite(a)) { req.resume(); return send(res, 403, 'read only'); }
  const type = (req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  if (!(TYPES as readonly string[]).includes(type)) return send(res, 415, 'type not allowed');
  const len = Number(req.headers['content-length']);
  if (len > MAX_ASSET) { req.resume(); return send(res, 413, 'too large'); }
  const dir = join(dataDir, 'notes', note, 'assets'), file = join(dir, sha);
  const chunks: Buffer[] = [];
  let size = 0, over = false;
  req.on('data', (c: Buffer) => {
    size += c.length;
    if (size > MAX_ASSET) { over = true; chunks.length = 0; return; }
    if (!over) chunks.push(c);
  });
  req.on('end', () => {
    if (over) return send(res, 413, 'too large');
    const body = Buffer.concat(chunks);
    if (createHash('sha256').update(body).digest('hex') !== sha) return send(res, 400, 'sha256 does not match');
    if (sniff(body) !== type) return send(res, 415, 'content does not match its type');
    if (existsSync(file)) return send(res, 204);
    mkdirSync(dir, { recursive: true });
    writeFileSync(file + '.tmp', body);
    renameSync(file + '.tmp', file);
    send(res, 201);
  });
  req.on('error', () => send(res, 400));
}

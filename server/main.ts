// HTTP server: the built web app from dist/, asset files at api/assets/, pairing at api/pair, the maths
// solver at api/math (math.ts) and the WebSocket at api/ws. Works both behind a proxy that keeps the
// BASE_PATH prefix and one that strips it.
// The admin page has its own listener on 127.0.0.1:ADMIN_PORT (admin.ts); the public one never serves it.

import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { handleAdmin } from './admin.ts';
import { handleAssets } from './assets.ts';
import { Hub } from './hub.ts';
import { handleMath } from './math.ts';
import { Limiter, handlePair } from './pairing.ts';
import { Storage } from './storage.ts';
import { Users } from './users.ts';

const PORT = Number(process.env.PORT ?? 8791);
const HOST = process.env.HOST ?? '127.0.0.1';
const DATA_DIR = resolve(process.env.DATA_DIR ?? './data');
const BASE_PATH = (process.env.BASE_PATH ?? '').replace(/\/+$/, '');
const ADMIN_PORT = Number(process.env.ADMIN_PORT ?? 8792);
const ADMIN_URL = /^https?:\/\//.test(process.env.ADMIN_URL ?? '') ? process.env.ADMIN_URL! : '';
const PUBLIC_URL = (process.env.PUBLIC_URL ?? `http://localhost:${PORT}${BASE_PATH}/`).replace(/\/*$/, '/');
const DIST = resolve(process.env.DIST_DIR ?? join(fileURLToPath(import.meta.url), '../../dist'));

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8',
};

/** Path inside the app, with the prefix removed if the proxy kept it; null means "redirect to add a slash". */
function appPath(url: string): string | null {
  const path = decodeURIComponent(url.split('?')[0]);
  if (!BASE_PATH) return path;
  if (path === BASE_PATH) return null;
  if (path.startsWith(BASE_PATH + '/')) return path.slice(BASE_PATH.length);
  return path;
}

function serveStatic(req: IncomingMessage, res: ServerResponse) {
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return; }
  let path: string | null;
  try { path = appPath(req.url ?? '/'); } catch { res.writeHead(400).end(); return; }
  if (path === null) {
    res.writeHead(301, { Location: BASE_PATH + '/' + (req.url ?? '').slice(BASE_PATH.length) }).end();
    return;
  }
  if (path.endsWith('/')) path += 'index.html';
  const file = normalize(join(DIST, path));
  if (!file.startsWith(DIST + sep) || !existsSync(file) || !statSync(file).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain' }).end('not found');
    return;
  }
  // hashed build files never change; everything else must be revalidated so updates arrive
  const immutable = path.startsWith('/assets/');
  res.writeHead(200, {
    'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream',
    'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
    'X-Content-Type-Options': 'nosniff',
  });
  if (req.method === 'HEAD') { res.end(); return; }
  createReadStream(file).pipe(res);
}

const store = new Storage(DATA_DIR);
const users = new Users(DATA_DIR);
const hub = new Hub(DATA_DIR, store, users, ADMIN_URL);
const limiter = new Limiter();
// the trash is emptied of notes older than 30 days at start and once a day
hub.purgeOld();
setInterval(() => hub.purgeOld(), 86_400_000).unref();
const server = createServer((req, res) => {
  let path: string | null = null;
  try { path = appPath(req.url ?? '/'); } catch { /* bad encoding: serveStatic answers */ }
  if (path?.startsWith('/api/assets/')) handleAssets(req, res, path, DATA_DIR, store, users);
  else if (path === '/api/math') handleMath(req, res, DATA_DIR).catch(() => { if (!res.headersSent) res.writeHead(500).end(); });
  else if (path === '/api/pair') handlePair(req, res, DATA_DIR, users, limiter).catch(() => { if (!res.headersSent) res.writeHead(500).end(); });
  // the admin page is never served here, also if dist/ had such a folder
  else if (path !== null && (path === '/admin' || path.startsWith('/admin/') || path.startsWith('/api/')))
    res.writeHead(404, { 'Content-Type': 'text/plain' }).end('not found');
  else serveStatic(req, res);
});
const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 * 1024, perMessageDeflate: false });

server.on('upgrade', (req, socket, head) => {
  let path: string | null = null;
  try { path = appPath(req.url ?? ''); } catch { /* bad encoding */ }
  if (path !== '/api/ws') { socket.destroy(); return; }
  wss.handleUpgrade(req, socket, head, ws => hub.attach(ws));
});

server.listen(PORT, HOST, () => {
  console.log(`just-write on http://${HOST}:${PORT}${BASE_PATH}/  data ${DATA_DIR}`);
});

// the admin page: its own listener, always on 127.0.0.1 (ADMIN_PORT=0 turns it off)
const admin = createServer((req, res) => {
  handleAdmin(req, res, { dataDir: DATA_DIR, store, hub, publicUrl: PUBLIC_URL })
    .catch(err => { console.error('admin request failed:', err); if (!res.headersSent) res.writeHead(500).end(); });
});
admin.on('error', err => console.error(`admin page not started on 127.0.0.1:${ADMIN_PORT}: ${(err as Error).message}`));
if (ADMIN_PORT) admin.listen(ADMIN_PORT, '127.0.0.1', () => console.log(`admin page on http://127.0.0.1:${ADMIN_PORT}/admin/`));

for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => { server.close(); admin.close(); process.exit(0); });

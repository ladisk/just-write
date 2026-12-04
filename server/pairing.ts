// Pairing: the admin page makes a one-time code (8 characters, shown as XXXX-XXXX, valid 10 minutes),
// and a new device sends it to POST api/pair with a device name; the answer is a new device key.
// data/pairing.json keeps only the sha256 of each open code, its user and its expiry, so a code made
// by `scripts/pair.ts` works in the running server too. Codes and keys are never logged.

import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { createKey } from './keys.ts';
import type { Users } from './users.ts';

/** 30 symbols, without the look-alikes O, I, L and U (0 and 1 too): 30^8 = 6.6e11 codes. */
export const ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
export const CODE_LEN = 8;
export const CODE_MS = 10 * 60_000;

interface Pending { sha256: string; user: string; expires: number }

const hash = (code: string) => createHash('sha256').update(code).digest('hex');
const file = (dataDir: string) => join(dataDir, 'pairing.json');

function readPending(dataDir: string, now: number): Pending[] {
  const f = file(dataDir);
  if (!existsSync(f)) return [];
  try { return (JSON.parse(readFileSync(f, 'utf8')).codes ?? []).filter((p: Pending) => p.expires > now); }
  catch { return []; }
}
function writePending(dataDir: string, codes: Pending[]) {
  const f = file(dataDir);
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(f + '.tmp', JSON.stringify({ codes }) + '\n', { mode: 0o600 });
  renameSync(f + '.tmp', f);
}

/** The code as typed, in its plain form (8 symbols of the alphabet), or null. Case, spaces and dashes do not matter. */
export function normalizeCode(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > 40) return null;
  const c = v.toUpperCase().replace(/[\s-]/g, '');
  return c.length === CODE_LEN && [...c].every(ch => ALPHABET.includes(ch)) ? c : null;
}
export const showCode = (c: string) => c.slice(0, 4) + '-' + c.slice(4);

/** Makes a new code for a user; returns it as XXXX-XXXX with its expiry time. */
export function newCode(dataDir: string, user: string, now = Date.now()): { code: string; expires: number } {
  let c = '';
  for (let i = 0; i < CODE_LEN; i++) c += ALPHABET[randomInt(ALPHABET.length)];
  const expires = now + CODE_MS;
  writePending(dataDir, [...readPending(dataDir, now), { sha256: hash(c), user, expires }]);
  return { code: showCode(c), expires };
}

/** Uses a code: its user, or null if it is wrong, expired or used. A code works once. */
export function redeem(dataDir: string, code: unknown, now = Date.now()): string | null {
  const c = normalizeCode(code);
  const codes = readPending(dataDir, now);
  if (!c) return null;
  // every open code is compared in constant time, so the time tells nothing about the stored hashes
  const h = Buffer.from(hash(c), 'hex');
  let i = -1;
  codes.forEach((p, k) => { const b = Buffer.from(p.sha256, 'hex'); if (b.length === h.length && timingSafeEqual(b, h)) i = k; });
  if (i < 0) return null;
  const [p] = codes.splice(i, 1);
  writePending(dataDir, codes);
  return p.user;
}

/**
 * Rate limits for pairing: at most `perIp` attempts per IP in the window, and once more than
 * `free` attempts failed in the window (from any IP), attempts run one at a time, each after a wait
 * that grows with the failures (0.5 s per failure, at most 10 s), with at most 20 waiting.
 */
export class Limiter {
  private hits = new Map<string, number[]>();
  private fails: number[] = [];
  private chain: Promise<unknown> = Promise.resolve();
  private waiting = 0;
  perIp = 10;
  windowMs = CODE_MS;
  free = 20;
  sleep = (ms: number) => new Promise(res => setTimeout(res, ms));

  /** Counts an attempt of an IP; false when the IP has used up its attempts. */
  allow(ip: string, now = Date.now()): boolean {
    const from = now - this.windowMs;
    if (this.hits.size > 10_000) for (const [k, v] of this.hits) if (v[v.length - 1] <= from) this.hits.delete(k);
    const list = (this.hits.get(ip) ?? []).filter(t => t > from);
    if (list.length >= this.perIp) { this.hits.set(ip, list); return false; }
    list.push(now);
    this.hits.set(ip, list);
    return true;
  }
  fail(now = Date.now()) { this.fails.push(now); }
  /** The wait before the next attempt, from the failures in the window. */
  delay(now = Date.now()): number {
    const from = now - this.windowMs;
    while (this.fails.length && this.fails[0] <= from) this.fails.shift();
    return Math.min(10_000, Math.max(0, this.fails.length - this.free) * 500);
  }
  /** Runs an attempt, after the global wait if there is one; null if too many wait already. */
  run<T>(fn: () => T): Promise<T> | null {
    if (!this.delay()) return Promise.resolve(fn());
    if (this.waiting >= 20) return null;
    this.waiting++;
    const p = this.chain.then(() => this.sleep(this.delay())).then(fn).finally(() => { this.waiting--; });
    this.chain = p.catch(() => {});
    return p;
  }
}

/**
 * The client's IP. Behind a proxy on this machine (Tailscale Funnel), the last X-Forwarded-For entry
 * is the one the proxy added; an entry a client sends itself comes before it.
 */
export function clientIp(req: IncomingMessage): string {
  const addr = req.socket.remoteAddress ?? '';
  const local = addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
  const xff = req.headers['x-forwarded-for'];
  if (local && typeof xff === 'string' && xff.trim()) return xff.split(',').pop()!.trim();
  return addr;
}

/** A device id from the name the user typed: "iPad Safari" gives ipad-safari-k3f9. */
export function deviceId(name: string): string {
  const base = name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'device';
  let tail = '';
  for (let i = 0; i < 4; i++) tail += 'abcdefghijkmnpqrstuvwxyz23456789'[randomInt(32)];
  return `${base}-${tail}`;
}

const json = (res: ServerResponse, code: number, body: unknown) =>
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(body));

/** Reads a small JSON body; null if it is too large or not JSON. */
export function readJsonBody(req: IncomingMessage, max = 4096): Promise<any> {
  return new Promise(res => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => { size += c.length; if (size <= max) chunks.push(c); });
    req.on('end', () => {
      if (size > max) return res(null);
      try { res(JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null')); } catch { res(null); }
    });
    req.on('error', () => res(null));
  });
}

/** POST api/pair {code, name} → {deviceKey, device, user: {id, name}}. */
export async function handlePair(req: IncomingMessage, res: ServerResponse, dataDir: string, users: Users, limiter: Limiter) {
  if (req.method !== 'POST') return json(res, 405, { error: 'method not allowed' });
  if (!limiter.allow(clientIp(req))) { req.resume(); return json(res, 429, { error: 'Too many attempts. Wait 10 minutes.' }); }
  const body = await readJsonBody(req, 1024);
  const name = typeof body?.name === 'string' ? body.name.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 40) : '';
  const done = limiter.run(() => {
    const user = redeem(dataDir, body?.code);
    if (!user || !users.get(user)) { limiter.fail(); return null; }
    const label = name || 'Device', device = deviceId(label);
    return { deviceKey: createKey(dataDir, device, { user, label }), device, user: { id: user, name: users.name(user) } };
  });
  if (!done) return json(res, 429, { error: 'Too many attempts. Try again later.' });
  const out = await done;
  if (!out) return json(res, 400, { error: 'Wrong or expired code.' });
  json(res, 200, out);
}

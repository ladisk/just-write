// Device keys: data/keys.json holds a name and the sha256 of each key, never the key itself.
// `name` is the device id (it is in op ids and file names); `label` is the name shown on the admin
// page; `user` is the user the device belongs to (absent = "owner").

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { NAME_RE } from '../shared/ops.ts';

export interface KeyEntry { name: string; sha256: string; created: string; user?: string; label?: string }

const hash = (key: string) => createHash('sha256').update(key).digest('hex');
const keysFile = (dataDir: string) => join(dataDir, 'keys.json');

export function readKeys(dataDir: string): KeyEntry[] {
  const f = keysFile(dataDir);
  if (!existsSync(f)) return [];
  return JSON.parse(readFileSync(f, 'utf8')).keys ?? [];
}

function writeKeys(dataDir: string, keys: KeyEntry[]) {
  const f = keysFile(dataDir);
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f + '.tmp', JSON.stringify({ keys }, null, 2) + '\n', { mode: 0o600 });
  renameSync(f + '.tmp', f);
}

/** Makes a new 256-bit key for a device name; returns the key (shown once). */
export function createKey(dataDir: string, name: string, opts: { user?: string; label?: string } = {}): string {
  if (!NAME_RE.test(name)) throw new Error('device name: use letters, digits, - and _ (max 64)');
  const keys = readKeys(dataDir).filter(k => k.name !== name);   // a new key replaces the old one
  const key = randomBytes(32).toString('base64url');
  keys.push({ name, sha256: hash(key), created: new Date().toISOString(),
    ...(opts.user && opts.user !== 'owner' && { user: opts.user }), ...(opts.label && { label: opts.label }) });
  writeKeys(dataDir, keys);
  return key;
}

/** The entry of a key, or null. Reads the file each time so new and revoked keys count at once. */
export function findKey(dataDir: string, key: unknown): KeyEntry | null {
  if (typeof key !== 'string' || key.length < 16 || key.length > 200) return null;
  const h = Buffer.from(hash(key), 'hex');
  let found: KeyEntry | null = null;
  // every entry is compared, in constant time, so the time does not tell which one matched
  for (const k of readKeys(dataDir)) {
    const kh = Buffer.from(k.sha256, 'hex');
    if (kh.length === h.length && timingSafeEqual(kh, h)) found = k;
  }
  return found;
}

/** Device name for a key, or null. */
export const checkKey = (dataDir: string, key: unknown): string | null => findKey(dataDir, key)?.name ?? null;

/** Removes a device's key; it stops working at once. */
export function revokeKey(dataDir: string, name: string): boolean {
  const keys = readKeys(dataDir), left = keys.filter(k => k.name !== name);
  if (left.length === keys.length) return false;
  writeKeys(dataDir, left);
  return true;
}

/** Sets the name shown for a device (its id stays, it is in its op ids). */
export function setLabel(dataDir: string, name: string, label: string): boolean {
  const keys = readKeys(dataDir), k = keys.find(x => x.name === name);
  if (!k) return false;
  k.label = label;
  writeKeys(dataDir, keys);
  return true;
}

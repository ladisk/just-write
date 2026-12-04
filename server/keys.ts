// Device keys: data/keys.json holds a name and the sha256 of each key, never the key itself.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { NAME_RE } from '../shared/ops.ts';

export interface KeyEntry { name: string; sha256: string; created: string }

const hash = (key: string) => createHash('sha256').update(key).digest('hex');
const keysFile = (dataDir: string) => join(dataDir, 'keys.json');

export function readKeys(dataDir: string): KeyEntry[] {
  const f = keysFile(dataDir);
  if (!existsSync(f)) return [];
  return JSON.parse(readFileSync(f, 'utf8')).keys ?? [];
}

/** Makes a new 256-bit key for a device name; returns the key (shown once). */
export function createKey(dataDir: string, name: string): string {
  if (!NAME_RE.test(name)) throw new Error('device name: use letters, digits, - and _ (max 64)');
  const keys = readKeys(dataDir).filter(k => k.name !== name);   // a new key replaces the old one
  const key = randomBytes(32).toString('base64url');
  keys.push({ name, sha256: hash(key), created: new Date().toISOString() });
  const f = keysFile(dataDir);
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f + '.tmp', JSON.stringify({ keys }, null, 2) + '\n', { mode: 0o600 });
  renameSync(f + '.tmp', f);
  return key;
}

/** Device name for a key, or null. Reads the file each time so new keys work without a restart. */
export function checkKey(dataDir: string, key: unknown): string | null {
  if (typeof key !== 'string' || key.length < 16 || key.length > 200) return null;
  const h = Buffer.from(hash(key), 'hex');
  for (const k of readKeys(dataDir)) {
    const kh = Buffer.from(k.sha256, 'hex');
    if (kh.length === h.length && timingSafeEqual(kh, h)) return k.name;
  }
  return null;
}

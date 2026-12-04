// npm run key -- <device name>: makes a device key and prints its setup link.

import { resolve } from 'node:path';
import { createKey } from '../server/keys.ts';

const name = process.argv[2];
if (!name) {
  console.error('usage: npm run key -- <device name>');
  process.exit(1);
}
const dataDir = resolve(process.env.DATA_DIR ?? './data');
const base = (process.env.PUBLIC_URL ?? `http://localhost:${process.env.PORT ?? 8791}/`).replace(/\/*$/, '/');
try {
  const key = createKey(dataDir, name);
  console.log(`${base}#key=${key}`);
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}

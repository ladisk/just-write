// npm run pair -- [user id]: prints a one-time pairing code (valid 10 minutes) and its link.
// The running server reads the code from DATA_DIR/pairing.json.

import { resolve } from 'node:path';
import { newCode } from '../server/pairing.ts';
import { Users } from '../server/users.ts';

const dataDir = resolve(process.env.DATA_DIR ?? './data');
const user = process.argv[2] ?? 'owner';
const users = new Users(dataDir);
if (!users.get(user)) {
  console.error(`no such user: ${user}. Users: ${users.list().map(u => `${u.id} (${u.name})`).join(', ')}`);
  process.exit(1);
}
const base = (process.env.PUBLIC_URL ?? `http://localhost:${process.env.PORT ?? 8791}/`).replace(/\/*$/, '/');
const { code } = newCode(dataDir, user);
console.log(code);
console.log(`${base}#pair=${code}`);

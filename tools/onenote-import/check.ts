// Checks a generated ops file with the app's own op validation: npx tsx tools/onenote-import/check.ts FILE.jsonl
import { readFileSync } from 'node:fs';
import { validOp } from '../../shared/ops.ts';

const lines = readFileSync(process.argv[2], 'utf8').trim().split('\n');
const bad = lines.filter(l => !validOp(JSON.parse(l)));
console.log(`ops ${lines.length}, invalid ${bad.length}`, bad[0]?.slice(0, 200) ?? '');
process.exit(bad.length ? 1 : 0);

// Imports Saber notes (.sbn2) into the just-write data directory.
//
//   DATA_DIR=./data npm run import-saber -- <saber dir> [--replace]
//
// Each Saber file becomes note "saber-<hash of its relative path>", so a second run finds the
// same notes. An existing note is skipped; with --replace, a note whose Saber file changed is
// deleted and imported again (ops of other devices on it are lost). Run it while the server is
// stopped: the server reads notes only at start.
//
// Output per note, in <DATA_DIR>/notes/<note>/:
//   note.json              meta with folder, pages, bg
//   ops/saber.jsonl        one `add` op per stroke, device "saber"
//   assets/<sha256>        image and PDF files, raw bytes
//   saber-backgrounds.json images and PDF pages to place on pages (no op type for them yet)
//   saber-source.json      source path and file hash, to detect changes on a second run

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeId, validOp, type NoteMeta, type Op } from '../shared/ops.ts';
import { convertSaber, type Converted } from './saber/convert.ts';

export const DEVICE = 'saber';

export interface ImportMeta extends NoteMeta { folder: string; pages: 'a4' | 'infinite'; bg: Converted['bg'] }

export interface ImportResult {
  path: string;
  note: string;
  status: 'imported' | 'replaced' | 'unchanged' | 'changed-skipped' | 'error';
  error?: string;
  converted?: Converted;
}

/** Note id from the path relative to the Saber root: stable across runs and machines. */
export const noteId = (rel: string) =>
  'saber-' + createHash('sha256').update(rel.normalize('NFC')).digest('hex').slice(0, 24);

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const f = join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(f));
    else if (e.isFile() && e.name.endsWith('.sbn2')) out.push(f);
  }
  return out.sort();
}

function writeJson(f: string, v: unknown) {
  writeFileSync(f + '.tmp', JSON.stringify(v, null, 2) + '\n');
  renameSync(f + '.tmp', f);
}

export function importFile(saberRoot: string, file: string, dataDir: string, replace = false): ImportResult {
  const rel = relative(saberRoot, file).split(sep).join('/');
  const note = noteId(rel);
  const dir = join(dataDir, 'notes', note);
  const bytes = readFileSync(file);
  const hash = createHash('sha256').update(bytes).digest('hex');
  let replaced = false;
  if (existsSync(join(dir, 'note.json'))) {
    let old: any = null;
    try { old = JSON.parse(readFileSync(join(dir, 'saber-source.json'), 'utf8')); } catch { /* not ours or torn */ }
    if (old?.sha256 === hash) return { path: rel, note, status: 'unchanged' };
    if (!replace) return { path: rel, note, status: 'changed-skipped' };
    rmSync(dir, { recursive: true, force: true });
    replaced = true;
  }

  let c: Converted;
  try {
    c = convertSaber(bytes, i => {
      const f = `${file}.${i}`;
      return existsSync(f) ? readFileSync(f) : null;
    });
  } catch (e) {
    return { path: rel, note, status: 'error', error: (e as Error).message };
  }

  const ops: Op[] = [];
  c.strokes.forEach((stroke, i) => {
    const op = validOp({ id: makeId(DEVICE, i + 1), t: 'add', stroke });
    if (!op) throw new Error(`${rel}: stroke ${i} is not a valid op`);
    ops.push(op);
  });

  const parts = rel.split('/');
  const st = statSync(file);
  const changed = Math.round(st.mtimeMs);
  const created = Math.round(st.birthtimeMs > 0 ? Math.min(st.birthtimeMs, st.mtimeMs) : st.mtimeMs);
  const meta: ImportMeta = {
    id: note,
    title: parts[parts.length - 1].replace(/\.sbn2$/, '').slice(0, 200),
    created, changed,
    folder: parts.slice(0, -1).join('/'),
    pages: parts[parts.length - 1] === '_whiteboard.sbn2' ? 'infinite' : 'a4',
    bg: c.bg,
  };

  mkdirSync(join(dir, 'ops'), { recursive: true });
  if (c.assets.length) mkdirSync(join(dir, 'assets'), { recursive: true });
  for (const a of c.assets) {
    const f = join(dir, 'assets', a.sha256);
    if (!existsSync(f)) writeFileSync(f, a.bytes);
  }
  writeFileSync(join(dir, 'ops', DEVICE + '.jsonl'), ops.map(op => JSON.stringify(op) + '\n').join(''));
  writeJson(join(dir, 'saber-backgrounds.json'), c.placements);
  writeJson(join(dir, 'saber-source.json'), { path: rel, sha256: hash, imported: Date.now() });
  writeJson(join(dir, 'note.json'), meta); // last: a note without note.json is ignored by the server
  return { path: rel, note, status: replaced ? 'replaced' : 'imported', converted: c };
}

function main(argv: string[]) {
  const args = argv.filter(a => !a.startsWith('--'));
  const replace = argv.includes('--replace');
  if (args.length !== 1) {
    console.error('usage: DATA_DIR=./data npm run import-saber -- <saber dir> [--replace]');
    process.exit(2);
  }
  const root = args[0];
  const dataDir = process.env.DATA_DIR || './data';
  const rows: string[][] = [['note', 'pages', 'strokes', 'assets', 'status / not converted']];
  for (const f of walk(root)) {
    const r = importFile(root, f, dataDir, replace);
    const c = r.converted, p = c?.report;
    const notes: string[] = [r.status];
    if (r.error) notes.push(r.error);
    if (p) {
      if (p.oddSizes.length) notes.push(`page size ${[...new Set(p.oddSizes)].join(', ')}`);
      if (p.textPages) notes.push(`typed text on ${p.textPages} page(s) dropped`);
      if (p.dotted) notes.push(`${p.dotted} dotted drawn solid`);
      if (p.arrowheads) notes.push(`${p.arrowheads} arrows as outlines`);
      if (p.shapes) notes.push(`${p.shapes} shapes as lines`);
      if (p.pressure) notes.push(`${p.pressure} pressure dropped`);
      if (p.alphaDropped) notes.push(`${p.alphaDropped} pen alpha dropped`);
      if (p.emptyStrokes) notes.push(`${p.emptyStrokes} empty skipped`);
      if (p.pointsOffPage) notes.push(`${p.pointsOffPage} points off page`);
      if (p.missingAssets.length) notes.push(`missing assets ${p.missingAssets.join(', ')}`);
      if (p.unknownTools.length) notes.push(`unknown tools ${p.unknownTools.join(', ')}`);
      if (c!.placements.length) notes.push(`${c!.placements.length} image placements in sidecar`);
      if (c!.bg !== 'blank' || p.pattern) notes.push(`bg ${p.pattern || 'none'} -> ${c!.bg}`);
    }
    rows.push([r.path, c ? String(c.pages) : '', c ? String(c.strokes.length) : '', c ? String(c.assets.length) : '', notes.join('; ')]);
  }
  const w = rows[0].map((_, i) => Math.max(...rows.map(r => r[i].length)));
  for (const r of rows) console.log(r.map((v, i) => i === r.length - 1 ? v : v.padEnd(w[i])).join('  '));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));

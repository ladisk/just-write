// Imports Saber notes (.sbn2) into the just-write data directory.
//
//   DATA_DIR=./data npm run import-saber -- <saber dir> [--replace]
//   DATA_DIR=./data npm run import-saber -- --apply-images
//
// --apply-images adds the images of notes imported before images were placed: it reads each
// note's saber-backgrounds.json and appends an `img` op to ops/saber.jsonl for every image that
// has none yet (same file and rectangle), so a second run adds nothing. The files are already in
// the note's assets/ folder.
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
//   saber-backgrounds.json images and PDF pages as placed in Saber; images become `img` ops
//                          (PDF page backgrounds are not converted yet)
//   saber-source.json      source path and file hash, to detect changes on a second run

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeId, pageTop, parseId, round2, validOp, type Img, type NoteMeta, type Op } from '../shared/ops.ts';
import { convertSaber, type Converted, type Placement } from './saber/convert.ts';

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

/** The image of a placement, in doc coordinates (base page `page`, beneath the ink). Null for PDFs. */
export function placedImage(pl: Placement): Img | null {
  if (pl.kind !== 'image' || !(pl.rect.w > 0 && pl.rect.h > 0)) return null;
  return { asset: pl.sha256, x: round2(pl.rect.x), y: round2(pageTop(pl.page) + pl.rect.y), w: round2(pl.rect.w), h: round2(pl.rect.h) };
}
const imgKey = (g: Img) => [g.asset, g.x, g.y, g.w, g.h].join(' ');

/**
 * `img` ops for the image placements that have no op yet among `ops` (same file and rectangle),
 * numbered after the highest counter of device "saber".
 */
export function imageOps(placements: Placement[], ops: Op[]): Op[] {
  const have = new Set(ops.flatMap(o => o.t === 'img' ? [imgKey(o.img)] : []));
  let n = Math.max(0, ...ops.map(o => parseId(o.id)?.device === DEVICE ? parseId(o.id)!.n : 0));
  const out: Op[] = [];
  for (const pl of placements) {
    const g = placedImage(pl);
    if (!g || have.has(imgKey(g))) continue;
    have.add(imgKey(g));
    const op = validOp({ id: makeId(DEVICE, ++n), t: 'img', img: g });
    if (op) out.push(op);
  }
  return out;
}

/**
 * Adds the images from saber-backgrounds.json to notes imported before (see --apply-images).
 * Returns the number of ops added per note. Run it while the server is stopped.
 */
export function applyImages(dataDir: string): Map<string, number> {
  const root = join(dataDir, 'notes'), added = new Map<string, number>();
  for (const note of existsSync(root) ? readdirSync(root).sort() : []) {
    const side = join(root, note, 'saber-backgrounds.json');
    if (!existsSync(side)) continue;
    const placements: Placement[] = JSON.parse(readFileSync(side, 'utf8'));
    const file = join(root, note, 'ops', DEVICE + '.jsonl');
    const ops: Op[] = existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(l => l.trim()).flatMap(l => {
      try { const o = validOp(JSON.parse(l)); return o ? [o] : []; } catch { return []; }
    }) : [];
    // only images whose file is there
    const fresh = imageOps(placements.filter(pl => existsSync(join(root, note, 'assets', pl.sha256))), ops);
    if (!fresh.length) continue;
    mkdirSync(join(root, note, 'ops'), { recursive: true });
    const text = fresh.map(op => JSON.stringify(op) + '\n').join('');
    const old = existsSync(file) ? readFileSync(file, 'utf8') : '';
    writeFileSync(file + '.tmp', (old && !old.endsWith('\n') ? old + '\n' : old) + text);
    renameSync(file + '.tmp', file);
    added.set(note, fresh.length);
  }
  return added;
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
  ops.push(...imageOps(c.placements, ops));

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
  if (argv.includes('--apply-images')) {
    const added = applyImages(process.env.DATA_DIR || './data');
    for (const [note, n] of added) console.log(`${note}  ${n} image(s) added`);
    console.log(added.size ? `${added.size} note(s) changed` : 'no images to add');
    return;
  }
  if (args.length !== 1) {
    console.error('usage: DATA_DIR=./data npm run import-saber -- <saber dir> [--replace]\n       DATA_DIR=./data npm run import-saber -- --apply-images');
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
      const imgs = c!.placements.filter(pl => pl.kind === 'image').length, pdfs = c!.placements.length - imgs;
      if (imgs) notes.push(`${imgs} image(s) placed`);
      if (pdfs) notes.push(`${pdfs} PDF background(s) not converted`);
      if (c!.bg !== 'blank' || p.pattern) notes.push(`bg ${p.pattern || 'none'} -> ${c!.bg}`);
    }
    rows.push([r.path, c ? String(c.pages) : '', c ? String(c.strokes.length) : '', c ? String(c.assets.length) : '', notes.join('; ')]);
  }
  const w = rows[0].map((_, i) => Math.max(...rows.map(r => r[i].length)));
  for (const r of rows) console.log(r.map((v, i) => i === r.length - 1 ? v : v.padEnd(w[i])).join('  '));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));

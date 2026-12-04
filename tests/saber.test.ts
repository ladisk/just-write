// Saber importer, on the real notes in ~/Documents/Saber (skipped when they are not there).

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { PAGE_H, PAGE_W, pageTop, validOp } from '../shared/ops.ts';
import { importFile, noteId } from '../scripts/import-saber.ts';
import { convertSaber, mapPattern } from '../scripts/saber/convert.ts';

const ROOT = join(homedir(), 'Documents', 'Saber');
const NOTE = join(ROOT, 'VD', 'vaja 1', '1. naloga.sbn2');
const WITH_IMAGES = join(ROOT, 'DTT predavanja', 'TT.sbn2');
const read = (f: string) => (i: number) => existsSync(`${f}.${i}`) ? readFileSync(`${f}.${i}`) : null;

describe.skipIf(!existsSync(NOTE))('Saber import (real files)', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'saber-test-'));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));

  it('parses strokes inside the page bounds', () => {
    const c = convertSaber(readFileSync(NOTE), read(NOTE));
    expect(c.strokes.length).toBeGreaterThan(0);
    expect(c.pages).toBeGreaterThan(1);
    const bottom = pageTop(c.pages - 1) + PAGE_H;
    for (const s of c.strokes) {
      expect(s.p.length % 2).toBe(0);
      for (let j = 0; j < s.p.length; j += 2) {
        expect(s.p[j]).toBeGreaterThanOrEqual(0);
        expect(s.p[j]).toBeLessThanOrEqual(PAGE_W);
        expect(s.p[j + 1]).toBeGreaterThanOrEqual(pageTop(0));
        expect(s.p[j + 1]).toBeLessThanOrEqual(bottom);
        expect(Math.round(s.p[j] * 100) / 100).toBe(s.p[j]);
      }
    }
    expect(c.strokes.every(s => /^#[0-9a-f]{6}$/.test(s.color) && s.w > 0 && s.w < 100)).toBe(true);
  });

  it.skipIf(!existsSync(WITH_IMAGES))('keeps image assets and their placement', () => {
    const c = convertSaber(readFileSync(WITH_IMAGES), read(WITH_IMAGES));
    expect(c.assets.length).toBe(2);
    expect(c.placements.map(p => [p.page, p.kind, p.layer])).toEqual([[5, 'image', 'image'], [5, 'image', 'image']]);
    for (const p of c.placements) expect(p.rect.x + p.rect.w).toBeLessThanOrEqual(PAGE_W);
    expect(c.strokes.some(s => s.tool === 'hl')).toBe(true);
  });

  it('writes a note once; a second run skips it', () => {
    const r1 = importFile(ROOT, NOTE, tmp);
    expect(r1.status).toBe('imported');
    expect(r1.note).toBe(noteId('VD/vaja 1/1. naloga.sbn2'));
    const dir = join(tmp, 'notes', r1.note);
    const meta = JSON.parse(readFileSync(join(dir, 'note.json'), 'utf8'));
    expect(meta).toMatchObject({ id: r1.note, title: '1. naloga', folder: 'VD/vaja 1', pages: 'a4', bg: 'dots' });
    const ops = readFileSync(join(dir, 'ops', 'saber.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    expect(ops.length).toBe(r1.converted!.strokes.length);
    expect(ops.every(o => validOp(o) && o.id.startsWith('saber:'))).toBe(true);
    expect(importFile(ROOT, NOTE, tmp).status).toBe('unchanged');
  });
});

describe('mapPattern', () => {
  it('maps Saber patterns to our backgrounds', () => {
    expect(['', 'lined', 'college', 'grid', 'dots', 'staffs'].map(mapPattern))
      .toEqual(['blank', 'lined', 'lined', 'grid', 'dots', 'blank']);
  });
});

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DAY_MS, type Op } from '../shared/ops.ts';
import { checkKey, createKey, readKeys } from '../server/keys.ts';
import { Storage } from '../server/storage.ts';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'jw-test-')); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const add = (id: string): Op => ({ id, t: 'add', stroke: { tool: 'pen', color: '#111111', w: 1.6, p: [1, 2, 3, 4] } });

describe('Storage', () => {
  it('appends ops to one file per device and skips duplicates', () => {
    const st = new Storage(dir);
    st.setMeta('n1', { title: 'Lecture' });
    expect(st.append('n1', 'ipad', [add('ipad:1'), add('ipad:2')])).toHaveLength(2);
    expect(st.append('n1', 'ipad', [add('ipad:2'), add('ipad:3')]).map(o => o.id)).toEqual(['ipad:3']);
    const lines = readFileSync(join(dir, 'notes/n1/ops/ipad.jsonl'), 'utf8').trim().split('\n');
    expect(lines.map(l => JSON.parse(l).id)).toEqual(['ipad:1', 'ipad:2', 'ipad:3']);
  });

  it('does not store ops of another device', () => {
    const st = new Storage(dir);
    expect(st.append('n1', 'ipad', [add('laptop:1')])).toEqual([]);
  });

  it('reloads notes and ops from disk', () => {
    const st = new Storage(dir);
    st.setMeta('n1', { title: 'Lecture' });
    st.append('n1', 'ipad', [add('ipad:1'), add('ipad:2')]);
    st.append('n1', 'laptop', [add('laptop:5')]);
    st.setMeta('n2', { title: 'Meeting', deleted: true });
    const again = new Storage(dir);
    expect(again.list().map(m => [m.id, m.title, !!m.deleted]).sort()).toEqual([['n1', 'Lecture', false], ['n2', 'Meeting', true]]);
    expect(again.opsSince('n1').map(o => o.id).sort()).toEqual(['ipad:1', 'ipad:2', 'laptop:5']);
    expect(again.maxCounter('ipad')).toBe(2);
    expect(again.maxCounter('laptop')).toBe(5);
    expect(again.maxCounter('phone')).toBe(0);
  });

  it('sends only ops above `have` for each device', () => {
    const st = new Storage(dir);
    st.append('n1', 'ipad', [add('ipad:1'), add('ipad:4'), add('ipad:9')]);
    st.append('n1', 'laptop', [add('laptop:2'), add('laptop:3')]);
    expect(st.opsSince('n1', { ipad: 4 }).map(o => o.id).sort()).toEqual(['ipad:9', 'laptop:2', 'laptop:3']);
    expect(st.opsSince('n1', { ipad: 9, laptop: 3 })).toEqual([]);
    expect(st.opsSince('n1', { ipad: 0, laptop: 2 }).map(o => o.id).sort()).toEqual(['ipad:1', 'ipad:4', 'ipad:9', 'laptop:3']);
    expect(st.opsSince('nope', {})).toEqual([]);
  });

  it('keeps counter order when ops arrive out of order', () => {
    const st = new Storage(dir);
    st.append('n1', 'ipad', [add('ipad:5')]);
    st.append('n1', 'ipad', [add('ipad:3')]);
    expect(st.opsSince('n1', { ipad: 4 }).map(o => o.id)).toEqual(['ipad:5']);
  });

  it('survives a torn last line', async () => {
    const st = new Storage(dir);
    st.append('n1', 'ipad', [add('ipad:1')]);
    const { appendFileSync } = await import('node:fs');
    appendFileSync(join(dir, 'notes/n1/ops/ipad.jsonl'), '{"id":"ipad:2","t":"ad');
    expect(new Storage(dir).opsSince('n1').map(o => o.id)).toEqual(['ipad:1']);
  });

  it('rejects unsafe note ids', () => {
    const st = new Storage(dir);
    expect(() => st.setMeta('../x', {})).toThrow();
    expect(() => st.append('a/b', 'ipad', [add('ipad:1')])).toThrow();
  });
});

describe('folders', () => {
  it('stores folder, page kind and background in the meta; ignores bad values', () => {
    const st = new Storage(dir);
    st.setMeta('n1', { title: 'A', folder: ' VD / vaja 1 ', pages: 'infinite', bg: 'grid' });
    expect(st.meta('n1')).toMatchObject({ folder: 'VD/vaja 1', pages: 'infinite', bg: 'grid' });
    st.setMeta('n1', { folder: '../x', pages: 'scroll', bg: 'stripes' });
    expect(st.meta('n1')).toMatchObject({ folder: 'VD/vaja 1', pages: 'infinite', bg: 'grid' });
    st.setMeta('n1', { bg: 'dots', folder: '' });
    expect(st.meta('n1')).toMatchObject({ folder: '', bg: 'dots' });
  });

  it('keeps the page numbers switch, and drops it when off', () => {
    const st = new Storage(dir);
    expect(st.setMeta('n1', { pageNums: true }).pageNums).toBe(true);
    expect(st.setMeta('n1', { title: 'T', pageNums: 'x' }).pageNums).toBe(true);
    expect(new Storage(dir).meta('n1')!.pageNums).toBe(true);
    expect('pageNums' in st.setMeta('n1', { pageNums: false })).toBe(false);
  });

  it('lists explicit folders, folders of notes and their parents', () => {
    const st = new Storage(dir);
    st.setMeta('n1', { folder: 'VD/vaja 1' });
    st.addFolder('Empty');
    st.setMeta('n2', { folder: 'Gone', deleted: true });
    expect(st.folders()).toEqual(['Empty', 'VD', 'VD/vaja 1']);
    expect(new Storage(dir).folders()).toEqual(['Empty', 'VD', 'VD/vaja 1']);
  });

  it('renames a folder with its subfolders and notes', () => {
    const st = new Storage(dir);
    st.setMeta('n1', { folder: 'VD/vaja 1' });
    st.setMeta('n2', { folder: 'VD' });
    st.setMeta('n3', { folder: 'VDX' });
    st.addFolder('VD/empty');
    const moved = st.renameFolder('VD', 'Dinamika');
    expect(moved!.map(m => [m.id, m.folder]).sort()).toEqual([['n1', 'Dinamika/vaja 1'], ['n2', 'Dinamika']]);
    expect(st.meta('n3')!.folder).toBe('VDX');
    expect(st.folders()).toEqual(['Dinamika', 'Dinamika/empty', 'Dinamika/vaja 1', 'VDX']);
    expect(st.renameFolder('Dinamika', 'Dinamika/sub')).toBeNull();   // into itself
    expect(new Storage(dir).meta('n1')!.folder).toBe('Dinamika/vaja 1');
  });

  it('deletes only empty folders', () => {
    const st = new Storage(dir);
    st.setMeta('n1', { folder: 'A/B' });
    st.addFolder('A/C');
    expect(st.deleteFolder('A/B')).toBe(false);   // holds a note
    expect(st.deleteFolder('A')).toBe(false);     // holds folders
    expect(st.deleteFolder('A/C')).toBe(true);
    st.setMeta('n1', { deleted: true });           // a deleted note does not count
    expect(st.deleteFolder('A/B')).toBe(true);
    expect(st.folders()).toEqual([]);
  });
});

describe('Storage: trash and folders', () => {
  it('moves a note to the trash with the time, keeps an older time, and restores it', () => {
    const st = new Storage(dir);
    st.setMeta('n1', { title: 'A', folder: 'VD' });
    st.setMeta('n1', { deleted: true }, 1000);
    expect(st.meta('n1')!.deleted).toBe(1000);
    st.setMeta('n1', { deleted: true }, 5000);       // a second delete keeps the first time
    expect(st.meta('n1')!.deleted).toBe(1000);
    expect(st.folders()).toEqual([]);
    st.setMeta('n1', { deleted: false });
    expect(st.meta('n1')!.deleted).toBeUndefined();
    expect(st.folders()).toEqual(['VD']);            // its folder is back
  });

  it('gives notes deleted by an older version a time at start', () => {
    const st = new Storage(dir);
    st.setMeta('n1', {});
    writeFileSync(join(dir, 'notes/n1/note.json'), JSON.stringify({ ...st.meta('n1'), deleted: true }));
    expect(new Storage(dir, 7000).meta('n1')!.deleted).toBe(7000);
    expect(new Storage(dir, 9000).meta('n1')!.deleted).toBe(7000);
  });

  it('removes notes 30 days after they were deleted, and nothing else', () => {
    const t0 = 1_700_000_000_000;
    const st = new Storage(dir);
    st.setMeta('old', {}); st.append('old', 'ipad', [add('ipad:1')]);
    st.setMeta('old', { deleted: true }, t0);
    st.setMeta('young', { deleted: true }, t0 + 5 * DAY_MS);
    st.setMeta('kept', {}, t0);
    expect(st.purgeOld(t0 + 30 * DAY_MS - 1)).toEqual([]);
    expect(st.purgeOld(t0 + 30 * DAY_MS)).toEqual(['old']);
    expect(existsSync(join(dir, 'notes/old'))).toBe(false);
    expect(st.meta('old')).toBeUndefined();
    expect(new Storage(dir).list().map(m => m.id).sort()).toEqual(['kept', 'young']);
    expect(st.purgeOld(t0 + 400 * DAY_MS)).toEqual(['young']);
    expect(st.meta('kept')).toBeDefined();
  });

  it('deletes forever only a note in the trash', () => {
    const st = new Storage(dir);
    st.setMeta('n1', {});
    expect(st.purge('n1')).toBe(false);
    st.setMeta('n1', { deleted: true });
    expect(st.purge('n1')).toBe(true);
    expect(existsSync(join(dir, 'notes/n1'))).toBe(false);
  });

  it('moves a folder into another folder or to the top level, not onto an existing one', () => {
    const st = new Storage(dir);
    st.setMeta('n1', { folder: 'VD/vaja 1' });
    st.setMeta('n2', { folder: 'Arhiv' });
    st.addFolder('Arhiv/vaja 1');
    expect(st.renameFolder('VD/vaja 1', 'Arhiv/vaja 1')).toBeNull();
    expect(st.renameFolder('VD', 'Arhiv/VD')!.map(m => m.folder)).toEqual(['Arhiv/VD/vaja 1']);
    expect(st.renameFolder('Arhiv/VD/vaja 1', 'vaja 1')!.map(m => m.folder)).toEqual(['vaja 1']);
    expect(st.folders()).toEqual(['Arhiv', 'Arhiv/VD', 'Arhiv/vaja 1', 'vaja 1']);
  });

  it('deletes a folder with its notes: the notes go to the trash', () => {
    const st = new Storage(dir);
    st.setMeta('n1', { folder: 'A' });
    st.setMeta('n2', { folder: 'A/B' });
    st.setMeta('n3', { folder: 'AB' });
    st.addFolder('A/C');
    const gone = st.deleteFolderAll('A', 4000)!;
    expect(gone.map(m => [m.id, m.deleted, m.folder]).sort()).toEqual([['n1', 4000, 'A'], ['n2', 4000, 'A/B']]);
    expect(st.folders()).toEqual(['AB']);
    expect(existsSync(join(dir, 'notes/n1/note.json'))).toBe(true);   // soft delete only
    expect(st.deleteFolderAll('A')).toBeNull();
    st.setMeta('n2', { deleted: false });
    expect(st.folders()).toEqual(['A', 'A/B', 'AB']);
  });
});

describe('keys', () => {
  it('creates keys, stores only their hash and checks them', () => {
    const k1 = createKey(dir, 'ipad'), k2 = createKey(dir, 'laptop');
    expect(k1).toMatch(/^[A-Za-z0-9_-]{43}$/);   // 256 bits, base64url
    expect(readFileSync(join(dir, 'keys.json'), 'utf8')).not.toContain(k1);
    expect(checkKey(dir, k1)).toBe('ipad');
    expect(checkKey(dir, k2)).toBe('laptop');
    expect(checkKey(dir, k1 + 'x')).toBeNull();
    expect(checkKey(dir, '')).toBeNull();
    expect(checkKey(dir, undefined)).toBeNull();
  });
  it('replaces the key of an existing device', () => {
    const old = createKey(dir, 'ipad'), fresh = createKey(dir, 'ipad');
    expect(checkKey(dir, old)).toBeNull();
    expect(checkKey(dir, fresh)).toBe('ipad');
    expect(readKeys(dir)).toHaveLength(1);
  });
  it('rejects bad device names', () => {
    expect(() => createKey(dir, 'my:ipad')).toThrow();
    expect(() => createKey(dir, '../x')).toThrow();
  });
});

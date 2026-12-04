// Users, shares and the access rule; the storage of per-user folders and note owners.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { NoteMeta } from '../shared/ops.ts';
import { Storage } from '../server/storage.ts';
import { OWNER, Users, access, canWrite, type Share } from '../server/users.ts';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'jw-access-')); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const note = (id: string, f: Partial<NoteMeta> = {}): NoteMeta => ({ id, title: id, created: 1, changed: 1, ...f });
const share = (s: Partial<Share>): Share => ({ owner: OWNER, kind: 'note', target: 'n1', user: 'b', mode: 'read', created: '', ...s });

describe('access rule', () => {
  it('the owner owns, a note without owner belongs to "owner"', () => {
    expect(access(OWNER, note('n1'), [])).toBe('own');
    expect(access('b', note('n1'), [])).toBe(null);
    expect(access('b', note('n1', { owner: 'b' }), [])).toBe('own');
    expect(access(OWNER, note('n1', { owner: 'b' }), [])).toBe(null);
    expect(access('b', undefined, [])).toBe(null);
  });

  it('a note share gives its mode to that user only', () => {
    const s = [share({})];
    expect(access('b', note('n1'), s)).toBe('read');
    expect(access('c', note('n1'), s)).toBe(null);
    expect(access('b', note('n2'), s)).toBe(null);
    expect(access('b', note('n1'), [share({ mode: 'write' })])).toBe('write');
  });

  it('a share counts only for notes of its owner', () => {
    // b's share from "owner" does not open a note of c with the same id
    expect(access('b', note('n1', { owner: 'c' }), [share({})])).toBe(null);
  });

  it('a folder share covers the folder and everything below it, not look-alike names', () => {
    const s = [share({ kind: 'folder', target: 'VD/vaja 1' })];
    expect(access('b', note('a', { folder: 'VD/vaja 1' }), s)).toBe('read');
    expect(access('b', note('a', { folder: 'VD/vaja 1/sub' }), s)).toBe('read');
    expect(access('b', note('a', { folder: 'VD/vaja 10' }), s)).toBe(null);
    expect(access('b', note('a', { folder: 'VD' }), s)).toBe(null);
    expect(access('b', note('a'), s)).toBe(null);
  });

  it('write wins over read; a note in the trash is not shared', () => {
    const s = [share({ kind: 'folder', target: 'A' }), share({ target: 'n1', mode: 'write' })];
    expect(access('b', note('n1', { folder: 'A' }), s)).toBe('write');
    expect(access('b', note('n1', { folder: 'A', deleted: 5 }), s)).toBe(null);
    expect(access(OWNER, note('n1', { deleted: 5 }), s)).toBe('own');
    expect([canWrite('own'), canWrite('write'), canWrite('read'), canWrite(null)]).toEqual([true, true, false, false]);
  });
});

describe('Users', () => {
  it('has one implicit user "owner" and no file until a user is added', () => {
    const u = new Users(dir);
    expect(u.list().map(x => x.id)).toEqual([OWNER]);
    expect(u.multi()).toBe(false);
    const b = u.add('Ana');
    expect(b.id).toMatch(/^u[0-9a-f]{10}$/);
    expect(u.multi()).toBe(true);
    expect(u.rename(OWNER, 'Klemen')).toBe(true);
    expect(new Users(dir).list().map(x => x.name)).toEqual(['Klemen', 'Ana']);
    expect(() => u.add('')).toThrow();
    expect(u.rename(b.id, 'x'.repeat(41))).toBe(false);
  });

  it('shares: add, change the mode, remove; refuses bad ones', () => {
    const u = new Users(dir), b = u.add('Ana').id;
    expect(u.setShare(OWNER, 'note', 'n1', b, 'read')).toMatchObject({ mode: 'read' });
    u.setShare(OWNER, 'note', 'n1', b, 'write');
    expect(u.shares()).toHaveLength(1);
    expect(u.shares()[0].mode).toBe('write');
    expect(u.setShare(OWNER, 'note', 'n1', OWNER, 'read')).toBe(null);        // with oneself
    expect(u.setShare(OWNER, 'note', 'n1', 'nobody', 'read')).toBe(null);     // unknown user
    expect(u.setShare(OWNER, 'note', '../x', b, 'read')).toBe(null);          // bad note id
    expect(u.setShare(OWNER, 'folder', 'a/../b', b, 'read')).toBe(null);      // bad folder
    expect(u.setShare(OWNER, 'note', 'n1', b, 'admin')).toBe(null);           // bad mode
    expect(u.setShare(OWNER, 'folder', ' A / B ', b, 'read')!.target).toBe('A/B');
    expect(new Users(dir).shares()).toHaveLength(2);
    expect(u.removeShare(OWNER, 'note', 'n1', b)).toBe(true);
    expect(u.removeShare(OWNER, 'note', 'n1', b)).toBe(false);
  });

  it('folder shares follow a renamed folder and its subfolders', () => {
    const u = new Users(dir), b = u.add('Ana').id;
    u.setShare(OWNER, 'folder', 'A', b, 'read');
    u.setShare(OWNER, 'folder', 'A/B', b, 'read');
    u.setShare(OWNER, 'folder', 'AB', b, 'read');
    u.renameFolder(OWNER, 'A', 'X');
    expect(u.shares().map(s => s.target)).toEqual(['X', 'X/B', 'AB']);
  });
});

describe('Storage with users', () => {
  it('a new note gets its owner; the owner "owner" is not written', () => {
    const st = new Storage(dir);
    st.setMeta('n1', { title: 'Mine' });
    st.setMeta('n2', { title: 'Hers' }, Date.now(), 'ub');
    st.append('n3', 'dev', [], Date.now(), 'ub');
    st.append('n4', 'dev', [{ id: 'dev:1', t: 'del', ids: [] }], Date.now(), 'ub');
    expect(JSON.parse(readFileSync(join(dir, 'notes/n1/note.json'), 'utf8')).owner).toBeUndefined();
    expect(JSON.parse(readFileSync(join(dir, 'notes/n2/note.json'), 'utf8')).owner).toBe('ub');
    expect(st.meta('n4')!.owner).toBe('ub');
    // an existing note keeps its owner
    st.setMeta('n2', { title: 'Renamed' }, Date.now(), OWNER);
    expect(st.meta('n2')!.owner).toBe('ub');
  });

  it('folders are per user', () => {
    const st = new Storage(dir);
    st.addFolder('Mine');
    st.addFolder('Hers', 'ub');
    st.setMeta('n1', { folder: 'Lectures' });
    st.setMeta('n2', { folder: 'Talks/2026' }, Date.now(), 'ub');
    expect(st.folders()).toEqual(['Lectures', 'Mine']);
    expect(st.folders('ub')).toEqual(['Hers', 'Talks', 'Talks/2026']);
    // renaming or deleting touches only the user's own folders and notes
    st.setMeta('n3', { folder: 'Talks' });
    expect(st.renameFolder('Talks', 'Old', Date.now(), 'ub')!.map(m => m.id)).toEqual(['n2']);
    expect(st.meta('n3')!.folder).toBe('Talks');
    expect(st.deleteFolderAll('Talks', Date.now(), 'ub')).toBe(null);   // not a folder of ub any more
    expect(st.deleteFolderAll('Old', Date.now(), 'ub')!.map(m => m.id)).toEqual(['n2']);
    expect(st.meta('n3')!.deleted).toBeUndefined();
    const again = new Storage(dir);
    expect(again.folders('ub')).toEqual(['Hers']);
    expect(again.folders()).toEqual(['Lectures', 'Mine', 'Talks']);
    expect(JSON.parse(readFileSync(join(dir, 'folders.json'), 'utf8'))).toEqual({ folders: ['Mine'], users: { ub: ['Hers'] } });
  });
});

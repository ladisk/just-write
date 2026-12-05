// End-to-end for the notes list: search, sort, recent, select mode, folder move and delete, the
// trash (restore, delete forever, removal after 30 days), a note deleted while open, and the
// whiteboard. A real server on a temp data dir with seeded notes, two devices.
import { expect, test, type Browser, type Page } from '@playwright/test';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 20000 + Math.floor(Math.random() * 20000);
const BASE = `http://127.0.0.1:${PORT}/write/`;
const SHOTS = 'test-results/screens';
const DAY = 86_400_000;
let dir: string, server: ChildProcess;
const links: Record<string, string> = {};
const errors: string[] = [];

test.describe.configure({ mode: 'serial' });

const now = Date.now();
const SEED = [
  { id: 'a1', title: 'Analitična mehanika', folder: 'VD', changed: now - 5 * DAY },
  { id: 'a2', title: 'Dinamika vaja 1', folder: 'VD/vaja 1', changed: now - 1 * DAY },
  { id: 'a3', title: 'Zapiski', changed: now - 3 * DAY },
  { id: 'a4', title: 'analiticna geometrija', folder: 'Mat', changed: now - 2 * DAY },
  { id: 'a5', title: 'Beta', changed: now - 4 * DAY },
  { id: 't1', title: 'Smeti', folder: 'Gone', changed: now - 9 * DAY, deleted: now - 2 * DAY },
  { id: 't2', title: 'Stara', changed: now - 60 * DAY, deleted: now - 31 * DAY },   // removed at server start
];

test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'jw-e2e-list-'));
  mkdirSync(SHOTS, { recursive: true });
  for (const m of SEED) {
    mkdirSync(join(dir, 'notes', m.id), { recursive: true });
    writeFileSync(join(dir, 'notes', m.id, 'note.json'), JSON.stringify({ created: m.changed, ...m }));
  }
  for (const n of ['ipad', 'laptop'])
    links[n] = execFileSync(process.execPath, ['scripts/key.ts', n], { env: { ...process.env, DATA_DIR: dir, PUBLIC_URL: BASE } }).toString().trim();
  server = spawn(process.execPath, ['server/main.ts'], { env: { ...process.env, PORT: String(PORT), DATA_DIR: dir, BASE_PATH: '/write' } });
  await new Promise<void>(res => server.stdout!.on('data', d => { if (String(d).includes('just-write on')) res(); }));
});
test.afterAll(() => { server?.kill(); rmSync(dir, { recursive: true, force: true }); });

async function device(browser: Browser, name: string, viewport = { width: 1366, height: 1024 }) {
  const ctx = await browser.newContext({ viewport, hasTouch: true });
  await ctx.addInitScript(() => { if (!localStorage.getItem('jw-finger')) localStorage.setItem('jw-finger', 'off'); });   // fingers scroll here
  await ctx.addInitScript(() => localStorage.setItem('jw-follow', 'off'));
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push(`${name}: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error') errors.push(`${name}: ${m.text()}`); });
  await page.goto(links[name]);
  await expect(page.getByTestId('status')).toHaveClass(/synced/);
  return { ctx, page };
}
const noteRows = (p: Page) => p.locator('ul.notes li:not(.folder):not(.crumbs):not(.empty):not(.hint):not(.footer)');
const titles = (p: Page) => noteRows(p).locator('.title').allTextContents();
const folderRow = (p: Page, name: string) => p.locator('li.folder', { has: p.locator('.title', { hasText: new RegExp(`^\\s*${name}$`) }) });
/** Opens the ⋯ menu of a note row and taps an item. */
const act = async (p: Page, row: ReturnType<typeof noteRows>, item: string) => {
  await row.getByRole('button', { name: 'Note actions' }).click();
  await p.locator('.menu').getByRole('button', { name: item, exact: true }).click();
};
const pick = (p: Page, label: string) => p.locator('.choices button', { hasText: new RegExp(`^${label}$`) }).click();

let A: Awaited<ReturnType<typeof device>>, B: Awaited<ReturnType<typeof device>>;

test('search across folders ignores accents, case and word order, and finds folders too; results show their folder', async ({ browser }) => {
  A = await device(browser, 'ipad');
  B = await device(browser, 'laptop');
  const p = A.page;
  await expect(noteRows(p)).toHaveCount(2);     // top level: Zapiski, Beta
  await p.getByRole('searchbox', { name: 'Search notes' }).fill('Analiticna');
  await expect(noteRows(p)).toHaveCount(2);
  await expect(p.getByTestId('crumbs')).toHaveText('2 notes found');
  await expect(noteRows(p).filter({ hasText: 'Analitična mehanika' }).locator('.date')).toContainText('VD ·');
  await expect(noteRows(p).filter({ hasText: 'analiticna geometrija' }).locator('.date')).toContainText('Mat ·');
  await p.getByRole('searchbox', { name: 'Search notes' }).fill('ANALITIČNA meh');
  expect(await titles(p)).toEqual(['Analitična mehanika']);
  await p.getByRole('searchbox', { name: 'Search notes' }).fill('meh  analiticna');
  expect(await titles(p)).toEqual(['Analitična mehanika']);
  await p.getByRole('searchbox', { name: 'Search notes' }).fill('vaja');        // the folder VD/vaja 1 and a note
  await expect(p.getByTestId('crumbs')).toHaveText('1 folder, 1 note found');
  await expect(folderRow(p, 'vaja 1').locator('.date')).toHaveText('VD · 1 note');
  expect(await titles(p)).toEqual(['Dinamika vaja 1']);
  await p.getByRole('searchbox', { name: 'Search notes' }).fill('mat');         // the folder Mat, not the notes in it
  await expect(p.getByTestId('crumbs')).toHaveText('1 folder, 0 notes found');
  expect(await titles(p)).toEqual([]);
  await folderRow(p, 'Mat').getByRole('button').first().click();
  await expect(p.getByTestId('crumbs')).toContainText('Mat');
  expect(await titles(p)).toEqual(['analiticna geometrija']);
  await p.getByRole('button', { name: 'All notes' }).click();
  await expect(noteRows(p)).toHaveCount(2);
  await p.getByRole('searchbox', { name: 'Search notes' }).fill('vd dinamika');  // folder and title words
  await expect(p.getByTestId('crumbs')).toHaveText('1 note found');
  expect(await titles(p)).toEqual(['Dinamika vaja 1']);
  await p.screenshot({ path: `${SHOTS}/list-search-1366x1024.png` });
  await p.getByRole('searchbox', { name: 'Search notes' }).fill('');
  await expect(noteRows(p)).toHaveCount(2);
  expect(errors).toEqual([]);
});

test('sort by name or last edit, either way; kept per device', async () => {
  const p = A.page;
  expect(await titles(p)).toEqual(['Zapiski', 'Beta']);      // newest edit first
  await p.getByRole('button', { name: 'Sort' }).click();
  await p.screenshot({ path: `${SHOTS}/list-sort-1366x1024.png` });
  await p.locator('.menu button', { hasText: 'Name, A to Z' }).click();
  await expect.poll(() => titles(p)).toEqual(['Beta', 'Zapiski']);
  expect(await p.locator('li.folder .title').allTextContents()).toEqual([' Mat', ' VD']);
  await p.getByRole('button', { name: 'Sort' }).click();
  await p.locator('.menu button', { hasText: 'Name, Z to A' }).click();
  await expect.poll(() => titles(p)).toEqual(['Zapiski', 'Beta']);
  await expect.poll(() => p.locator('li.folder .title').allTextContents()).toEqual([' VD', ' Mat']);
  await p.getByRole('button', { name: 'Sort' }).click();
  await p.locator('.menu button', { hasText: 'Last edit, oldest first' }).click();
  await expect.poll(() => titles(p)).toEqual(['Beta', 'Zapiski']);
  await p.reload();
  await expect.poll(() => titles(p)).toEqual(['Beta', 'Zapiski']);
  expect(await B.page.evaluate(() => localStorage.getItem('jw-sort'))).toBeNull();   // per device
  await p.getByRole('button', { name: 'Sort' }).click();
  await p.locator('.menu button', { hasText: 'Last edit, newest first' }).click();
  await expect.poll(() => titles(p)).toEqual(['Zapiski', 'Beta']);
});

test('recent shows the most recently edited notes of all folders', async () => {
  const p = A.page;
  await p.getByRole('button', { name: 'Recent' }).click();
  await expect(p).toHaveURL(/#v=recent/);
  await expect.poll(() => titles(p)).toEqual(['Dinamika vaja 1', 'analiticna geometrija', 'Zapiski', 'Beta', 'Analitična mehanika']);
  await expect(noteRows(p).first().locator('.date')).toContainText('VD / vaja 1');
  await p.getByRole('button', { name: 'Recent' }).click();
  await expect(p).not.toHaveURL(/v=recent/);
});

test('select mode moves and deletes several notes together', async () => {
  const p = A.page;
  await p.getByRole('button', { name: 'Select' }).click();
  await p.getByRole('checkbox', { name: 'Select Zapiski' }).click();
  await p.getByRole('checkbox', { name: 'Select Beta' }).click();
  await expect(p.getByTestId('sel-count')).toHaveText('2 selected');
  await expect(p.getByRole('checkbox', { name: 'Select Beta' })).toHaveAttribute('aria-checked', 'true');
  await p.screenshot({ path: `${SHOTS}/list-select-1366x1024.png` });
  await p.getByRole('button', { name: 'Move to…' }).click();
  await pick(p, 'Mat');
  await expect(noteRows(p)).toHaveCount(0);
  await expect(p.locator('.listsel')).toBeHidden();
  await folderRow(p, 'Mat').locator('.open').click();
  // moving changes the meta, so the moved notes are now the newest
  const sorted = async (q: Page) => (await titles(q)).sort();
  await expect.poll(() => sorted(p)).toEqual(['Beta', 'Zapiski', 'analiticna geometrija']);
  // the other device sees the move
  await B.page.goto(BASE + '#f=Mat');
  await expect.poll(() => sorted(B.page)).toEqual(['Beta', 'Zapiski', 'analiticna geometrija']);
  // delete two of them: they go to the trash
  await p.getByRole('button', { name: 'Select' }).click();
  await p.getByRole('checkbox', { name: 'Select Zapiski' }).click();
  await p.getByRole('checkbox', { name: 'Select Beta' }).click();
  await p.locator('.listsel button', { hasText: 'Delete' }).click();
  await expect(p.locator('.modal h2')).toHaveText('Move 2 notes to the trash?');
  await p.locator('.modal .danger').click();
  await expect.poll(() => titles(p)).toEqual(['analiticna geometrija']);
  await expect.poll(() => titles(B.page)).toEqual(['analiticna geometrija']);
  expect(errors).toEqual([]);
});

test('move a folder to the top level and into another folder', async () => {
  const p = A.page;
  await p.goto(BASE + '#f=VD');
  await folderRow(p, 'vaja 1').getByRole('button', { name: 'Move folder' }).click();
  await pick(p, 'All notes \\(top level\\)');
  await expect(p.locator('li.folder')).toHaveCount(0);
  await p.goto(BASE);
  await expect.poll(() => p.locator('li.folder .title').allTextContents()).toEqual([' Mat', ' vaja 1', ' VD']);
  await folderRow(p, 'Mat').getByRole('button', { name: 'Move folder' }).click();
  await pick(p, 'VD');
  await expect.poll(() => p.locator('li.folder .title').allTextContents()).toEqual([' vaja 1', ' VD']);
  await B.page.goto(BASE + '#f=VD');
  await expect(folderRow(B.page, 'Mat')).toHaveCount(1);
  await expect.poll(() => titles(B.page)).toEqual(['Analitična mehanika']);
  await B.page.goto(BASE + '#f=vaja 1');
  await expect.poll(() => titles(B.page)).toEqual(['Dinamika vaja 1']);
});

test('delete a folder with its notes: one confirm with the count; the notes go to the trash', async () => {
  const p = A.page;
  await folderRow(p, 'VD').getByRole('button', { name: 'Delete folder' }).click();
  await expect(p.locator('.modal h2')).toHaveText('Delete folder "VD" with its 2 notes? The notes go to the trash.');
  await p.locator('.modal .danger').click();
  await expect.poll(() => p.locator('li.folder .title').allTextContents()).toEqual([' vaja 1']);
  await B.page.goto(BASE);
  await expect.poll(() => B.page.locator('li.folder .title').allTextContents()).toEqual([' vaja 1']);
  await p.getByRole('button', { name: 'Trash' }).click();
  await expect(p).toHaveURL(/#v=trash/);
  // Stara was removed at server start (31 days in the trash)
  await expect.poll(() => titles(p)).toEqual(expect.arrayContaining(['Analitična mehanika', 'analiticna geometrija', 'Zapiski', 'Beta', 'Smeti']));
  expect(await titles(p)).toHaveLength(5);
  await expect(noteRows(p).filter({ hasText: 'analiticna geometrija' }).locator('.date')).toContainText('VD / Mat · deleted');
  await expect(noteRows(p).filter({ hasText: 'Smeti' }).locator('.date')).toContainText('28 days left');
  await p.screenshot({ path: `${SHOTS}/list-trash-1366x1024.png` });
});

test('trash: restore brings back the note and its folder; delete forever removes it everywhere', async () => {
  const p = A.page;
  await noteRows(p).filter({ hasText: 'Smeti' }).getByRole('button', { name: 'Restore' }).click();
  await expect(noteRows(p)).toHaveCount(4);
  await p.getByRole('button', { name: 'Trash' }).click();
  await expect(folderRow(p, 'Gone')).toHaveCount(1);
  await expect(folderRow(B.page, 'Gone')).toHaveCount(1);
  await p.getByRole('button', { name: 'Trash' }).click();
  await noteRows(p).filter({ hasText: 'Beta' }).getByRole('button', { name: 'Delete forever' }).click();
  await p.locator('.modal .danger').click();
  await expect(noteRows(p)).toHaveCount(3);
  await B.page.getByRole('button', { name: 'Trash' }).click();
  await expect.poll(() => titles(B.page)).toEqual(expect.arrayContaining(['Zapiski', 'Analitična mehanika', 'analiticna geometrija']));
  expect(await titles(B.page)).not.toContain('Beta');
  expect(await B.page.evaluate(async () => (await new Promise<any>(res => {
    const r = indexedDB.open('just-write'); r.onsuccess = () => { const g = r.result.transaction('notes').objectStore('notes').get('a5'); g.onsuccess = () => res(g.result); };
  })) ?? null)).toBeNull();
  expect(errors).toEqual([]);
});

test('a note deleted while open shows the trash bar; Restore, and writing restores it', async () => {
  const p = A.page;
  await p.goto(BASE + '#n=a2');
  await expect.poll(() => p.evaluate('window.__jw ? 1 : 0')).toBe(1);
  await expect(p.getByTestId('trashbar')).toHaveCount(0);
  await B.page.goto(BASE + '#f=vaja 1');
  await act(B.page, noteRows(B.page), 'Delete');
  await B.page.locator('.modal .danger').click();
  await expect(p.getByTestId('trashbar')).toContainText('This note is in the trash');
  await p.screenshot({ path: `${SHOTS}/note-trashbar-1366x1024.png` });
  await p.getByTestId('trashbar').getByRole('button', { name: 'Restore' }).click();
  await expect(p.getByTestId('trashbar')).toHaveCount(0);
  await expect.poll(() => titles(B.page)).toEqual(['Dinamika vaja 1']);
  // deleted again; a new stroke brings it back, the stroke is kept
  await act(B.page, noteRows(B.page), 'Delete');
  await B.page.locator('.modal .danger').click();
  await expect(p.getByTestId('trashbar')).toBeVisible();
  await p.mouse.move(300, 400); await p.mouse.down();
  for (let i = 1; i <= 8; i++) await p.mouse.move(300 + i * 12, 400 + (i % 2) * 10);
  await p.mouse.up();
  await expect(p.getByTestId('trashbar')).toHaveCount(0);
  await expect.poll(() => titles(B.page)).toEqual(['Dinamika vaja 1']);
  await expect(p.getByTestId('status')).toHaveClass(/synced/);
  expect(await p.evaluate('window.__jw.visibleIds().length')).toBe(1);
  expect(errors).toEqual([]);
});

test('whiteboard: from the list header, an infinite canvas with Clear; not in the list', async () => {
  const p = A.page;
  await p.goto(BASE);
  await p.getByRole('button', { name: 'Whiteboard' }).click();
  await expect(p).toHaveURL(/#n=whiteboard/);
  await expect.poll(() => p.evaluate('window.__jw ? window.__jw.ink().pages : -1')).toBe(0);
  await p.mouse.move(400, 400); await p.mouse.down();
  for (let i = 1; i <= 8; i++) await p.mouse.move(400 + i * 12, 400 + (i % 2) * 10);
  await p.mouse.up();
  await expect.poll(() => p.evaluate('window.__jw.visibleIds().length')).toBe(1);
  await p.getByRole('button', { name: 'More' }).click();
  await expect(p.getByTestId('page-menu')).toHaveCount(0);
  await p.getByRole('button', { name: 'Clear whiteboard' }).click();
  await expect.poll(() => p.evaluate('window.__jw.visibleIds().length')).toBe(0);
  await p.getByRole('button', { name: 'Back to notes' }).click();
  await expect(p.locator('ul.notes .title', { hasText: 'Whiteboard' })).toHaveCount(0);
  await p.getByRole('searchbox', { name: 'Search notes' }).fill('white');
  await expect(noteRows(p)).toHaveCount(0);
  // the other device opens the same whiteboard
  await B.page.goto(BASE);
  await B.page.getByRole('button', { name: 'Whiteboard' }).click();
  await expect.poll(() => B.page.evaluate('window.__jw ? window.__jw.ink().pages : -1')).toBe(0);
  expect(errors).toEqual([]);
});

test('list, menus and select bar fit at 820x1180', async ({ browser }) => {
  const C = await device(browser, 'ipad', { width: 820, height: 1180 });
  const p = C.page;
  await p.screenshot({ path: `${SHOTS}/list-820x1180.png` });
  for (const b of await p.locator('.bar:not([hidden]) button, .bar input').all()) {
    const r = (await b.boundingBox())!;
    expect(r.x + r.width).toBeLessThanOrEqual(820);
  }
  await p.getByRole('button', { name: 'Sort' }).click();
  await p.screenshot({ path: `${SHOTS}/list-sort-820x1180.png` });
  await p.getByTestId('status').click();
  await p.getByRole('button', { name: 'Recent' }).click();
  await p.getByRole('button', { name: 'Select' }).click();
  await p.locator('ul.notes li.pick').first().click();
  await expect(p.getByTestId('sel-count')).toHaveText('1 selected');
  await p.screenshot({ path: `${SHOTS}/list-select-820x1180.png` });
  await p.getByRole('button', { name: 'Done' }).click();
  await p.getByRole('button', { name: 'Trash' }).click();
  await p.screenshot({ path: `${SHOTS}/list-trash-820x1180.png` });
  await C.ctx.close();
  expect(errors).toEqual([]);
});

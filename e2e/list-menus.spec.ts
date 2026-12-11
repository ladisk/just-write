// End-to-end for the menus of the notes list: the Settings menu (the same per-device settings as
// the note's More menu) and the ⋯ menu of a note row (rename, move, delete, page kind, background,
// PDF export), with a second device seeing changes live and the export fetching the latest ops.
// A real server on a temp data dir.
import { expect, test, type Browser, type Page } from '@playwright/test';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFArray, PDFDocument, PDFRawStream, decodePDFRawStream } from 'pdf-lib';

const PORT = 20000 + Math.floor(Math.random() * 20000);
const BASE = `http://127.0.0.1:${PORT}/write/`;
const SHOTS = 'test-results/screens';
const OUT = 'test-results/export';
let dir: string, server: ChildProcess;
const links: Record<string, string> = {};
const errors: string[] = [];
const SIZES = [[360, 780], [412, 915], [820, 1180], [1366, 1024]] as const;

test.describe.configure({ mode: 'serial' });

const now = Date.now();
const SEED = [
  { id: 'n1', title: 'Alpha', changed: now - 1000 },
  { id: 'n2', title: 'Beta', changed: now - 2000 },
  { id: 'n3', title: 'Gamma', folder: 'Lab', changed: now - 3000 },
];

test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'jw-e2e-lm-'));
  mkdirSync(SHOTS, { recursive: true }); mkdirSync(OUT, { recursive: true });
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
  const ctx = await browser.newContext({ viewport, hasTouch: true, acceptDownloads: true });
  await ctx.addInitScript(() => { if (!localStorage.getItem('jw-finger')) localStorage.setItem('jw-finger', 'off'); });
  await ctx.addInitScript(() => localStorage.setItem('jw-follow', 'off'));
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push(`${name}: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error') errors.push(`${name}: ${m.text()}`); });
  await page.goto(links[name]);
  await expect(page.getByTestId('status')).toHaveClass(/synced/);
  return { ctx, page };
}
const rowOf = (p: Page, title: string) => p.locator('ul.notes li', { has: p.locator('.title', { hasText: new RegExp(`^${title}$`) }) });
const menu = (p: Page) => p.locator('.menu').last();
/** The Settings panel. */
const panel = (p: Page) => p.getByTestId('settings-panel');
const done = (p: Page) => p.getByRole('button', { name: 'Done' }).click();
/** The menu is inside the window, with a little room at the sides. */
async function fits(p: Page, sel = '.menu') {
  const vp = p.viewportSize()!;
  for (const m of await p.locator(sel).all()) {
    const b = (await m.boundingBox())!;
    expect(b.x).toBeGreaterThanOrEqual(0); expect(b.y).toBeGreaterThanOrEqual(0);
    expect(b.x + b.width).toBeLessThanOrEqual(vp.width); expect(b.y + b.height).toBeLessThanOrEqual(vp.height);
  }
}
const noOverflow = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
const stateOf = (p: Page, note: string) => p.evaluate(async id => await new Promise<any>(res => {
  const r = indexedDB.open('just-write'); r.onsuccess = () => { const g = r.result.transaction('notes').objectStore('notes').get(id); g.onsuccess = () => res(g.result); };
}), note);
async function stroke(p: Page, pts: [number, number][]) {
  await p.mouse.move(...pts[0]); await p.mouse.down();
  for (const q of pts.slice(1)) await p.mouse.move(...q, { steps: 4 });
  await p.mouse.up();
}

test('Settings: finger switch, dim, palette and pens are the same settings as in the note', async ({ browser }) => {
  const { ctx, page: p } = await device(browser, 'ipad');
  const gear = p.getByRole('button', { name: 'Settings' });
  await gear.click();
  // no ADMIN_URL on this server: no Admin page row
  await expect(p.getByTestId('help-menu')).toBeVisible();
  await expect(p.getByTestId('admin-menu')).toHaveCount(0);
  const finger = panel(p).getByRole('switch', { name: 'Draw with finger' });
  await expect(finger).toHaveAttribute('aria-checked', 'false');
  await finger.click();
  await expect(finger).toHaveAttribute('aria-checked', 'true');
  expect(await p.evaluate(() => localStorage.getItem('jw-finger'))).toBe('on');
  const smooth = panel(p).getByRole('switch', { name: 'Smooth handwriting' });
  await expect(smooth).toHaveAttribute('aria-checked', 'true');
  await smooth.click();
  await expect(smooth).toHaveAttribute('aria-checked', 'false');
  expect(await p.evaluate(() => localStorage.getItem('jw-smooth'))).toBe('off');
  await panel(p).getByTestId('follow-menu').click();
  const dim = panel(p).getByRole('switch', { name: 'Dim outside the followed view' });
  await expect(dim).toHaveAttribute('aria-checked', 'true');
  await dim.click();
  expect(await p.evaluate(() => localStorage.getItem('jw-dim'))).toBe('off');

  // palette: on, from the list
  await panel(p).getByRole('button', { name: /^Back to/ }).click();
  await panel(p).getByTestId('palette-menu').click();
  await panel(p).getByRole('switch', { name: 'Floating palette' }).click();
  expect(JSON.parse(await p.evaluate(() => localStorage.getItem('jw-palette')!)).on).toBe(true);
  await done(p);

  // pens: add one and edit its colour
  await gear.click();
  await panel(p).getByTestId('pens-menu').click();
  const before = await panel(p).locator('button[data-preset]').count();
  await panel(p).getByRole('button', { name: 'Add pen' }).click();
  await p.locator('.menu.editor .sw[data-color="#d92d20"]').first().click();
  const pensNow = await p.evaluate(() => JSON.parse(localStorage.getItem('jw-pens')!));
  expect(pensNow).toHaveLength(before + 1);
  expect(pensNow.at(-1).color).toBe('#d92d20');
  await p.keyboard.press('Escape');   // the editor
  await done(p);

  // the note sees all of it
  await p.goto(BASE + '#n=n1');
  await expect.poll(() => p.evaluate('window.__jw ? 1 : 0')).toBe(1);
  await expect(p.locator('.pens .pen')).toHaveCount(pensNow.length);
  await p.getByRole('button', { name: 'More' }).click();
  await menu(p).getByTestId('settings-menu').click();
  await expect(panel(p).getByRole('switch', { name: 'Draw with finger' })).toHaveAttribute('aria-checked', 'true');
  await panel(p).getByTestId('follow-menu').click();
  await expect(panel(p).getByRole('switch', { name: 'Dim outside the followed view' })).toHaveAttribute('aria-checked', 'false');
  await panel(p).getByRole('button', { name: /^Back to/ }).click();
  await panel(p).getByTestId('palette-menu').click();
  await expect(panel(p).getByRole('switch', { name: 'Floating palette' })).toHaveAttribute('aria-checked', 'true');
  // and the other way: switched in the note, shown in the list
  await panel(p).getByRole('switch', { name: 'Floating palette' }).click();
  await done(p);
  await p.goto(BASE + '#');
  await p.getByRole('button', { name: 'Settings' }).click();
  await panel(p).getByTestId('palette-menu').click();
  await expect(panel(p).getByRole('switch', { name: 'Floating palette' })).toHaveAttribute('aria-checked', 'false');
  expect(errors).toEqual([]);
  await ctx.close();
});

for (const [w, h] of SIZES) {
  test(`Settings menu fits at ${w}x${h}`, async ({ browser }) => {
    const { ctx, page: p } = await device(browser, 'laptop', { width: w, height: h });
    expect(await noOverflow(p)).toBe(true);
    await expect(p.getByRole('button', { name: 'Settings' })).toBeVisible();
    await p.getByRole('button', { name: 'Settings' }).click();
    await expect(panel(p).getByText('Version')).toBeVisible();
    await fits(p, '.spanel');
    await p.screenshot({ path: `${SHOTS}/list-settings-${w}x${h}.png` });
    await panel(p).getByTestId('palette-menu').click();
    await fits(p, '.spanel');
    await p.screenshot({ path: `${SHOTS}/list-settings-palette-${w}x${h}.png` });
    await panel(p).getByRole('button', { name: /^Back to/ }).click();
    await panel(p).getByTestId('pens-menu').click();
    await fits(p, '.spanel');
    await panel(p).locator('button[data-preset]').first().click();
    await expect(p.locator('.menu.editor')).toBeVisible();
    await fits(p, '.spanel');
    await fits(p);
    await p.screenshot({ path: `${SHOTS}/list-settings-pens-${w}x${h}.png` });
    await p.keyboard.press('Escape');   // the editor
    await done(p);
    await p.getByRole('button', { name: 'Settings' }).click();
    await panel(p).getByRole('button', { name: 'Help' }).click();
    await expect(p.getByTestId('help')).toContainText('Note actions');
    await expect(p.getByTestId('help')).toContainText('Settings');
    await p.screenshot({ path: `${SHOTS}/list-settings-help-${w}x${h}.png` });
    expect(errors).toEqual([]);
    await ctx.close();
  });
}

let A: Awaited<ReturnType<typeof device>>, B: Awaited<ReturnType<typeof device>>;

test('row menu: rename, page kind and background reach a second device live', async ({ browser }) => {
  A = await device(browser, 'ipad');
  B = await device(browser, 'laptop');
  // B has the note Beta open; A changes it from the list
  await B.page.goto(BASE + '#n=n2');
  await expect.poll(() => B.page.evaluate('window.__jw ? 1 : 0')).toBe(1);
  const p = A.page;
  await expect(rowOf(p, 'Beta').getByRole('button', { name: 'Note actions' })).toBeVisible();
  await expect(rowOf(p, 'Beta').getByRole('button', { name: /Move|Rename|Delete/ })).toHaveCount(0);   // the old icons are gone
  await rowOf(p, 'Beta').getByRole('button', { name: 'Note actions' }).click();
  await expect(menu(p).getByRole('button', { name: 'Export PDF' })).toBeVisible();
  await p.screenshot({ path: `${SHOTS}/list-note-menu-1366x1024.png` });
  await menu(p).getByRole('button', { name: 'Rename', exact: true }).click();
  await p.locator('.modal input').fill('Beta renamed');
  await p.locator('.modal').getByRole('button', { name: 'Add date' }).click();   // the note's date goes first, once
  await p.locator('.modal').getByRole('button', { name: 'Add date' }).click();
  await expect(p.locator('.modal input')).toHaveValue(/^\d{2}-\d{2}-\d{2} Beta renamed$/);
  await p.screenshot({ path: `${SHOTS}/rename-add-date-1366x1024.png` });
  await p.locator('.modal input').fill('Beta renamed');
  await p.locator('.modal button[type=submit]').click();
  await expect(rowOf(p, 'Beta renamed')).toHaveCount(1);
  await expect(B.page.getByTestId('note-title')).toHaveText('Beta renamed');

  await rowOf(p, 'Beta renamed').getByRole('button', { name: 'Note actions' }).click();
  await menu(p).getByRole('button', { name: 'Infinite canvas' }).click();
  await expect.poll(async () => (await stateOf(B.page, 'n2')).pages).toBe('infinite');
  await rowOf(p, 'Beta renamed').getByRole('button', { name: 'Note actions' }).click();
  await menu(p).getByRole('button', { name: 'Background…' }).click();
  await p.screenshot({ path: `${SHOTS}/list-note-menu-bg-1366x1024.png` });
  await menu(p).getByRole('button', { name: 'Grid' }).click();
  await menu(p).getByRole('button', { name: 'Line spacing larger' }).click();
  await expect(menu(p).getByTestId('bg-gap')).toHaveText('22 pt');
  await expect.poll(async () => { const m = await stateOf(B.page, 'n2'); return [m.bg, m.bgGap, m.pages]; }).toEqual(['grid', 22, 'infinite']);
  // B's note view shows it: its Background menu has Grid on
  await B.page.getByRole('button', { name: 'More' }).click();
  await menu(B.page).getByRole('button', { name: 'Page style…' }).click();
  await expect(menu(B.page).getByRole('button', { name: 'Grid' })).toHaveAttribute('aria-pressed', 'true');
  await expect(menu(B.page).getByTestId('bg-gap')).toHaveText('22 pt');
  await B.page.getByTestId('status').click();
  // back to A4 pages; B follows
  await p.locator('h1').click();
  await rowOf(p, 'Beta renamed').getByRole('button', { name: 'Note actions' }).click();
  await menu(p).getByRole('button', { name: 'A4 pages' }).click();
  await expect.poll(async () => (await stateOf(B.page, 'n2')).pages).toBe('a4');
  expect(errors).toEqual([]);
});

test('row menu: move to a folder and delete to the trash', async () => {
  const p = A.page;
  await rowOf(p, 'Alpha').getByRole('button', { name: 'Note actions' }).click();
  await menu(p).getByRole('button', { name: 'Move to folder' }).click();
  await p.locator('.choices button', { hasText: /^Lab$/ }).click();
  await expect(rowOf(p, 'Alpha')).toHaveCount(0);
  await rowOf(p, 'Beta renamed').getByRole('button', { name: 'Note actions' }).click();
  await menu(p).getByRole('button', { name: 'Delete' }).click();
  await p.locator('.modal .danger').click();
  await expect(rowOf(p, 'Beta renamed')).toHaveCount(0);
  await p.getByRole('button', { name: 'Trash' }).click();
  await expect(p.locator('li.trashed .title')).toHaveText(['Beta renamed']);
  await p.getByRole('button', { name: 'Restore' }).click();
  await p.getByRole('button', { name: 'Trash' }).click();
  await expect(rowOf(p, 'Beta renamed')).toHaveCount(1);
  expect(errors).toEqual([]);
});

/** The drawing operators in the first page of a PDF, as text. */
async function pageOps(path: string) {
  const doc = await PDFDocument.load(readFileSync(path));
  const c = doc.getPage(0).node.Contents();
  const streams = c instanceof PDFArray ? c.asArray().map(r => doc.context.lookup(r)) : [c];
  return streams.map(s => Buffer.from(decodePDFRawStream(s as PDFRawStream).decode()).toString('latin1')).join('\n');
}

test('export from the list fetches the latest ops first; offline it says so', async ({ browser }) => {
  const p = A.page;
  // B writes a stroke in Alpha-less note n2; A is on the list and does not get its ops
  await B.page.goto(BASE + '#n=n2');
  await expect.poll(() => B.page.evaluate('window.__jw ? 1 : 0')).toBe(1);
  await B.page.getByRole('button', { name: 'Blue pen' }).click();
  await stroke(B.page, [[300, 300], [360, 340], [420, 300], [480, 340]]);
  await expect.poll(() => B.page.evaluate('window.__jw.visibleIds().length')).toBe(1);
  await expect(B.page.getByTestId('status')).toHaveClass(/synced/);
  const opsHere = () => p.evaluate(async () => await new Promise<number>(res => {
    const r = indexedDB.open('just-write'); r.onsuccess = () => { const g = r.result.transaction('ops').objectStore('ops').count(); g.onsuccess = () => res(g.result); };
  }));
  expect(await opsHere()).toBe(0);

  await rowOf(p, 'Beta renamed').getByRole('button', { name: 'Note actions' }).click();
  const dl = p.waitForEvent('download');
  await menu(p).getByRole('button', { name: 'Export PDF' }).click();
  await p.getByRole('button', { name: 'Export', exact: true }).click();   // the note has a background: asks first
  const d = await dl;
  expect(d.suggestedFilename()).toBe('Beta renamed.pdf');
  await d.saveAs(`${OUT}/list-online.pdf`);
  expect(await opsHere()).toBeGreaterThan(0);
  expect(await pageOps(`${OUT}/list-online.pdf`)).toMatch(/\bRG\b/);   // a stroke colour is set: the stroke is in the PDF
  await expect(p.getByTestId('toast')).toHaveCount(0);

  // another stroke from B, and A goes offline: the export has what A has and says so
  await stroke(B.page, [[300, 500], [360, 540], [420, 500]]);
  await expect.poll(() => B.page.evaluate('window.__jw.visibleIds().length')).toBe(2);
  await expect(B.page.getByTestId('status')).toHaveClass(/synced/);
  await A.ctx.setOffline(true);
  await expect(p.getByTestId('status')).toHaveClass(/offline/);
  await rowOf(p, 'Beta renamed').getByRole('button', { name: 'Note actions' }).click();
  const dl2 = p.waitForEvent('download');
  await menu(p).getByRole('button', { name: 'Export PDF' }).click();
  await p.getByRole('button', { name: 'Export', exact: true }).click();
  await expect(p.getByTestId('toast')).toHaveText('Offline: exporting what this device has.');
  const d2 = await dl2;
  await d2.saveAs(`${OUT}/list-offline.pdf`);
  const on = (await pageOps(`${OUT}/list-online.pdf`)).split(/\bRG\b/).length, off = (await pageOps(`${OUT}/list-offline.pdf`)).split(/\bRG\b/).length;
  expect(off).toBe(on);   // the second stroke is not in it
  await A.ctx.setOffline(false);
  expect(errors).toEqual([]);
});

for (const [w, h] of SIZES) {
  test(`row menu fits at ${w}x${h}`, async ({ browser }) => {
    const { ctx, page: p } = await device(browser, 'laptop', { width: w, height: h });
    expect(await noOverflow(p)).toBe(true);
    const row = p.locator('ul.notes li:not(.crumbs):not(.footer):not(.folder)').last();
    await row.getByRole('button', { name: 'Note actions' }).click();
    await expect(menu(p).getByRole('button', { name: 'Export PDF' })).toBeVisible();
    await fits(p);
    await p.screenshot({ path: `${SHOTS}/list-note-menu-${w}x${h}.png` });
    await menu(p).getByRole('button', { name: 'Background…' }).click();
    await fits(p);
    await p.screenshot({ path: `${SHOTS}/list-note-menu-bg-${w}x${h}.png` });
    expect(errors).toEqual([]);
    await ctx.close();
  });
}

test('long press shows the names of the gear and the ⋯ button, and does not press them', async ({ browser }) => {
  const { ctx, page: p } = await device(browser, 'laptop', { width: 412, height: 915 });
  await p.waitForTimeout(500);   // press-name.ts is loaded once the list is on screen
  for (const [btn, name] of [[p.getByRole('button', { name: 'Settings' }), 'Settings'],
    [p.getByRole('button', { name: 'Note actions' }).first(), 'Note actions']] as const) {
    const b = (await btn.boundingBox())!;
    await p.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await p.mouse.down();
    await expect(p.getByTestId('press-name')).toHaveText(name, { timeout: 2000 });
    await p.mouse.up();
    await p.waitForTimeout(600);
    await expect(p.locator('.menu')).toHaveCount(0);
  }
  expect(errors).toEqual([]);
  await ctx.close();
});

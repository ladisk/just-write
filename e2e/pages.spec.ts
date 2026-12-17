// End-to-end for page actions (insert, duplicate, delete, clear, undo), line spacing, fit width
// and the view locks. A real server on a temp data dir, two devices.
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 20000 + Math.floor(Math.random() * 20000);
const BASE = `http://127.0.0.1:${PORT}/write/`;
const SHOTS = 'test-results/screens';
let dir: string, server: ChildProcess;
const links: Record<string, string> = {};
const errors: string[] = [];

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'jw-e2e-pages-'));
  mkdirSync(SHOTS, { recursive: true });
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
const jw = (p: Page, expr: string) => p.evaluate(`window.__jw ? (${expr}) : null`) as Promise<any>;
const ids = (p: Page) => jw(p, 'window.__jw.ink().pageIds') as Promise<string[]>;
const visible = (p: Page) => jw(p, 'window.__jw.visibleIds().length') as Promise<number>;
async function draw(p: Page, x: number, y: number) {
  await p.mouse.move(x, y); await p.mouse.down();
  for (let i = 1; i <= 10; i++) await p.mouse.move(x + i * 10, y + Math.sin(i) * 12);
  await p.mouse.up();
}
async function pageAction(p: Page, name: string) {
  await p.getByRole('button', { name: 'More' }).click();
  await p.getByTestId('page-menu').click();
  await p.getByRole('button', { name, exact: true }).click();
}
/** Scrolls so that page i is at the middle of the view. */
async function toPage(p: Page, i: number) {
  const d = await jw(p, 'window.__jw.ink()');
  const L = await jw(p, `(() => { const s = window.__jw.state.layout(); return { top: s.top(${i}), h: s.heights[${i}] }; })()`);
  const [, y] = await jw(p, `window.__jw.ink().toScreen(0, ${L.top + L.h / 2})`);
  await p.mouse.move(d.W / 2, d.H / 2);
  await p.mouse.wheel(0, y - (d.H + 57) / 2);
  await expect.poll(() => jw(p, 'window.__jw.ink().oy')).not.toBe(d.oy);
}

let A: { ctx: BrowserContext; page: Page }, B: { ctx: BrowserContext; page: Page };

test('insert, duplicate, delete and clear pages; undo; the other device follows', async ({ browser }) => {
  A = await device(browser, 'ipad');
  const p = A.page;
  await p.getByRole('button', { name: '+ New note' }).click();
  await expect(p).toHaveURL(/#n=/);
  const hash = new URL(p.url()).hash;
  await draw(p, 300, 300);
  await expect.poll(() => ids(p)).toEqual(['#0', '#1']);

  await p.getByRole('button', { name: 'More' }).click();
  await p.screenshot({ path: `${SHOTS}/note-more-1366x1024.png` });
  await p.getByTestId('page-menu').click();
  await expect(p.getByTestId('page-head')).toHaveText('Page 1 of 2');
  await p.screenshot({ path: `${SHOTS}/note-page-menu-1366x1024.png` });
  await p.getByRole('button', { name: 'Insert page below', exact: true }).click();
  await expect.poll(async () => (await ids(p)).length).toBe(3);
  const inserted = (await ids(p))[1];
  expect(inserted).toMatch(/^ipad:/);
  await p.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => ids(p)).toEqual(['#0', '#1']);
  await p.getByRole('button', { name: 'Redo' }).click();
  await expect.poll(() => ids(p)).toEqual(['#0', inserted, '#1']);

  // duplicate page 1: the copy sits at the same place on the new page
  const y0 = await jw(p, 'window.__jw.state.visible()[0].stroke.p[1]');
  await pageAction(p, 'Duplicate page');
  await expect.poll(() => visible(p)).toBe(2);
  const L = await ids(p);
  expect(L).toHaveLength(4);
  expect(L[2]).toBe(inserted);
  const tops = await jw(p, 'window.__jw.state.layout().tops');
  const copyY = await jw(p, `window.__jw.state.visible().find(e => e.id !== window.__jw.state.visible()[0].id).stroke.p[1]`);
  expect(copyY - tops[1]).toBeCloseTo(y0 - tops[0], 1);

  // the other device gets the same pages
  B = await device(browser, 'laptop');
  await B.page.goto(links.laptop.split('#')[0] + hash);
  await expect.poll(() => ids(B.page)).toEqual(L);
  await expect.poll(() => visible(B.page)).toBe(2);

  // clear page 1 (the page in view), then undo
  await pageAction(p, 'Clear page');
  await expect.poll(() => visible(p)).toBe(1);
  await p.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => visible(p)).toBe(2);

  // delete page 2 (the copy): its stroke goes, later pages move up; undo brings both back
  await toPage(p, 1);
  await pageAction(p, 'Delete page');
  await expect.poll(() => ids(p)).toEqual(['#0', inserted, '#1']);
  expect(await visible(p)).toBe(1);
  await expect.poll(() => ids(B.page)).toEqual(['#0', inserted, '#1']);
  await p.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => ids(p)).toEqual(L);
  await expect.poll(() => visible(p)).toBe(2);

  // clear all pages, then undo
  await pageAction(p, 'Clear all pages');
  await expect.poll(() => visible(p)).toBe(0);
  await expect.poll(() => visible(B.page)).toBe(0);
  await p.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => visible(B.page)).toBe(2);
});

test('a stroke drawn on an inserted page stays there on both devices', async () => {
  const p = A.page;
  await toPage(p, 2);   // the empty inserted page
  const before = await visible(p);
  await draw(p, 400, 500);
  await expect.poll(() => visible(B.page)).toBe(before + 1);
  const op = await jw(p, `(() => { const s = window.__jw.state; const e = s.visible().at(-1); return { owner: s.ownerOf(e.id), y: e.stroke.p[1] }; })()`);
  expect(op.owner).toBe((await ids(p))[2]);
  const onB = await jw(B.page, `window.__jw.state.visible().at(-1).stroke.p[1]`);
  expect(onB).toBeCloseTo(op.y, 1);
});

test('fit width, back, and the view locks', async () => {
  const p = A.page;
  const W = (await jw(p, 'window.__jw.ink()')).W;
  await p.getByRole('button', { name: 'More' }).click();
  await p.getByRole('button', { name: 'Fit width' }).click();
  await expect.poll(() => jw(p, 'window.__jw.ink().s')).toBeCloseTo(W / 595, 3);
  // Fit width again goes back to the zoom before, and once more to fit width
  const before = await jw(p, 'window.__jw.ink().s');
  const fitBtn = async () => { await p.getByRole('button', { name: 'More' }).click(); await p.getByRole('button', { name: 'Fit width' }).click(); };
  await fitBtn();
  await expect.poll(() => jw(p, 'window.__jw.ink().s')).not.toBeCloseTo(before, 3);
  await fitBtn();
  await expect.poll(() => jw(p, 'window.__jw.ink().s')).toBeCloseTo(W / 595, 3);

  // zoom lock: Ctrl + wheel does not zoom; pan lock: no sideways scroll
  await p.getByRole('button', { name: 'More' }).click();
  await p.getByRole('switch', { name: 'Lock zoom' }).click();
  await expect(p.getByRole('switch', { name: 'Lock zoom' })).toHaveAttribute('aria-checked', 'true');   // the menu stays open
  await p.getByRole('switch', { name: 'Scroll up and down only' }).click();
  expect(await jw(p, 'window.__jw.locks()')).toEqual({ zoom: true, pan: true });   // the note's own values
  expect(await p.evaluate(() => [localStorage.getItem('jw-zoom-lock'), localStorage.getItem('jw-pan-lock')])).toEqual([null, null]);   // the defaults stay
  const s0 = await jw(p, 'window.__jw.ink().s'), ox0 = await jw(p, 'window.__jw.ink().ox');
  await p.mouse.move(700, 600);   // off the open menu, over the page
  await p.keyboard.down('Control'); await p.mouse.wheel(0, -200); await p.keyboard.up('Control');
  await p.mouse.wheel(150, 0);
  await p.waitForTimeout(250);
  expect(await jw(p, 'window.__jw.ink().s')).toBe(s0);
  expect(await jw(p, 'window.__jw.ink().ox')).toBe(ox0);
  await expect(p.getByRole('switch', { name: 'Lock zoom' })).toHaveAttribute('aria-checked', 'true');
  await p.getByRole('switch', { name: 'Lock zoom' }).click();
  await p.mouse.move(700, 600);
  await p.keyboard.down('Control'); await p.mouse.wheel(0, -200); await p.keyboard.up('Control');
  await expect.poll(() => jw(p, 'window.__jw.ink().s')).toBeGreaterThan(s0);
  await expect(p.locator('.zoom-label')).toBeVisible();
  await expect(p.locator('.zoom-label')).toHaveCount(0, { timeout: 3000 });
});

test('a switch in the More menu keeps the menu open and shows its new state', async () => {
  const p = A.page;
  if (await p.locator('.menu').count()) { await p.getByRole('button', { name: 'More' }).click(); await p.waitForTimeout(900); }   // the last test left it open
  await p.getByRole('button', { name: 'More' }).click();
  const sw = p.getByRole('switch', { name: 'Lock zoom' }), before = await sw.getAttribute('aria-checked');
  await sw.click();
  await expect(p.locator('.menu')).toBeVisible();
  await expect(sw).toHaveAttribute('aria-checked', before === 'true' ? 'false' : 'true');
  await sw.click();
  await expect(sw).toHaveAttribute('aria-checked', before!);
  await expect(p.locator('.menu')).toBeVisible();
  await p.getByTestId('status').click();   // closes the menu
});

test('line spacing and width of the background, on both devices', async () => {
  const p = A.page;
  await p.getByRole('button', { name: 'More' }).click();
  await p.getByRole('button', { name: 'Page style…' }).click();
  await p.locator('.bgmenu').getByRole('button', { name: 'Lined' }).click();
  await expect(p.getByTestId('bg-gap')).toHaveText('24 pt');
  await expect(p.getByTestId('bg-w')).toHaveText('thin');
  await p.getByRole('button', { name: 'Line spacing larger' }).click();
  await expect(p.getByTestId('bg-gap')).toHaveText('26 pt');
  await p.getByRole('button', { name: 'Line width larger' }).click();
  await expect(p.getByTestId('bg-w')).toHaveText('0.5 pt');
  await p.screenshot({ path: `${SHOTS}/note-background-1366x1024.png` });
  await expect.poll(() => B.page.evaluate(async () => {
    const r = indexedDB.open('just-write');
    const d: IDBDatabase = await new Promise(res => { r.onsuccess = () => res(r.result); });
    const all: any[] = await new Promise(res => { const q = d.transaction('notes').objectStore('notes').getAll(); q.onsuccess = () => res(q.result); });
    return all.map(n => [n.bg, n.bgGap, n.bgW]).find(x => x[0] === 'lined');
  })).toEqual(['lined', 26, 0.5]);
  await p.getByRole('button', { name: 'Default spacing and width' }).click();
  await expect(p.getByTestId('bg-gap')).toHaveText('24 pt');
  await p.getByTestId('status').click();   // closes the menu (a tap on the canvas would draw)
});

test('page numbers: switched on in Page style, drawn on every page, on both devices, kept after a reload', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 1024 } });
  const init = () => { localStorage.setItem('jw-follow', 'off'); localStorage.setItem('jw-tip-seen', '1'); };   // the tip would cover the number
  await ctx.addInitScript(init);
  const p = await ctx.newPage();
  await p.goto(links.ipad);
  await expect(p.getByTestId('status')).toHaveClass(/synced/);
  await p.getByRole('button', { name: '+ New note' }).click();
  await expect(p).toHaveURL(/#n=/);
  const ctxB = await browser.newContext({ viewport: { width: 1366, height: 1024 } });
  await ctxB.addInitScript(init);
  const q = await ctxB.newPage();
  await q.goto(links.laptop);
  await expect(q.getByTestId('status')).toHaveClass(/synced/);
  await q.goto(BASE + new URL(p.url()).hash);
  // dark pixels where the number of page 1 is: the page's bottom centre, scrolled into view
  const show = (x: Page) => x.mouse.move(600, 500).then(() => x.mouse.wheel(0, 1300)).then(() => x.waitForTimeout(300));
  const dark = (x: Page) => x.evaluate(() => {
    const k = (window as any).__jw.ink(), dpr = devicePixelRatio, c = document.querySelector('canvas.ink') as HTMLCanvasElement;
    const cx = k.ox + 297.5 * k.s, y = k.oy + (24 + 842 - 20) * k.s;   // the baseline of the number
    if (y < 100 || y > innerHeight) return -1;   // not in view
    const d = c.getContext('2d')!.getImageData((cx - 12) * dpr, (y - 12 * k.s) * dpr, 24 * dpr, 13 * k.s * dpr).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] < 190) n++;
    return n;
  });
  await show(p); await show(q);
  expect([await dark(p), await dark(q)]).toEqual([0, 0]);   // off by default
  const menu = async () => { await p.getByRole('button', { name: 'More' }).click(); await p.getByRole('button', { name: 'Page style…' }).click(); };
  await menu();
  const sw = p.getByRole('switch', { name: 'Page numbers' });
  await expect(sw).toHaveAttribute('aria-checked', 'false');
  await sw.click();
  await expect(sw).toHaveAttribute('aria-checked', 'true');
  await p.screenshot({ path: `${SHOTS}/page-numbers-menu.png` });
  await p.getByTestId('status').click();   // closes the menu
  await expect.poll(() => dark(p)).toBeGreaterThan(5);
  await expect.poll(() => dark(q)).toBeGreaterThan(5);
  await p.screenshot({ path: `${SHOTS}/page-numbers.png` });
  await q.reload();
  await expect.poll(() => jw(q, '1')).toBe(1);
  await show(q);
  await expect.poll(() => dark(q)).toBeGreaterThan(5);
  // no pages on an infinite canvas: no switch
  await menu();
  await p.getByRole('button', { name: 'Infinite canvas' }).click();
  await expect(sw).toHaveCount(0);
  await p.getByRole('button', { name: 'A4 pages' }).click();
  await sw.click();
  await p.getByTestId('status').click();
  await show(p);
  await expect.poll(() => dark(q)).toBe(0);
  await ctxB.close(); await ctx.close();
});

test('Settings > Defaults: page numbers in new notes; a note made before stays as it is', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 1024 } });
  const p = await ctx.newPage();
  await p.goto(links.ipad);
  await expect(p.getByTestId('status')).toHaveClass(/synced/);
  const make = async () => {
    const was = p.url();
    await p.getByRole('button', { name: '+ New note' }).click();
    await expect(p).toHaveURL(/#n=/);
    expect(p.url()).not.toBe(was);
    return new URL(p.url()).hash;
  };
  const numbers = async (on: boolean) => {
    await expect.poll(() => jw(p, '1')).toBe(1);
    await p.getByRole('button', { name: 'More' }).click();
    await p.getByRole('button', { name: 'Page style…' }).click();
    await expect(p.getByRole('switch', { name: 'Page numbers' })).toHaveAttribute('aria-checked', String(on));
    await p.getByTestId('status').click();   // closes the menu
  };
  const before = await make();
  await numbers(false);
  await p.getByRole('button', { name: 'Back to notes' }).click();
  await p.getByRole('button', { name: 'Settings' }).click();
  await p.getByTestId('defaults-menu').click();
  await p.getByRole('switch', { name: 'Page numbers in new notes' }).click();
  await p.screenshot({ path: `${SHOTS}/defaults-page-numbers.png` });
  await p.getByRole('button', { name: 'Back to Settings' }).click();
  await expect(p.getByTestId('defaults-menu')).toContainText('Page numbers');
  await p.getByRole('button', { name: 'Done' }).click();
  const after = await make();
  await numbers(true);
  await p.goto(BASE + before);
  await numbers(false);
  // the new note has them on another device too
  const ctxB = await browser.newContext({ viewport: { width: 1366, height: 1024 } }), q = await ctxB.newPage();
  await q.goto(links.laptop);
  await expect(q.getByTestId('status')).toHaveClass(/synced/);
  await q.goto(BASE + after);
  await expect.poll(() => jw(q, '1')).toBe(1);
  await q.getByRole('button', { name: 'More' }).click();
  await q.getByRole('button', { name: 'Page style…' }).click();
  await expect(q.getByRole('switch', { name: 'Page numbers' })).toHaveAttribute('aria-checked', 'true');
  await ctxB.close(); await ctx.close();
});

test('infinite canvas hides the page actions; menus fit on an iPad in portrait', async ({ browser }) => {
  const p = A.page;
  await p.getByRole('button', { name: 'More' }).click();
  await p.getByRole('button', { name: 'Page style…' }).click();
  await p.getByRole('button', { name: 'Infinite canvas' }).click();
  await p.getByTestId('status').click();   // closes the menu
  await p.getByRole('button', { name: 'More' }).click();
  await expect(p.getByTestId('page-menu')).toHaveCount(0);
  await p.getByRole('button', { name: 'Page style…' }).click();
  await p.getByRole('button', { name: 'A4 pages' }).click();
  await p.getByTestId('status').click();   // closes the menu

  const P = await device(browser, 'laptop', { width: 820, height: 1180 });
  await P.page.locator('ul.notes li .open').first().click();
  await expect(P.page).toHaveURL(/#n=/);
  await P.page.getByRole('button', { name: 'More' }).click();
  const box = await P.page.locator('.menu').boundingBox();
  expect(box!.x + box!.width).toBeLessThanOrEqual(820);
  expect(box!.y + box!.height).toBeLessThanOrEqual(1180);
  await P.page.screenshot({ path: `${SHOTS}/note-more-820x1180.png` });
  await P.page.getByTestId('page-menu').click();
  await P.page.screenshot({ path: `${SHOTS}/note-page-menu-820x1180.png` });
  await P.page.getByTestId('status').click();
  await P.page.getByRole('button', { name: 'More' }).click();
  await P.page.getByRole('button', { name: 'Page style…' }).click();
  const bb = await P.page.locator('.bgmenu').boundingBox();
  expect(bb!.x + bb!.width).toBeLessThanOrEqual(820);
  await P.page.screenshot({ path: `${SHOTS}/note-background-820x1180.png` });
  await P.ctx.close();
  expect(errors).toEqual([]);
});

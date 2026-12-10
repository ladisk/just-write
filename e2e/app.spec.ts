// End-to-end: a real server on a temp data dir, two devices (two browser contexts, two keys).
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';

const PORT = 20000 + Math.floor(Math.random() * 20000);
const BASE = `http://127.0.0.1:${PORT}/write/`;
const SHOTS = 'test-results/screens';
let dir: string, server: ChildProcess;
const links: Record<string, string> = {};
const errors: string[] = [];

function key(name: string) {
  return execFileSync(process.execPath, ['scripts/key.ts', name], { env: { ...process.env, DATA_DIR: dir, PUBLIC_URL: BASE } }).toString().trim();
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'jw-e2e-'));
  mkdirSync(SHOTS, { recursive: true });
  for (const n of ['ipad', 'laptop', 'bot']) links[n] = key(n);
  server = spawn(process.execPath, ['server/main.ts'], { env: { ...process.env, PORT: String(PORT), DATA_DIR: dir, BASE_PATH: '/write' } });
  await new Promise<void>(res => server.stdout!.on('data', d => { if (String(d).includes('just-write on')) res(); }));
});
test.afterAll(() => { server?.kill(); rmSync(dir, { recursive: true, force: true }); });

async function device(browser: Browser, name: string, viewport = { width: 1366, height: 1024 }, follow = true) {
  const ctx = await browser.newContext({ viewport });
  if (!follow) await ctx.addInitScript(() => localStorage.setItem('jw-follow', 'off'));
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push(`${name}: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error') errors.push(`${name}: ${m.text()}`); });
  await page.goto(links[name]);
  await expect(page).not.toHaveURL(/key=/);
  await expect(page.getByTestId('status')).toHaveClass(/synced/);
  return { ctx, page };
}

const jw = (p: Page, expr: string) => p.evaluate(`window.__jw ? (${expr}) : null`) as Promise<any>;
const visible = (p: Page) => jw(p, 'window.__jw.visibleIds().length');

async function draw(p: Page, x: number, y: number, opts: { hold?: () => Promise<void> } = {}) {
  await p.mouse.move(x, y);
  await p.mouse.down();
  for (let i = 1; i <= 12; i++) await p.mouse.move(x + i * 8, y + Math.sin(i) * 10);
  if (opts.hold) await opts.hold();
  await p.mouse.up();
}

let A: { ctx: BrowserContext; page: Page }, B: { ctx: BrowserContext; page: Page }, noteHash = '';

test('setup link, notes list and a new note', async ({ browser }) => {
  A = await device(browser, 'ipad');
  await expect(A.page.getByText('No notes yet.')).toBeVisible();
  await A.page.screenshot({ path: `${SHOTS}/list-empty-1366x1024.png` });
  await A.page.getByRole('button', { name: '+ New note' }).click();
  await expect(A.page).toHaveURL(/#n=/);
  noteHash = new URL(A.page.url()).hash;
  await expect.poll(() => jw(A.page, 'window.__jw.ink().pages')).toBe(1);

  B = await device(browser, 'laptop');
  await expect(B.page.locator('ul.notes li .title')).toHaveCount(1);
  await B.page.locator('ul.notes li .open').click();
  await expect(B.page).toHaveURL(new RegExp(noteHash));
  await expect(B.page.getByTestId('status')).toHaveClass(/synced/);
});

test('a stroke appears on the other device, live and as an op; undo removes it', async () => {
  await draw(A.page, 300, 300, {
    hold: async () => { await expect.poll(() => jw(B.page, 'window.__jw.ink().remote')).toBe(1); },
  });
  await expect.poll(() => visible(B.page)).toBe(1);
  await expect.poll(() => jw(B.page, 'window.__jw.ink().remote')).toBe(0);
  expect(await visible(A.page)).toBe(1);
  await expect(A.page.getByTestId('status')).toHaveClass(/synced/);

  await A.page.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => visible(B.page)).toBe(0);
  await A.page.getByRole('button', { name: 'Redo' }).click();
  await expect.poll(() => visible(B.page)).toBe(1);
});

test('highlighter and eraser', async () => {
  await A.page.getByRole('button', { name: 'Highlighter' }).click();
  await draw(A.page, 300, 420);
  await expect.poll(() => visible(B.page)).toBe(2);
  await A.page.getByRole('button', { name: 'Stroke eraser' }).click();
  await A.page.mouse.move(340, 380); await A.page.mouse.down();
  await A.page.mouse.move(340, 460, { steps: 10 }); await A.page.mouse.up();   // crosses only the highlighter
  await expect.poll(() => visible(B.page)).toBe(1);
  await A.page.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => visible(B.page)).toBe(2);
  await A.page.getByRole('button', { name: 'Blue pen' }).click();
});

test('state persists over a reload', async () => {
  await B.page.reload();
  await expect.poll(() => visible(B.page)).toBe(2);
  await expect(B.page.getByTestId('status')).toHaveClass(/synced/);
});

test('a stroke drawn offline is sent when back online', async () => {
  await A.ctx.setOffline(true);
  await expect(A.page.getByTestId('status')).toHaveClass(/offline/);
  await draw(A.page, 300, 560);
  expect(await visible(A.page)).toBe(3);
  await A.page.waitForTimeout(500);
  expect(await visible(B.page)).toBe(2);
  await A.ctx.setOffline(false);
  await expect.poll(() => visible(B.page), { timeout: 15_000 }).toBe(3);
  await expect(A.page.getByTestId('status')).toHaveClass(/synced/, { timeout: 15_000 });
  await A.page.screenshot({ path: `${SHOTS}/note-default-1366x1024.png` });
});

test('stress: 3000 strokes, wheel scrolling, no errors', async () => {
  // a third device sends 3000 handwriting-like strokes over 10 pages
  const note = noteHash.slice(3);
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/write/api/ws`);
  await new Promise(res => ws.on('open', res));
  ws.send(JSON.stringify({ t: 'auth', key: links.bot.split('#key=')[1] }));
  let seed = 1;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const ops = [];
  for (let n = 0; n < 3000; n++) {
    const pg = n % 10, x = 30 + rnd() * 505, y = 24 + pg * 866 + 30 + rnd() * 782;
    const p: number[] = [], len = 20 + rnd() * 25, f = 0.3 + rnd() * 0.4, a = 3 + rnd() * 5;
    for (let i = 0; i <= 30; i++) p.push(Math.round((x + i / 30 * len) * 100) / 100, Math.round((y + Math.sin(i * f * 2) * a) * 100) / 100);
    ops.push({ id: `bot:${n + 1}`, t: 'add', stroke: { tool: 'pen', color: '#111111', w: 1.6, p } });
  }
  ws.send(JSON.stringify({ t: 'ops', note, ops }));
  await expect.poll(() => visible(A.page), { timeout: 30_000 }).toBe(3003);
  await expect.poll(() => visible(B.page), { timeout: 30_000 }).toBe(3003);
  ws.close();
  expect(await jw(A.page, 'window.__jw.ink().pages')).toBe(11);

  await A.page.mouse.move(600, 600);
  await jw(A.page, 'window.__jw.ink().frameMax');
  const t0 = Date.now();
  for (let i = 0; i < 60; i++) { await A.page.mouse.wheel(0, 300); }
  for (let i = 0; i < 30; i++) { await A.page.mouse.wheel(0, -500); }
  await A.page.keyboard.down('Control');
  await A.page.mouse.wheel(0, 200);
  await A.page.keyboard.up('Control');
  await A.page.waitForTimeout(300);
  console.log(`wheel scrolling: ${Date.now() - t0} ms for 91 wheel events, slowest frame ${(await jw(A.page, 'window.__jw.ink().frameMax')).toFixed(1)} ms`);

  // opening the full note again from IndexedDB
  const t1 = Date.now();
  await A.page.reload();
  await expect.poll(() => visible(A.page)).toBe(3003);
  console.log(`reload of a 3003-stroke note: ${Date.now() - t1} ms`);
  expect(errors).toEqual([]);
});

test('the app shell opens offline (service worker)', async ({ browser }) => {
  const d = await device(browser, 'bot');
  await d.page.evaluate(() => navigator.serviceWorker.ready);
  await d.page.reload();   // controlled by the worker from here on
  await d.ctx.setOffline(true);
  await d.page.reload();
  await expect(d.page.locator('ul.notes li .title')).toHaveCount(1);
  await expect(d.page.getByTestId('status')).toHaveClass(/offline/);
  await d.ctx.close();
});

test('a note opens where this device left it: back to the list and in, and after a reload', async ({ browser }) => {
  const d = await device(browser, 'bot', undefined, false), p = d.page;
  await p.locator('ul.notes li .title').first().click();
  await expect.poll(() => visible(p)).toBe(3003);
  const top = await jw(p, 'window.__jw.ink().oy');
  await p.mouse.move(600, 600);
  for (let i = 0; i < 8; i++) await p.mouse.wheel(0, 400);
  await p.keyboard.down('Control'); await p.mouse.wheel(0, -200); await p.keyboard.up('Control');
  await p.waitForTimeout(800);   // written half a second after the view stops
  const left = await jw(p, '(({ s, ox, oy }) => ({ s, ox, oy }))(window.__jw.ink())');
  expect(left.oy).toBeLessThan(top - 1000);
  const near = async () => {
    await expect.poll(() => visible(p)).toBe(3003);
    const v = await jw(p, '(({ s, ox, oy }) => ({ s, ox, oy }))(window.__jw.ink())');
    expect(v.s).toBeCloseTo(left.s, 2);
    expect(Math.abs(v.ox - left.ox)).toBeLessThan(2);
    expect(Math.abs(v.oy - left.oy)).toBeLessThan(2);
  };
  await p.getByRole('button', { name: 'Back to notes' }).click();
  await p.locator('ul.notes li .title').first().click();
  await near();
  await p.reload();
  await near();
  await d.ctx.close();
});

test('screenshots of the note view and the list', async ({ browser }) => {
  await A.page.screenshot({ path: `${SHOTS}/note-1366x1024.png` });
  const wide = await device(browser, 'laptop', { width: 1600, height: 900 }, false);
  await wide.page.screenshot({ path: `${SHOTS}/list-1600x900.png` });
  await wide.page.goto(BASE + noteHash);
  await expect.poll(() => visible(wide.page)).toBe(3003);
  await wide.page.waitForTimeout(300);
  await wide.page.screenshot({ path: `${SHOTS}/note-1600x900.png` });
  await A.page.goto(BASE);
  await expect(A.page.locator('ul.notes li .title')).toHaveCount(1);
  await A.page.screenshot({ path: `${SHOTS}/list-1366x1024.png` });
  expect(errors).toEqual([]);
});

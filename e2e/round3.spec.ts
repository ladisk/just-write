// End-to-end for the third round: the note view loaded on demand, pinned areas, images and the
// floating palette. A real server on a temp data dir, two devices.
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
  dir = mkdtempSync(join(tmpdir(), 'jw-e2e-r3-'));
  mkdirSync(SHOTS, { recursive: true });
  for (const n of ['ipad', 'laptop'])
    links[n] = execFileSync(process.execPath, ['scripts/key.ts', n], { env: { ...process.env, DATA_DIR: dir, PUBLIC_URL: BASE } }).toString().trim();
  server = spawn(process.execPath, ['server/main.ts'], { env: { ...process.env, PORT: String(PORT), DATA_DIR: dir, BASE_PATH: '/write' } });
  await new Promise<void>(res => server.stdout!.on('data', d => { if (String(d).includes('just-write on')) res(); }));
});
test.afterAll(() => { server?.kill(); rmSync(dir, { recursive: true, force: true }); });

async function device(browser: Browser, name: string, viewport = { width: 1366, height: 1024 }) {
  const ctx = await browser.newContext({ viewport, acceptDownloads: true });
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push(`${name}: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error') errors.push(`${name}: ${m.text()}`); });
  await page.goto(links[name]);
  await expect(page.getByTestId('status')).toHaveClass(/synced/);
  return { ctx, page };
}

const jw = (p: Page, expr: string) => p.evaluate(`window.__jw ? (${expr}) : null`) as Promise<any>;
const visible = (p: Page) => jw(p, 'window.__jw.visibleIds().length');

async function draw(p: Page, x: number, y: number) {
  await p.mouse.move(x, y);
  await p.mouse.down();
  for (let i = 1; i <= 12; i++) await p.mouse.move(x + i * 8, y + Math.sin(i) * 10);
  await p.mouse.up();
}
async function newNote(p: Page) {
  await p.getByRole('button', { name: '+ New note' }).click();
  await expect(p).toHaveURL(/#n=/);
  await expect.poll(() => jw(p, 'window.__jw.ink().pages')).toBeGreaterThan(0);
  return new URL(p.url()).hash;
}

let A: { ctx: BrowserContext; page: Page }, B: { ctx: BrowserContext; page: Page }, noteHash = '';

test('the note view is not in the startup chunk; it is prefetched and opens', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 1024 } });
  const p = await ctx.newPage();
  const scripts: string[] = [];
  p.on('request', r => { if (r.url().endsWith('.js')) scripts.push(r.url()); });
  await p.goto(links.ipad);
  await expect(p.getByTestId('status')).toHaveClass(/synced/);
  const entry = await p.evaluate(() => (document.querySelector('script[type=module]') as HTMLScriptElement).src);
  const src = await (await p.request.get(entry)).text();
  expect(src).not.toContain('desynchronized');   // only ink.ts asks for a desynchronized canvas
  expect(src.length).toBeLessThan(55_000);
  // prefetched while the list is idle
  await expect.poll(() => scripts.some(u => /\/note-[\w-]+\.js$/.test(u))).toBe(true);
  noteHash = await newNote(p);
  await draw(p, 300, 300);
  await expect.poll(() => visible(p)).toBe(1);
  // opening a note by its URL loads the view at once
  const q = await ctx.newPage();
  await q.goto(BASE + noteHash);
  await expect.poll(() => visible(q)).toBe(1);
  await ctx.close();
  expect(errors).toEqual([]);
});

const pins = (p: Page) => jw(p, 'window.__jw.pins()') as Promise<{ id: string; collapsed: boolean; redraws: number; area: number[]; win: number[] }[]>;

test('pin an area: a floating window that moves, collapses and updates with new strokes', async ({ browser }) => {
  A = await device(browser, 'ipad');
  await A.page.goto(BASE + noteHash);
  await expect.poll(() => visible(A.page)).toBe(1);
  B = await device(browser, 'laptop');
  await B.page.goto(BASE + noteHash);
  await expect.poll(() => visible(B.page)).toBe(1);
  const p = A.page;
  await p.getByRole('button', { name: 'More' }).click();
  await p.getByRole('button', { name: 'Pin area' }).click();
  await expect(p.getByTestId('pick-hint')).toBeVisible();
  await p.mouse.move(250, 250); await p.mouse.down();
  await p.mouse.move(450, 400, { steps: 5 }); await p.mouse.up();
  await expect(p.getByTestId('pin')).toHaveCount(1);
  await expect(p.getByTestId('pick-hint')).toHaveCount(0);
  expect(await visible(p)).toBe(1);   // the drag did not draw
  await expect.poll(async () => (await pins(p))[0].redraws).toBeGreaterThan(0);
  await p.screenshot({ path: `${SHOTS}/pin-1366x1024.png` });

  // a tap inside the window does not draw; a drag moves it
  const win = p.getByTestId('pin');
  const bb = (await win.boundingBox())!;
  await p.mouse.click(bb.x + bb.width / 2, bb.y + bb.height / 2);
  await p.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2); await p.mouse.down();
  await p.mouse.move(bb.x + bb.width / 2 - 300, bb.y + bb.height / 2 + 200, { steps: 6 }); await p.mouse.up();
  expect(await visible(p)).toBe(1);
  const moved = (await win.boundingBox())!;
  expect(Math.round(moved.x)).toBe(Math.round(bb.x - 300));
  expect(Math.round(moved.y)).toBe(Math.round(bb.y + 200));

  // the window stays while the view scrolls; a stroke in the area, here and from the other device, redraws it
  await p.mouse.wheel(0, 120);
  await expect(win).toBeVisible();
  await p.mouse.wheel(0, -120);
  let before = (await pins(p))[0].redraws;
  await draw(p, 270, 300);
  await expect.poll(() => visible(p)).toBe(2);
  await expect.poll(async () => (await pins(p))[0].redraws).toBeGreaterThan(before);
  before = (await pins(p))[0].redraws;
  await draw(p, 700, 800);   // outside the area: no redraw
  await expect.poll(() => visible(p)).toBe(3);
  await p.waitForTimeout(100);
  expect((await pins(p))[0].redraws).toBe(before);
  await draw(B.page, 280, 330);
  await expect.poll(() => visible(p)).toBe(4);
  await expect.poll(async () => (await pins(p))[0].redraws).toBeGreaterThan(before);

  // resize keeps the aspect of the area
  const cv0 = (await win.locator('canvas').boundingBox())!;
  const grip = (await win.locator('.pin-resize').boundingBox())!;
  await p.mouse.move(grip.x + 14, grip.y + 14); await p.mouse.down();
  await p.mouse.move(grip.x + 114, grip.y + 14, { steps: 5 }); await p.mouse.up();
  const cv1 = (await win.locator('canvas').boundingBox())!;
  expect(Math.round(cv1.width)).toBe(Math.round(cv0.width + 100));
  expect(cv1.height / cv1.width).toBeCloseTo(cv0.height / cv0.width, 1);

  // collapse to a tab and back
  await win.getByRole('button', { name: 'Collapse pin' }).click();
  await expect(win).toBeHidden();
  await expect(p.getByTestId('pin-tab')).toBeVisible();
  await p.screenshot({ path: `${SHOTS}/pin-collapsed-1366x1024.png` });
  await p.getByTestId('pin-tab').click();
  await expect(win).toBeVisible();

  // a second pin from a selection; both survive a reload
  await p.getByRole('button', { name: 'Lasso' }).click();
  await p.mouse.move(680, 770); await p.mouse.down();
  await p.mouse.move(820, 770, { steps: 4 }); await p.mouse.move(820, 840, { steps: 4 });
  await p.mouse.move(680, 840, { steps: 4 }); await p.mouse.move(680, 770, { steps: 4 }); await p.mouse.up();
  await expect(p.getByTestId('selbar')).toBeVisible();
  await p.getByRole('button', { name: 'Pin selection' }).click();
  await expect(p.getByTestId('pin')).toHaveCount(2);
  await p.reload();
  await expect(p.getByTestId('pin')).toHaveCount(2);
  // go to the area; close
  await p.getByTestId('pin').first().getByRole('button', { name: 'Close pin' }).click();
  await expect(p.getByTestId('pin')).toHaveCount(1);
  await p.getByTestId('pin').first().getByRole('button', { name: 'Go to pinned area' }).click();
  // the other device has no pins
  expect(await pins(B.page)).toEqual([]);
  await A.ctx.close();
  expect(errors).toEqual([]);
});

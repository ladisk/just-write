// End-to-end for the side bar (second palette style): a column on the screen edge away from the
// writing hand. A real server on a temp data dir, one device.
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 20000 + Math.floor(Math.random() * 20000);
const BASE = `http://127.0.0.1:${PORT}/write/`;
const SHOTS = 'test-results/screens';
let dir: string, server: ChildProcess, link = '';
const errors: string[] = [];

test.describe.configure({ mode: 'serial' });
test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'jw-e2e-sb-'));
  mkdirSync(SHOTS, { recursive: true });
  link = execFileSync(process.execPath, ['scripts/key.ts', 'ipad'], { env: { ...process.env, DATA_DIR: dir, PUBLIC_URL: BASE } }).toString().trim();
  server = spawn(process.execPath, ['server/main.ts'], { env: { ...process.env, PORT: String(PORT), DATA_DIR: dir, BASE_PATH: '/write' } });
  await new Promise<void>(res => server.stdout!.on('data', d => { if (String(d).includes('just-write on')) res(); }));
});
test.afterAll(() => { server?.kill(); rmSync(dir, { recursive: true, force: true }); });

const jw = (p: Page, expr: string) => p.evaluate(`window.__jw ? (${expr}) : null`) as Promise<any>;
const visible = (p: Page) => jw(p, 'window.__jw.visibleIds().length');
const bar = (p: Page) => jw(p, 'window.__jw.palette()') as Promise<{ side: string; y: number; collapsed: boolean; scrolls: boolean } | null>;
const SIDE = { on: true, keep: true, style: 'side', side: 'left', tools: [] as string[] };

async function open(browser: Browser, viewport = { width: 1366, height: 1024 }, pal: object = SIDE, touch = false) {
  const ctx = await browser.newContext({ viewport, hasTouch: touch });
  await ctx.addInitScript(v => { if (localStorage.getItem('jw-palette') === null) localStorage.setItem('jw-palette', v); }, JSON.stringify(pal));
  const p = await ctx.newPage();
  p.on('pageerror', e => errors.push(e.message));
  p.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await p.goto(link);
  await expect(p.getByTestId('status')).toHaveClass(/synced/);
  await p.getByRole('button', { name: '+ New note' }).click();
  await expect.poll(() => jw(p, 'window.__jw.ink().pages')).toBeGreaterThan(0);
  return { ctx, p };
}
async function draw(p: Page, x: number, y: number) {
  await p.mouse.move(x, y); await p.mouse.down();
  for (let i = 1; i <= 12; i++) await p.mouse.move(x + i * 8, y + Math.sin(i) * 10);
  await p.mouse.up();
}
const tap = async (ctx: BrowserContext, p: Page, x: number, y: number) => {
  const cdp = await ctx.newCDPSession(p);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
};
let hash = '';

test('side bar: switched on in Settings, left edge, floating button gone, taps pick and never draw', async ({ browser }) => {
  const { ctx, p } = await open(browser, { width: 1366, height: 1024 }, { on: false, keep: true, tools: [] });
  hash = new URL(p.url()).hash;
  await expect(p.getByTestId('sidebar')).toHaveCount(0);
  await p.getByRole('button', { name: 'More' }).click();
  await p.getByTestId('settings-menu').click();
  await p.getByTestId('palette-menu').click();
  await p.getByRole('switch', { name: 'Floating palette' }).click();
  await expect(p.getByTestId('palette-hub')).toHaveCount(1);
  await expect(p.getByTestId('pal-side')).toHaveCount(0);   // the Side choice shows only for the side bar
  await p.getByTestId('pal-style').getByRole('button', { name: 'Side bar' }).click();
  await expect(p.getByTestId('palette-hub')).toHaveCount(0);
  await expect(p.getByTestId('sidebar')).toHaveCount(1);
  await expect(p.getByTestId('pal-side').getByRole('button', { name: 'Left' })).toHaveAttribute('aria-pressed', 'true');
  expect(JSON.parse(await p.evaluate(() => localStorage.getItem('jw-palette')!))).toMatchObject({ on: true, style: 'side', side: 'left' });
  await p.getByRole('button', { name: 'Done' }).click();   // closes the panel

  const sb = p.getByTestId('sidebar');
  const box = (await sb.boundingBox())!;
  expect(box.x).toBe(0);
  const items = p.locator('.sidebar .it');
  expect(await items.count()).toBeGreaterThanOrEqual(5);
  for (const it of await items.all()) expect(await it.getAttribute('aria-label')).toMatch(/^Palette: \S/);
  const top = await p.evaluate(() => document.querySelector('.toolbar')!.getBoundingClientRect().bottom);
  expect(box.y).toBeGreaterThanOrEqual(top);
  expect(box.y + box.height).toBeLessThanOrEqual(1024);

  // a mouse tap picks the tool and adds no stroke
  const n0 = await visible(p);
  await p.locator('.sidebar [data-pal="lasso"]').click();
  await expect(p.locator('.sidebar [data-pal="lasso"]')).toHaveClass(/on/);
  await expect(p.getByRole('button', { name: 'Lasso', exact: true })).toHaveClass(/on/);
  await p.locator('.sidebar [data-pal="eraser"]').click();
  await expect(p.locator('.sidebar [data-pal="lasso"]')).not.toHaveClass(/on/);
  expect(await visible(p)).toBe(n0);
  await p.locator('.sidebar .it').first().click();
  await draw(p, 300, 300);
  await expect.poll(() => visible(p)).toBe(n0 + 1);   // the page still draws beside the bar
  await p.screenshot({ path: `${SHOTS}/sidebar-left-1366x1024.png` });

  // switched off: gone
  await p.getByRole('button', { name: 'More' }).click();
  await p.getByTestId('settings-menu').click();
  await p.getByTestId('palette-menu').click();
  await p.getByRole('switch', { name: 'Side bar' }).click();
  await expect(p.getByTestId('sidebar')).toHaveCount(0);
  await ctx.close();
  expect(errors).toEqual([]);
});

test('side bar: a finger tap (touch) picks a tool and adds no stroke; Pencil style pointer too', async ({ browser }) => {
  const { ctx, p } = await open(browser, { width: 820, height: 1180 }, SIDE, true);
  const n0 = await visible(p);
  for (const id of ['lasso', 'eraser']) {
    const b = (await p.locator(`.sidebar [data-pal="${id}"]`).boundingBox())!;
    await tap(ctx, p, b.x + b.width / 2, b.y + b.height / 2);
    await expect(p.locator(`.sidebar [data-pal="${id}"]`)).toHaveClass(/on/);
  }
  expect(await visible(p)).toBe(n0);
  // a pen-type pointer tap
  await p.locator('.sidebar [data-pal="lasso"]').dispatchEvent('pointerdown', { pointerType: 'pen', isPrimary: true });
  await p.locator('.sidebar [data-pal="lasso"]').dispatchEvent('pointerup', { pointerType: 'pen', isPrimary: true });
  await p.locator('.sidebar [data-pal="lasso"]').click();
  expect(await visible(p)).toBe(n0);
  await ctx.close();
});

test('side bar: Right puts it on the right edge', async ({ browser }) => {
  const { ctx, p } = await open(browser, { width: 820, height: 1180 }, { ...SIDE, side: 'right' });
  const b = (await p.getByTestId('sidebar').boundingBox())!;
  expect(Math.round(b.x + b.width)).toBe(820);
  await p.screenshot({ path: `${SHOTS}/sidebar-right-820x1180.png` });
  await ctx.close();
});

test('the chosen tools, default pens too, are kept after a reload (an update reloads the page)', async ({ browser }) => {
  const { ctx, p } = await open(browser);
  const pen = (await p.locator('.sidebar [data-pal^="pen:"]').first().getAttribute('data-pal'))!;
  await p.evaluate(t => localStorage.setItem('jw-palette', JSON.stringify({ ...JSON.parse(localStorage.getItem('jw-palette')!), tools: t })), [pen, 'lasso']);
  await p.reload();
  await expect.poll(() => p.locator('.sidebar [data-pal]').evaluateAll(els => els.map(e => e.getAttribute('data-pal')))).toEqual([pen, 'lasso']);
  await ctx.close();
});

test('Pin area in the floating palette is marked like a tool while it waits for the drag', async ({ browser }) => {
  const { ctx, p } = await open(browser, undefined, { on: true, keep: true, style: 'float', side: 'left', tools: ['pen:d1', 'lasso', 'pin'] });
  await p.locator('.palette .hub').click();
  const item = (id: string) => p.locator(`.palette [data-pal="${id}"]`);
  await expect(item('pen:d1')).toHaveClass(/on/);
  await item('pin').click();
  await expect(item('pin')).toHaveClass(/on/);
  await expect(item('pen:d1')).not.toHaveClass(/on/);
  await expect(p.getByTestId('pick-hint')).toBeVisible();
  // tapping it again cancels; another tool cancels too
  await item('pin').click();
  await expect(p.getByTestId('pick-hint')).toHaveCount(0);
  await expect(item('pen:d1')).toHaveClass(/on/);
  await item('pin').click();
  await item('lasso').click();
  await expect(p.getByTestId('pick-hint')).toHaveCount(0);
  await expect(item('lasso')).toHaveClass(/on/);
  await expect(item('pin')).not.toHaveClass(/on/);
  // a drag pins the area; then the pen is marked again
  await item('pen:d1').click();
  await item('pin').click();
  await p.mouse.move(600, 400); await p.mouse.down(); await p.mouse.move(800, 550, { steps: 5 }); await p.mouse.up();
  await expect(p.getByTestId('pin')).toHaveCount(1);
  await expect(item('pin')).not.toHaveClass(/on/);
  await expect(item('pen:d1')).toHaveClass(/on/);
  await ctx.close();
});

test('side bar: drag moves it vertically, the place is kept after a reload; collapse and expand', async ({ browser }) => {
  const { ctx, p } = await open(browser);
  const g = (await p.locator('.sidebar .sb-grip').boundingBox())!;
  const y0 = (await p.getByTestId('sidebar').boundingBox())!.y;
  await p.mouse.move(g.x + g.width / 2, g.y + g.height / 2); await p.mouse.down();
  await p.mouse.move(g.x + g.width / 2 + 5, g.y + 120, { steps: 6 }); await p.mouse.up();
  const y1 = (await p.getByTestId('sidebar').boundingBox())!.y;
  expect(y1).toBeGreaterThan(y0 + 100);
  expect(await visible(p)).toBe(0);
  // a long drag from a button moves it too, and does not pick the tool
  const lasso = (await p.locator('.sidebar [data-pal="lasso"]').boundingBox())!;
  await p.mouse.move(lasso.x + 20, lasso.y + 20); await p.mouse.down();
  await p.mouse.move(lasso.x + 20, lasso.y - 40, { steps: 6 }); await p.mouse.up();
  await expect(p.locator('.sidebar [data-pal="lasso"]')).not.toHaveClass(/on/);
  const y2 = (await p.getByTestId('sidebar').boundingBox())!.y;
  expect(y2).toBeLessThan(y1 - 30);
  // it never goes over the toolbar or off the screen
  await p.mouse.move(g.x + 20, y2 + 10); await p.mouse.down();
  await p.mouse.move(g.x + 20, -300, { steps: 6 }); await p.mouse.up();
  const top = await p.evaluate(() => document.querySelector('.toolbar')!.getBoundingClientRect().bottom);
  expect((await p.getByTestId('sidebar').boundingBox())!.y).toBeGreaterThanOrEqual(top);
  await p.mouse.move(g.x + 20, top + 20); await p.mouse.down();
  await p.mouse.move(g.x + 20, 5000, { steps: 6 }); await p.mouse.up();
  const bb = (await p.getByTestId('sidebar').boundingBox())!;
  expect(bb.y + bb.height).toBeLessThanOrEqual(1024);
  const placed = (await bar(p))!.y;
  expect(JSON.parse(await p.evaluate(() => localStorage.getItem('jw-sidebar')!)).landscape.y).toBe(Math.round(placed));
  await p.reload();
  await expect(p.getByTestId('sidebar')).toBeVisible();
  expect(Math.abs((await bar(p))!.y - placed)).toBeLessThanOrEqual(1);

  // collapse to a thin handle; one tap brings it back; kept after a reload
  await p.getByRole('button', { name: 'Hide side bar' }).click();
  await expect(p.locator('.sidebar .it').first()).toBeHidden();
  const hb = (await p.getByRole('button', { name: 'Show side bar' }).boundingBox())!;
  expect(hb.width).toBeLessThanOrEqual(30); expect(hb.x).toBe(0);
  await p.screenshot({ path: `${SHOTS}/sidebar-collapsed-1366x1024.png` });
  await p.reload();
  await expect(p.getByRole('button', { name: 'Show side bar' })).toBeVisible();
  await p.getByRole('button', { name: 'Show side bar' }).click();
  await expect(p.locator('.sidebar .it').first()).toBeVisible();
  expect((await bar(p))!.collapsed).toBe(false);
  await ctx.close();
  expect(errors).toEqual([]);
});

test('side bar: a double tap does nothing; the floating style still moves to it', async ({ browser }) => {
  const { ctx, p } = await open(browser);
  const y0 = (await bar(p))!.y;
  await p.mouse.dblclick(700, 500);
  await expect(p.getByTestId('palette-hub')).toHaveCount(0);
  await expect(p.locator('.palette')).toHaveCount(0);
  expect((await bar(p))!.y).toBe(y0);
  await ctx.close();
  const f = await open(browser, { width: 1366, height: 1024 }, { on: true, keep: true, tools: [] });
  await f.p.mouse.dblclick(700, 500);
  await expect.poll(() => jw(f.p, 'window.__jw.palette().open')).toBe(true);
  await f.ctx.close();
});

test('side bar: many items scroll inside the bar (pan-y); the Colour chooser opens beside it', async ({ browser }) => {
  const all = ['pen:x', 'shape', 'lasso', 'eraser', 'laser', 'line', 'arrow', 'rect', 'ellipse', 'undo', 'redo', 'image', 'pin', 'paste', 'follow', 'finger', 'addpage', 'color'];
  const { ctx, p } = await open(browser, { width: 412, height: 600 }, { ...SIDE, tools: all });
  const st = await p.evaluate(() => {
    const l = document.querySelector('.sidebar .sb-list') as HTMLElement;
    return { ta: getComputedStyle(l).touchAction, scrolls: l.scrollHeight > l.clientHeight, btn: document.querySelector('.sidebar .it')!.getBoundingClientRect().width };
  });
  expect(st).toMatchObject({ ta: 'pan-y', scrolls: true, btn: 40 });
  const sbox = (await p.getByTestId('sidebar').boundingBox())!;
  expect(sbox.y + sbox.height).toBeLessThanOrEqual(600);
  await expect(p.getByRole('button', { name: 'More' })).toBeVisible();
  await p.locator('.sidebar .sb-list').evaluate(l => { l.scrollTop = l.scrollHeight; });
  await p.locator('.sidebar [data-pal="color"]').click();
  const m = (await p.locator('.palcolors').boundingBox())!;
  expect(m.x).toBeGreaterThanOrEqual(sbox.x + sbox.width);
  await p.locator('.palcolors .sw').first().click();
  await ctx.close();
});

for (const [w, hh] of [[820, 1180], [1366, 1024], [412, 915]]) {
  test(`screens: side bar at ${w}x${hh}`, async ({ browser }) => {
    const { ctx, p } = await open(browser, { width: w, height: hh }, { ...SIDE, side: w === 820 ? 'right' : 'left' });
    for (let i = 0; i < 3; i++) await draw(p, w * 0.3, 300 + i * 40);
    await p.locator('.sidebar [data-pal="lasso"]').click();
    await p.screenshot({ path: `${SHOTS}/sidebar-${w}x${hh}.png` });
    await ctx.close();
    expect(errors).toEqual([]);
  });
}

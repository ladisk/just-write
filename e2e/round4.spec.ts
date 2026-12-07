// End-to-end for the fourth round: no grey patches while panning on a slow phone, drawing with a
// finger, and button names on long press, the help page and the first-open tip.
import { expect, test, type Browser, type Page } from '@playwright/test';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 20000 + Math.floor(Math.random() * 20000);
const BASE = `http://127.0.0.1:${PORT}/write/`;
const SHOTS = 'test-results/screens';
const PHONE = { width: 412, height: 915 };
let dir: string, server: ChildProcess;
const links: Record<string, string> = {};
const errors: string[] = [];

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'jw-e2e-r4-'));
  mkdirSync(SHOTS, { recursive: true });
  for (const n of ['ipad', 'phone'])
    links[n] = execFileSync(process.execPath, ['scripts/key.ts', n], { env: { ...process.env, DATA_DIR: dir, PUBLIC_URL: BASE } }).toString().trim();
  server = spawn(process.execPath, ['server/main.ts'], { env: { ...process.env, PORT: String(PORT), DATA_DIR: dir, BASE_PATH: '/write' } });
  await new Promise<void>(res => server.stdout!.on('data', d => { if (String(d).includes('just-write on')) res(); }));
});
test.afterAll(() => { server?.kill(); rmSync(dir, { recursive: true, force: true }); });

async function device(browser: Browser, name: string, viewport = { width: 1366, height: 1024 }, opts: { touch?: boolean; dpr?: number; init?: Record<string, string> } = {}) {
  const ctx = await browser.newContext({ viewport, hasTouch: opts.touch ?? false, deviceScaleFactor: opts.dpr ?? 1 });
  await ctx.addInitScript(kv => { for (const [k, v] of Object.entries(kv)) if (localStorage.getItem(k) === null) localStorage.setItem(k, v); },
    { 'jw-tip-seen': '1', ...opts.init });
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push(`${name}: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error') errors.push(`${name}: ${m.text()}`); });
  await page.goto(links[name]);
  await expect(page.getByTestId('status')).toHaveClass(/synced/);
  return { ctx, page };
}
const jw = (p: Page, expr: string) => p.evaluate(`window.__jw ? (${expr}) : null`) as Promise<any>;
const visible = (p: Page) => jw(p, 'window.__jw.visibleIds().length') as Promise<number>;
async function draw(p: Page, x: number, y: number) {
  await p.mouse.move(x, y); await p.mouse.down();
  for (let i = 1; i <= 10; i++) await p.mouse.move(x + i * 10, y + Math.sin(i) * 12);
  await p.mouse.up();
}
async function newNote(p: Page) {
  await p.getByRole('button', { name: '+ New note' }).click();
  await expect(p).toHaveURL(/#n=/);
  await expect.poll(() => jw(p, 'window.__jw.ink().pages')).toBeGreaterThan(0);
  return new URL(p.url()).hash;
}

test('no grey patches on the page during a fast fling on a slow phone', async ({ browser }) => {
  // set up at a wide size (the phone toolbar is not what this test is about), then the phone size
  const { ctx, page: p } = await device(browser, 'phone', { width: 820, height: 1180 }, { touch: true, dpr: 2, init: { 'jw-finger': 'off' } });
  await newNote(p);
  await p.getByRole('button', { name: 'More' }).click();
  await p.getByRole('button', { name: 'Page style…' }).click();
  await p.locator('.menu button', { hasText: 'Lined' }).click();
  await p.getByTestId('status').click();   // closes the menu
  // ink all over the first page, then copies of it: tiles that take time to render
  for (let y = 120; y < 1100; y += 45) for (const x of [40, 250, 460, 640]) await draw(p, x, y);
  for (let i = 0; i < 4; i++) {
    await p.getByRole('button', { name: 'More' }).click();
    await p.getByTestId('page-menu').click();
    await p.getByRole('button', { name: 'Duplicate page', exact: true }).click();
  }
  await expect.poll(() => jw(p, 'window.__jw.ink().pages')).toBeGreaterThanOrEqual(5);
  await p.setViewportSize(PHONE);
  await p.waitForTimeout(800);

  // after each frame while the view glides: grey pixels inside the page rectangles
  await p.evaluate(() => {
    const w = window as any;
    w.__grey = { frames: 0, bad: 0, on: true };
    const cv = document.querySelector('canvas.ink') as HTMLCanvasElement, g = cv.getContext('2d')!;
    const sample = () => {
      const d = w.__jw.ink(), L = w.__jw.state.layout(), r = devicePixelRatio, top = 60;
      w.__grey.frames++;
      for (let i = 0; i < L.count; i++) {
        const y0 = Math.max(top, L.tops[i] * d.s + d.oy + 3), y1 = Math.min(d.H, (L.tops[i] + L.heights[i]) * d.s + d.oy - 3);
        const x0 = Math.max(0, d.ox + 3), x1 = Math.min(d.W, d.ox + 595 * d.s - 3);
        for (let y = y0; y < y1; y += 23) {
          const px = g.getImageData(Math.round(x0 * r), Math.round(y * r), Math.round((x1 - x0) * r), 1).data;
          // the grey around the pages (#8a8f98) in runs of 6 px or more: a patch, not the edge of a stroke
          let run = 0;
          for (let j = 0; j < px.length; j += 4) {
            const grey = Math.abs(px[j] - 0x8a) <= 3 && Math.abs(px[j + 1] - 0x8f) <= 3 && Math.abs(px[j + 2] - 0x98) <= 3;
            run = grey ? run + 1 : 0;
            if (run === 6) w.__grey.bad++;
          }
        }
      }
    };
    const loop = () => requestAnimationFrame(() => setTimeout(() => { if (!w.__grey.on) return; sample(); loop(); }, 0));
    w.__grey.start = loop;
  });

  const cdp = await ctx.newCDPSession(p);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });
  const fling = async (from: number, to: number) => {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 206, y: from }] });
    for (let i = 1; i <= 5; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 206, y: from + (to - from) * i / 5 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await p.evaluate(() => (window as any).__grey.start());
    await p.waitForTimeout(1500);
    await p.evaluate(() => { (window as any).__grey.on = false; });
    await p.waitForTimeout(100);
    await p.evaluate(() => { (window as any).__grey.on = true; });
  };
  const oy0 = (await jw(p, 'window.__jw.ink()')).oy;
  for (let i = 0; i < 3; i++) await fling(800, 200);
  await fling(200, 800);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  const g = await p.evaluate(() => (window as any).__grey);
  const d = await jw(p, 'window.__jw.ink()');
  expect(d.oy).not.toBe(oy0);
  expect(g.frames).toBeGreaterThan(10);
  expect(g.bad).toBe(0);
  console.log(`fling: ${g.frames} frames sampled, ${d.standIns} tiles drawn as background first`);
  await ctx.close();
  expect(errors).toEqual([]);
});

test('draw with a finger: on by default without a pen; a second finger cancels the stroke; taps undo and redo', async ({ browser }) => {
  const { ctx, page: p } = await device(browser, 'phone', PHONE, { touch: true });
  await newNote(p);
  const cdp = await ctx.newCDPSession(p);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', pts: { x: number; y: number }[]) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts });
  const swipe = async (x: number, y: number) => {
    await touch('touchStart', [{ x, y }]);
    for (let i = 1; i <= 8; i++) await touch('touchMove', [{ x: x + i * 12, y: y + Math.sin(i) * 10 }]);
    await touch('touchEnd', []);
  };
  // the first touch in a page is slow in Chromium: a two-finger tap first (an undo of nothing)
  await touch('touchStart', [{ x: 150, y: 500 }, { x: 220, y: 500 }]); await touch('touchEnd', []); await p.waitForTimeout(600);
  // one finger draws
  await swipe(100, 300);
  await expect.poll(() => visible(p)).toBe(1);
  await swipe(100, 420);
  await expect.poll(() => visible(p)).toBe(2);
  // one finger down and moving, then a second finger: a pinch; no stroke, no dot
  const s0 = (await jw(p, 'window.__jw.ink()')).s;
  await touch('touchStart', [{ x: 200, y: 600 }]);
  await touch('touchMove', [{ x: 205, y: 604 }]);
  await touch('touchMove', [{ x: 210, y: 608 }]);
  await touch('touchStart', [{ x: 210, y: 608 }, { x: 260, y: 650 }]);
  for (let i = 1; i <= 6; i++) await touch('touchMove', [{ x: 210 - i * 10, y: 608 - i * 10 }, { x: 260 + i * 10, y: 650 + i * 10 }]);
  await touch('touchEnd', []);
  await p.waitForTimeout(300);
  expect(await visible(p)).toBe(2);
  expect((await jw(p, 'window.__jw.ink()')).s).not.toBe(s0);
  expect(await jw(p, 'window.__jw.ink().remote')).toBe(0);
  // a two-finger tap undoes, a three-finger tap redoes (the first finger lands a moment earlier)
  await touch('touchStart', [{ x: 150, y: 500 }]);
  await touch('touchStart', [{ x: 150, y: 500 }, { x: 220, y: 500 }]);
  await touch('touchEnd', []);
  await expect.poll(() => visible(p)).toBe(1);
  await p.waitForTimeout(400);
  await touch('touchStart', [{ x: 150, y: 500 }]);
  await touch('touchStart', [{ x: 150, y: 500 }, { x: 200, y: 500 }]);
  await touch('touchStart', [{ x: 150, y: 500 }, { x: 200, y: 500 }, { x: 250, y: 500 }]);
  await touch('touchEnd', []);
  await expect.poll(() => visible(p)).toBe(2);
  // once a pen is seen, one finger scrolls again (the default turns off) ...
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 100, y: 700, button: 'left', clickCount: 1, pointerType: 'pen' });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 160, y: 710, button: 'left', buttons: 1, pointerType: 'pen' });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 160, y: 710, button: 'left', clickCount: 1, pointerType: 'pen' });
  await expect.poll(() => visible(p)).toBe(3);
  expect(await p.evaluate(() => localStorage.getItem('jw-pen-seen'))).toBe('1');
  await p.waitForTimeout(400);
  const oy = (await jw(p, 'window.__jw.ink()')).oy;
  await touch('touchStart', [{ x: 200, y: 700 }]);
  for (let i = 1; i <= 6; i++) await touch('touchMove', [{ x: 200, y: 700 - i * 30 }]);
  await touch('touchEnd', []);
  await p.waitForTimeout(300);
  expect(await visible(p)).toBe(3);
  expect((await jw(p, 'window.__jw.ink()')).oy).not.toBe(oy);
  // ... and an explicit choice wins
  await p.evaluate(() => localStorage.setItem('jw-finger', 'on'));
  await p.waitForTimeout(400);
  await swipe(100, 520);
  await expect.poll(() => visible(p)).toBe(4);
  await ctx.close();
  expect(errors).toEqual([]);
});

test('the "Draw with finger" switch in More > Settings', async ({ browser }) => {
  const { ctx, page: p } = await device(browser, 'ipad', { width: 820, height: 1180 }, { touch: true, init: { 'jw-pen-seen': '1' } });
  await newNote(p);
  await p.getByRole('button', { name: 'More' }).click();
  await p.getByTestId('settings-menu').click();
  const sw = p.getByRole('switch', { name: 'Draw with finger' });
  await expect(sw).toHaveAttribute('aria-checked', 'false');
  await sw.click();
  expect(await p.evaluate(() => localStorage.getItem('jw-finger'))).toBe('on');
  await p.getByRole('button', { name: 'Done' }).click();
  const dot = (await p.getByTestId('status').boundingBox())!;
  await p.touchscreen.tap(dot.x + 4, dot.y + 4); await p.waitForTimeout(600);   // the first touch in a page is slow in Chromium
  const cdp = await ctx.newCDPSession(p);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 300, y: 400 }] });
  for (let i = 1; i <= 8; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 300 + i * 12, y: 400 + i * 4 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect.poll(() => visible(p)).toBe(1);
  await ctx.close();
  expect(errors).toEqual([]);
});

test('button names on long press, the help page and the first-open tip', async ({ browser }) => {
  for (const size of [{ width: 1366, height: 1024 }, { width: 820, height: 1180 }]) {
    const tag = `${size.width}x${size.height}`;
    const { ctx, page: p } = await device(browser, 'ipad', size, { touch: true, init: { 'jw-tip-seen': '', 'jw-pen-seen': '1', 'jw-palette': '{"on":true}' } });
    await p.evaluate(() => localStorage.removeItem('jw-tip-seen'));
    const hash = await newNote(p);
    // the tip, once per device
    await expect(p.getByTestId('tip')).toContainText('Long-press a button to see its name');
    await p.screenshot({ path: `${SHOTS}/tip-${tag}.png` });
    await p.getByRole('button', { name: 'Close tip' }).click();
    await expect(p.getByTestId('tip')).toHaveCount(0);
    await p.goto(BASE + hash);
    await expect.poll(() => jw(p, 'window.__jw.ink().pages')).toBeGreaterThan(0);
    await expect(p.getByTestId('tip')).toHaveCount(0);

    const cdp = await ctx.newCDPSession(p);
    const hold = async (name: string, ms = 650) => {
      const r = (await p.getByRole('button', { name, exact: true }).boundingBox())!;
      const pt = [{ x: r.x + r.width / 2, y: r.y + r.height / 2 }];
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt });
      await p.waitForTimeout(ms);
    };
    const release = () => cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    const tool = () => p.locator('.toolbar .tool.on').first().getAttribute('aria-label');
    const before = await tool();
    // a long press shows the name and does not press the button
    await hold('Lasso');
    await expect(p.getByTestId('press-name')).toHaveText(/^Lasso\s*\(L\)$/);
    await p.screenshot({ path: `${SHOTS}/press-name-${tag}.png` });
    await release();
    await p.waitForTimeout(200);
    expect(await tool()).toBe(before);
    await expect(p.getByTestId('press-name')).toBeVisible();
    await expect(p.getByTestId('press-name')).toHaveCount(0, { timeout: 3000 });
    // a short tap still works
    await p.getByRole('button', { name: 'Lasso', exact: true }).tap();
    expect(await tool()).toBe('Lasso');
    // More shows its tooltip too
    await hold('More');
    await expect(p.getByTestId('press-name')).toContainText('Pages, view and export');
    await release();
    await expect(p.locator('.menu')).toHaveCount(0);
    // the shape button's long press opens its menu, with the name as its header
    await hold('Shapes');
    await expect(p.locator('.menu .menu-head')).toHaveText('Shapes');
    await expect(p.getByTestId('press-name')).toHaveCount(0);
    await release();
    await p.getByTestId('status').click();
    // the palette button: the name, and the ring stays closed
    await hold('Palette');
    await expect(p.getByTestId('press-name')).toHaveText('Palette');
    await release();
    await p.waitForTimeout(100);
    expect((await jw(p, 'window.__jw.palette()')).open).toBe(false);
    // the help page
    await p.getByRole('button', { name: 'More' }).click();
    await p.getByTestId('settings-menu').click();
    await p.getByTestId('help-menu').click();
    const help = p.getByTestId('help');
    await expect(help).toBeVisible();
    for (const t of ['Stroke eraser', 'Lasso', 'Laser pointer', 'Follow', 'Tap with two fingers', 'Double tap the page', 'Fit width'])
      await expect(help.getByText(t, { exact: true }).first()).toBeVisible();
    await p.screenshot({ path: `${SHOTS}/help-${tag}.png` });
    await p.getByRole('button', { name: 'Close help' }).click();
    await expect(help).toHaveCount(0);
    await ctx.close();
  }
  expect(errors).toEqual([]);
});

test('narrow phone toolbar: More and Follow always on screen, every action reachable, finger switch', async ({ browser }) => {
  for (const size of [{ width: 360, height: 780 }, { width: 412, height: 915 }]) {
    const tag = `${size.width}x${size.height}`;
    const { ctx, page: p } = await device(browser, 'phone', size, { touch: true });
    await newNote(p);
    const onScreen = async (name: string) => {
      const b = p.locator('.toolbar').getByRole('button', { name, exact: true });
      if (!(await b.isVisible())) return false;
      const r = (await b.boundingBox())!;
      return r.x >= 0 && r.x + r.width <= size.width;
    };
    for (const name of ['Back to notes', 'More', 'Follow', 'Draw with finger']) expect(await onScreen(name), `${name} at ${tag}`).toBe(true);
    expect((await p.locator('.toolbar .pens-wrap').boundingBox())!.width, `pens at ${tag}`).toBeGreaterThanOrEqual(64);
    expect(await p.evaluate(() => { const b = document.querySelector('.toolbar')!; return b.scrollWidth <= b.clientWidth + 1; })).toBe(true);
    await expect(p.getByTestId('status')).toBeInViewport();
    await p.screenshot({ path: `${SHOTS}/phone-toolbar-${tag}.png` });
    // every other action: in the toolbar, or in the row at the top of the More menu
    const folded: string[] = [];
    for (const name of ['Stroke eraser', 'Lasso', 'Shapes', 'Laser pointer', 'Undo', 'Redo', 'Add pen', 'Full screen', 'Hide the tools'])
      if (!(await onScreen(name))) folded.push(name);
    expect(folded.length).toBeGreaterThan(0);
    await p.getByRole('button', { name: 'More' }).click();
    const row = p.getByTestId('menu-tools');
    for (const name of folded) await expect(row.getByRole('button', { name, exact: true })).toBeVisible();
    await p.screenshot({ path: `${SHOTS}/phone-more-${tag}.png` });
    // a tool from the menu row works
    if (folded.includes('Lasso')) {
      await row.getByRole('button', { name: 'Lasso', exact: true }).click();
      await expect(p.locator('.toolbar [aria-label="Lasso"]')).toHaveClass(/\bon\b/);
      await p.getByRole('button', { name: 'More' }).click();
      await expect(p.getByTestId('menu-tools').getByRole('button', { name: 'Lasso', exact: true })).toHaveClass(/\bon\b/);
    }
    if (folded.includes('Shapes')) {
      await p.getByTestId('menu-tools').getByRole('button', { name: 'Shapes', exact: true }).click();
      await expect(p.locator('.menu .menu-head')).toHaveText('Shapes');
      await p.locator('.menu').getByRole('button', { name: 'Arrow' }).click();
      await expect(p.locator('.menu')).toHaveCount(0);
    } else await p.getByTestId('status').click();
    // the finger switch: pressed by default (no pen seen), a tap turns it off
    const finger = p.getByTestId('finger');
    await expect(finger).toHaveAttribute('aria-pressed', 'true');
    await finger.click();
    await expect(finger).toHaveAttribute('aria-pressed', 'false');
    expect(await p.evaluate(() => localStorage.getItem('jw-finger'))).toBe('off');
    await ctx.close();
  }
  expect(errors).toEqual([]);
});

test('direction lock: a clearly vertical scroll does not move sideways; a diagonal one does', async ({ browser }) => {
  const { ctx, page: p } = await device(browser, 'phone', PHONE, { touch: true, init: { 'jw-finger': 'off' } });
  await newNote(p);
  const cdp = await ctx.newCDPSession(p);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', pts: { x: number; y: number }[]) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts });
  const drag = async (x: number, y: number, dx: number, dy: number) => {
    await touch('touchStart', [{ x, y }]);
    for (let i = 1; i <= 8; i++) await touch('touchMove', [{ x: x + i * dx, y: y + i * dy }]);
    await touch('touchEnd', []);
    await p.waitForTimeout(600);   // momentum ends
  };
  await touch('touchStart', [{ x: 150, y: 500 }, { x: 220, y: 500 }]); await touch('touchEnd', []); await p.waitForTimeout(600);
  const v0 = await jw(p, 'window.__jw.ink()');
  await drag(200, 700, 5, -30);   // up, drifting a little to the right
  const v1 = await jw(p, 'window.__jw.ink()');
  expect(v1.oy).not.toBe(v0.oy);
  expect(v1.ox).toBe(v0.ox);
  await drag(200, 400, 20, 20);   // diagonal: free
  const v2 = await jw(p, 'window.__jw.ink()');
  expect(v2.ox).not.toBe(v1.ox);
  expect(v2.oy).not.toBe(v1.oy);
  await ctx.close();
  expect(errors).toEqual([]);
});

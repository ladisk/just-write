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
  await p.getByRole('button', { name: 'Background…' }).click();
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

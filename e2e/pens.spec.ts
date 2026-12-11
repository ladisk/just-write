// End-to-end for pen presets, line types, selection tools (tap, resize, rotate, mirror,
// duplicate, cut) and the pen's eraser end. A real server on a temp data dir, two devices.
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
  dir = mkdtempSync(join(tmpdir(), 'jw-e2e-pens-'));
  mkdirSync(SHOTS, { recursive: true });
  for (const n of ['ipad', 'laptop', 'small'])
    links[n] = execFileSync(process.execPath, ['scripts/key.ts', n], { env: { ...process.env, DATA_DIR: dir, PUBLIC_URL: BASE } }).toString().trim();
  server = spawn(process.execPath, ['server/main.ts'], { env: { ...process.env, PORT: String(PORT), DATA_DIR: dir, BASE_PATH: '/write' } });
  await new Promise<void>(res => server.stdout!.on('data', d => { if (String(d).includes('just-write on')) res(); }));
});
test.afterAll(() => { server?.kill(); rmSync(dir, { recursive: true, force: true }); });

async function device(browser: Browser, name: string, viewport = { width: 1366, height: 1024 }) {
  const ctx = await browser.newContext({ viewport });
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push(`${name}: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error') errors.push(`${name}: ${m.text()}`); });
  await page.goto(links[name]);
  await expect(page.getByTestId('status')).toHaveClass(/synced/);
  return { ctx, page };
}

const jw = (p: Page, expr: string) => p.evaluate(`window.__jw ? (${expr}) : null`) as Promise<any>;
const visible = (p: Page) => jw(p, 'window.__jw.visibleIds().length');
const strokes = (p: Page) => jw(p, 'window.__jw.state.visible().map(e => ({ id: e.id, ...e.stroke }))');
const selected = (p: Page) => jw(p, 'window.__jw.ink().selected');
const bbox = (p: number[]) => {
  const xs = p.filter((_, i) => i % 2 === 0), ys = p.filter((_, i) => i % 2 === 1);
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
};

async function draw(p: Page, x: number, y: number, len = 12) {
  await p.mouse.move(x, y);
  await p.mouse.down();
  for (let i = 1; i <= len; i++) await p.mouse.move(x + i * 8, y + Math.sin(i) * 10);
  await p.mouse.up();
}
async function tap(p: Page, x: number, y: number) { await p.mouse.move(x, y); await p.mouse.down(); await p.mouse.up(); }
async function dragFromTo(p: Page, a: number[], b: number[]) {
  await p.mouse.move(a[0], a[1]); await p.mouse.down();
  await p.mouse.move(b[0], b[1], { steps: 8 }); await p.mouse.up();
}
/** Closes an open popover, as a tap outside it does. */
const closeMenu = (p: Page) => p.locator('body').dispatchEvent('pointerdown');

let A: { ctx: BrowserContext; page: Page }, B: { ctx: BrowserContext; page: Page }, noteHash = '';

test('pen presets: default set, add and edit a pen, use it, kept after reload', async ({ browser }) => {
  A = await device(browser, 'ipad');
  await A.page.getByRole('button', { name: '+ New note' }).click();
  await expect(A.page).toHaveURL(/#n=/);
  noteHash = new URL(A.page.url()).hash;
  B = await device(browser, 'laptop');
  await B.page.goto(BASE + noteHash);
  await expect(B.page.getByTestId('status')).toHaveClass(/synced/);

  const pens = A.page.locator('[data-testid=pens] .pen');
  await expect(pens).toHaveCount(5);
  await expect(pens.nth(4)).toHaveAttribute('data-tool', 'hl');
  await A.page.locator('.toolbar').screenshot({ path: `${SHOTS}/toolbar-1366.png` });

  // add a pen: a copy of the active one, its editor opens
  await A.page.getByRole('button', { name: 'Add pen' }).click();
  await expect(pens).toHaveCount(6);
  const editor = A.page.locator('.menu.editor');
  await expect(editor).toBeVisible();
  await editor.getByRole('button', { name: 'Colour #7c3aed' }).first().click();
  await editor.getByLabel('Width').fill('4');
  await editor.getByRole('button', { name: 'Dashed' }).click();
  await expect(pens.nth(5)).toHaveAttribute('aria-label', '#7c3aed pen, dashed');
  await editor.getByLabel('Spacing').fill('2.5');
  await expect(editor.getByText('2.5x')).toBeVisible();
  await A.page.screenshot({ path: `${SHOTS}/pen-editor.png` });
  await closeMenu(A.page);
  await expect(editor).toHaveCount(0);

  await draw(A.page, 300, 300);
  await expect.poll(() => visible(B.page)).toBe(1);
  expect((await strokes(B.page))[0]).toMatchObject({ tool: 'pen', color: '#7c3aed', w: 4, dash: 'dash', gap: 2.5 });

  // another pen: tap uses it; a tap on the active pen opens the editor, the next tap closes it
  await A.page.getByRole('button', { name: 'Blue pen' }).click();
  await expect(editor).toHaveCount(0);
  await draw(A.page, 300, 400);
  await expect.poll(() => visible(B.page)).toBe(2);
  expect((await strokes(B.page))[1]).toMatchObject({ color: '#1a56db', w: 1.6 });
  expect((await strokes(B.page))[1].dash).toBeUndefined();
  await A.page.getByRole('button', { name: 'Blue pen' }).click();
  await expect(editor).toBeVisible();
  await A.page.getByRole('button', { name: 'Blue pen' }).click();
  await expect(editor).toHaveCount(0);

  // the highlighter is a preset too
  await A.page.getByRole('button', { name: 'Highlighter' }).click();
  await draw(A.page, 300, 500);
  await expect.poll(() => visible(B.page)).toBe(3);
  expect((await strokes(B.page))[2]).toMatchObject({ tool: 'hl', w: 12 });

  // kept after a reload; the active pen too
  await A.page.reload();
  await expect(pens).toHaveCount(6);
  await expect(A.page.locator('[data-testid=pens] .pen.on')).toHaveAttribute('data-tool', 'hl');
  await A.page.getByRole('button', { name: '#7c3aed pen, dashed' }).click();
  await draw(A.page, 300, 600);
  await expect.poll(() => visible(B.page)).toBe(4);
  expect((await strokes(B.page))[3]).toMatchObject({ color: '#7c3aed', dash: 'dash', gap: 2.5 });
  await A.page.screenshot({ path: `${SHOTS}/dashed-strokes.png` });
  expect(errors).toEqual([]);
});

test('lasso: tap selects, tap adds, tap again removes, tap on nothing clears', async () => {
  const p = A.page;
  await p.getByRole('button', { name: 'Lasso' }).click();
  const [s1, s2] = await strokes(p);
  const scr = (st: any) => jw(p, `window.__jw.ink().toScreen(${st.p[8]}, ${st.p[9]})`);
  const a = await scr(s1), b = await scr(s2);
  await tap(p, a[0], a[1]);
  await expect.poll(() => selected(p)).toBe(1);
  await tap(p, b[0], b[1]);
  await expect.poll(() => selected(p)).toBe(2);
  await tap(p, a[0], a[1]);
  await expect.poll(() => selected(p)).toBe(1);
  await tap(p, 1100, 900);
  await expect.poll(() => selected(p)).toBe(0);
  // a pen tap while something is selected switches pen and clears the selection
  await tap(p, a[0], a[1]);
  await expect.poll(() => selected(p)).toBe(1);
  await p.getByRole('button', { name: 'Black pen' }).click();
  await expect.poll(() => selected(p)).toBe(0);
  await expect(p.getByTestId('selbar')).toBeHidden();
  expect(errors).toEqual([]);
});

test('resize, rotate and mirror with handles; synced; undo', async () => {
  const p = A.page;
  await p.getByRole('button', { name: 'Lasso' }).click();
  const s1 = (await strokes(p))[0];
  const at = await jw(p, `window.__jw.ink().toScreen(${s1.p[8]}, ${s1.p[9]})`);
  await tap(p, at[0], at[1]);
  await expect.poll(() => selected(p)).toBe(1);
  await p.waitForTimeout(100);
  await p.screenshot({ path: `${SHOTS}/handles.png` });
  const before = bbox(s1.p);

  // drag the bottom right corner outwards: about twice the size, the width stays
  const hs = await jw(p, 'window.__jw.ink().handles()');
  const sc = await jw(p, 'window.__jw.ink().s');
  await dragFromTo(p, hs[2], [hs[2][0] + before.w * sc, hs[2][1] + before.h * sc]);
  await expect.poll(async () => bbox((await strokes(B.page))[0].p).w).toBeGreaterThan(before.w * 1.7);
  const big = (await strokes(B.page))[0];
  expect(big.w).toBe(4);
  expect(bbox(big.p).w / bbox(big.p).h).toBeCloseTo(before.w / before.h, 1);
  expect(Math.abs(bbox(big.p).x0 - before.x0)).toBeLessThan(5);   // the opposite corner stays
  await p.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(async () => (await strokes(B.page))[0].p).toEqual(s1.p);

  // rotate a quarter turn with the round handle
  const hs2 = await jw(p, 'window.__jw.ink().handles()');
  const cx = (hs2[0][0] + hs2[2][0]) / 2, cy = (hs2[0][1] + hs2[2][1]) / 2, r = cy - hs2[4][1];
  await dragFromTo(p, hs2[4], [cx + r, cy]);
  await expect.poll(async () => bbox((await strokes(B.page))[0].p).h).toBeCloseTo(before.w, 0);
  expect(bbox((await strokes(B.page))[0].p).w).toBeCloseTo(before.h, 0);
  await p.screenshot({ path: `${SHOTS}/rotated.png` });
  await p.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(async () => (await strokes(B.page))[0].p).toEqual(s1.p);

  // mirror left-right: the box stays, the first point goes to the other side
  await p.getByRole('button', { name: 'Mirror left-right' }).click();
  await expect.poll(async () => (await strokes(B.page))[0].p[0]).toBeCloseTo(before.x1, 1);
  expect(bbox((await strokes(B.page))[0].p).x0).toBeCloseTo(before.x0, 1);
  await p.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(async () => (await strokes(B.page))[0].p).toEqual(s1.p);
  expect(errors).toEqual([]);
});

test('selection style: colour buttons, line type and width; undo', async () => {
  const p = A.page;
  expect(await selected(p)).toBe(1);
  await p.getByRole('button', { name: 'Recolour Red' }).click();
  await expect.poll(async () => (await strokes(B.page))[0].color).toBe('#d92d20');
  await p.getByRole('button', { name: 'Colour, width and line' }).click();
  const editor = p.locator('.menu.editor');
  await editor.getByRole('button', { name: 'Dotted' }).click();
  await expect.poll(async () => (await strokes(B.page))[0].dash).toBe('dot');
  await editor.getByLabel('Width').fill('7');
  await expect.poll(async () => (await strokes(B.page))[0].w).toBe(7);
  await closeMenu(p);
  for (let i = 0; i < 3; i++) await p.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(async () => (await strokes(B.page))[0]).toMatchObject({ color: '#7c3aed', dash: 'dash', w: 4 });
  expect(errors).toEqual([]);
});

test('duplicate, cut and paste', async () => {
  const p = A.page;
  expect(await selected(p)).toBe(1);
  const orig = (await strokes(p))[0];
  await p.getByRole('button', { name: 'Duplicate selection' }).click();
  await expect.poll(() => visible(B.page)).toBe(5);
  const copy = (await strokes(p))[4];
  expect(copy.p[0]).toBeCloseTo(orig.p[0] + 16, 2);
  expect(copy).toMatchObject({ color: orig.color, dash: 'dash', w: 4 });
  expect(await jw(p, 'window.__jw.ink().selected')).toBe(1);
  expect(await jw(p, `window.__jw.ink().selected === 1 && window.__jw.state.get('${copy.id}') !== undefined`)).toBe(true);

  await p.getByRole('button', { name: 'Cut selection' }).click();
  await expect.poll(() => visible(B.page)).toBe(4);
  await expect(p.getByTestId('selbar')).toBeHidden();
  await p.getByRole('button', { name: 'More' }).click();
  await p.getByRole('button', { name: 'Paste' }).click();
  await expect.poll(() => visible(B.page)).toBe(5);
  expect((await strokes(B.page))[4]).toMatchObject({ dash: 'dash', w: 4 });
  expect(await selected(p)).toBe(1);
  expect(errors).toEqual([]);
});

test('the eraser end of a pen erases, then the tip draws again', async () => {
  const p = A.page;
  await p.getByRole('button', { name: 'Black pen' }).click();
  const st = (await strokes(p))[1];
  const [x, y] = await jw(p, `window.__jw.ink().toScreen(${st.p[8]}, ${st.p[9]})`);
  await p.evaluate(([x, y]) => {
    const c = document.querySelector('canvas.ink:not(.ink-ov)')!;
    const ev = (type: string, dx: number, buttons: number) => c.dispatchEvent(new PointerEvent(type,
      { pointerId: 99, pointerType: 'pen', button: type === 'pointermove' ? -1 : 5, buttons, clientX: x + dx, clientY: y, bubbles: true }));
    ev('pointerdown', -10, 32); ev('pointermove', 0, 32); ev('pointermove', 10, 32); ev('pointerup', 10, 0);
  }, [x, y]);
  await expect.poll(() => visible(B.page)).toBe(4);
  await draw(p, 600, 700);
  await expect.poll(() => visible(B.page)).toBe(5);
  expect((await strokes(B.page))[4]).toMatchObject({ tool: 'pen', color: '#111111' });
  expect(errors).toEqual([]);
});

test('a shaky straight line on whole pixels is saved smooth, with a few points', async () => {
  const p = A.page;
  // 400 moves along a line, jittering a pixel up and down, as Safari gives a pen's points
  await p.mouse.move(300, 800); await p.mouse.down();
  for (let i = 1; i <= 400; i++) await p.mouse.move(300 + i, 800 + (i % 3 === 0 ? 1 : 0) - (i % 5 === 0 ? 1 : 0));
  await p.mouse.up();
  await expect.poll(() => visible(B.page)).toBe(6);
  const st = (await strokes(B.page))[5];
  expect(st.p.length / 2).toBeLessThanOrEqual(6);
  const [x0, y0] = await jw(p, `window.__jw.ink().toScreen(${st.p[0]}, ${st.p[1]})`);
  const [x1, y1] = await jw(p, `window.__jw.ink().toScreen(${st.p.at(-2)}, ${st.p.at(-1)})`);
  expect(Math.hypot(x0 - 300, y0 - 800)).toBeLessThan(1);   // the ends stay where the pen touched and lifted
  expect(Math.hypot(x1 - 700, y1 - 800)).toBeLessThan(1.5);
  expect(errors).toEqual([]);
});

test('the ink reaches the pen tip while drawing, on this screen and on the one that watches', async () => {
  const p = A.page;
  // darkest pixel around a screen point (CSS px) of the page canvas
  const darkest = (pg: typeof p, x: number, y: number) => pg.evaluate(([x, y]) => {
    const c = document.querySelector('canvas.ink') as HTMLCanvasElement, k = devicePixelRatio;
    const d = c.getContext('2d')!.getImageData(Math.round(x * k) - 2, Math.round(y * k) - 2, 5, 5).data;
    let m = 255;
    for (let i = 0; i < d.length; i += 4) m = Math.min(m, (d[i] + d[i + 1] + d[i + 2]) / 3);
    return m;
  }, [x, y]);
  await p.mouse.move(300, 900); await p.mouse.down();
  for (let i = 1; i <= 100; i++) await p.mouse.move(300 + 2 * i, 900);
  expect(await darkest(p, 500, 900)).toBeLessThan(128);
  // the same point on the other screen, which draws the strokes that come live
  const [o0, , o1] = [...await jw(p, 'window.__jw.ink().toScreen(0, 0)'), (await jw(p, 'window.__jw.ink().toScreen(1, 0)'))[0]];
  const sc = o1 - o0, oy = (await jw(p, 'window.__jw.ink().toScreen(0, 0)'))[1];
  const [bx, by] = await jw(B.page, `window.__jw.ink().toScreen(${(500 - o0) / sc}, ${(900 - oy) / sc})`);
  await expect.poll(() => darkest(B.page, bx, by)).toBeLessThan(128);
  await p.mouse.up();
  await expect.poll(() => visible(B.page)).toBe(7);
  expect(errors).toEqual([]);
});

test('with Smooth handwriting off, a stroke is raw: no tail message, every point saved', async () => {
  const p = A.page;
  await p.evaluate(() => localStorage.setItem('jw-smooth', 'off'));
  const before = await visible(B.page);
  await p.evaluate(() => {
    const w = window as any; w.__tails = 0;
    const ws = w.WebSocket.prototype, send = ws.send;
    ws.send = function (d: any) { if (typeof d === 'string' && d.includes('"t":"t"')) w.__tails++; return send.call(this, d); };
  });
  await p.mouse.move(300, 950); await p.mouse.down();
  for (let i = 1; i <= 60; i++) await p.mouse.move(300 + 3 * i, 950 + (i % 2));
  await p.mouse.up();
  await expect.poll(() => visible(B.page)).toBe(before + 1);
  expect(await p.evaluate(() => (window as any).__tails)).toBe(0);
  const st = (await strokes(B.page)).at(-1)!;
  expect(st.p.length / 2).toBe(61);
  await p.evaluate(() => localStorage.removeItem('jw-smooth'));
  expect(errors).toEqual([]);
});

test('toolbar on iPad portrait: nothing cut off, the pens scroll', async ({ browser }) => {
  const S = await device(browser, 'small', { width: 820, height: 1180 });
  const p = S.page;
  await p.goto(BASE + noteHash);
  await expect(p.getByTestId('status')).toHaveClass(/synced/);
  await p.locator('.toolbar').screenshot({ path: `${SHOTS}/toolbar-820-default.png` });
  const inView = async () => {
    for (const b of await p.locator('.toolbar > button, .toolbar > .dot, .pens').all()) {
      const r = (await b.boundingBox())!;
      expect(r.x).toBeGreaterThanOrEqual(0);
      expect(r.x + r.width).toBeLessThanOrEqual(820);
    }
  };
  await inView();
  // eight more pens: the strip scrolls, the rest of the bar stays in view
  for (let i = 0; i < 8; i++) { await p.getByRole('button', { name: 'Add pen' }).click(); await closeMenu(p); }
  await expect(p.locator('[data-testid=pens] .pen')).toHaveCount(13);
  await inView();
  expect(await p.locator('.pens').evaluate(e => e.scrollWidth > e.clientWidth)).toBe(true);
  await p.locator('.toolbar').screenshot({ path: `${SHOTS}/toolbar-820-13pens.png` });
  // the selection bar fits too
  await p.getByRole('button', { name: 'Lasso' }).click();
  const st = (await strokes(p))[0];
  const [x, y] = await jw(p, `window.__jw.ink().toScreen(${st.p[8]}, ${st.p[9]})`);
  await tap(p, x, y);
  await expect(p.getByTestId('selbar')).toBeVisible();
  const r = (await p.getByTestId('selbar').boundingBox())!;
  expect(r.x).toBeGreaterThanOrEqual(0);
  expect(r.x + r.width).toBeLessThanOrEqual(820);
  await p.screenshot({ path: `${SHOTS}/ipad-portrait-selection.png` });
  expect(errors).toEqual([]);
});

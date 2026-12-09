// End-to-end for the defaults of every note, gesture assignments, swipes and one-shot tools.
import { expect, test, type Browser, type Page } from '@playwright/test';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 20000 + Math.floor(Math.random() * 20000);
const BASE = `http://127.0.0.1:${PORT}/write/`;
const PHONE = { width: 412, height: 915 };
let dir: string, server: ChildProcess;
const links: Record<string, string> = {};
const errors: string[] = [];

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'jw-e2e-gest-'));
  for (const n of ['ipad', 'phone'])
    links[n] = execFileSync(process.execPath, ['scripts/key.ts', n], { env: { ...process.env, DATA_DIR: dir, PUBLIC_URL: BASE } }).toString().trim();
  server = spawn(process.execPath, ['server/main.ts'], { env: { ...process.env, PORT: String(PORT), DATA_DIR: dir, BASE_PATH: '/write' } });
  await new Promise<void>(res => server.stdout!.on('data', d => { if (String(d).includes('just-write on')) res(); }));
});
test.afterAll(() => { server?.kill(); rmSync(dir, { recursive: true, force: true }); });

async function device(browser: Browser, name: string, viewport = { width: 1366, height: 1024 }, opts: { touch?: boolean; init?: Record<string, string> } = {}) {
  const ctx = await browser.newContext({ viewport, hasTouch: opts.touch ?? false });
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
async function newNote(p: Page) {
  await p.getByRole('button', { name: '+ New note' }).click();
  await expect(p).toHaveURL(/#n=/);
  await expect.poll(() => jw(p, 'window.__jw.ink().pages')).toBeGreaterThan(0);
  return new URL(p.url()).hash;
}
async function draw(p: Page, x: number, y: number) {
  await p.mouse.move(x, y); await p.mouse.down();
  for (let i = 1; i <= 10; i++) await p.mouse.move(x + i * 10, y + Math.sin(i) * 12);
  await p.mouse.up();
}
/** The Settings panel: from the gear on the notes list, or More > Settings in a note. */
async function settings(p: Page) {
  if (await p.locator('.menu, .spanel').count()) { await p.keyboard.press('Escape'); }
  if (p.url().includes('#n=')) {
    await p.getByRole('button', { name: 'More' }).click();
    await p.getByTestId('settings-menu').click();
  } else await p.getByRole('button', { name: 'Settings' }).click();
  return p.getByTestId('settings-panel');
}
/** Goes into a screen of the open panel from its root. */
const into = (p: Page, testid: string) => p.getByTestId('settings-panel').getByTestId(testid).click();
const back = (p: Page) => p.getByTestId('settings-panel').getByRole('button', { name: /^Back to/ }).click();
async function assign(p: Page, gesture: string, action: string) {
  const m = await settings(p);
  await into(p, 'gestures-menu');
  await m.getByRole('button', { name: gesture, exact: true }).click();
  await m.getByRole('button', { name: action, exact: true }).click();   // choosing goes back to Gestures
  await expect(m.getByRole('button', { name: gesture, exact: true })).toContainText(action);
}

test('a default lock applies to a new note; the note\'s own switch overrides it', async ({ browser }) => {
  const { ctx, page: p } = await device(browser, 'ipad');
  const m = await settings(p);
  await into(p, 'defaults-menu');
  await m.getByRole('switch', { name: 'Open at fit width' }).click();
  await m.getByRole('switch', { name: 'Lock zoom' }).click();
  await expect(m.getByRole('switch', { name: 'Lock zoom' })).toHaveAttribute('aria-checked', 'true');
  await p.keyboard.press('Escape');
  const a = await newNote(p);
  const v = await jw(p, 'window.__jw.ink()');
  expect(v.s).toBeCloseTo(v.W / 595, 3);   // opened at fit width
  expect(v.ox).toBe(0);
  expect(await jw(p, 'window.__jw.locks()')).toEqual({ zoom: true, pan: false });
  await p.mouse.move(700, 600);
  await p.keyboard.down('Control'); await p.mouse.wheel(0, -200); await p.keyboard.up('Control');
  await p.waitForTimeout(250);
  expect((await jw(p, 'window.__jw.ink()')).s).toBe(v.s);
  // the note's own switch: off for this note only
  await p.getByRole('button', { name: 'More' }).click();
  const sw = p.getByRole('switch', { name: 'Lock zoom' });
  await expect(sw).toHaveAttribute('aria-checked', 'true');
  await sw.click();
  expect(await jw(p, 'window.__jw.locks()')).toEqual({ zoom: false, pan: false });
  // a default changed from inside the note reaches it at once where it has no own value
  const m2 = await settings(p);
  await into(p, 'defaults-menu');
  await m2.getByRole('switch', { name: 'Scroll up and down only' }).click();
  expect(await jw(p, 'window.__jw.locks()')).toEqual({ zoom: false, pan: true });
  await p.keyboard.press('Escape');
  // another new note takes the defaults; the first keeps its own value
  await p.getByRole('button', { name: 'Back to notes' }).click();
  await newNote(p);
  expect(await jw(p, 'window.__jw.locks()')).toEqual({ zoom: true, pan: true });
  await p.goto(BASE + a);
  await expect.poll(() => jw(p, 'window.__jw.locks()')).toEqual({ zoom: false, pan: true });
  await ctx.close();
  expect(errors).toEqual([]);
});

test('reassigning the two-finger tap; swipes only with up/down on; a slanted scroll never swipes', async ({ browser }) => {
  const { ctx, page: p } = await device(browser, 'phone', PHONE, { touch: true, init: { 'jw-finger': 'off' } });
  await newNote(p);
  const cdp = await ctx.newCDPSession(p);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', pts: { x: number; y: number }[]) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts });
  const tap2 = async () => { await touch('touchStart', [{ x: 150, y: 500 }, { x: 220, y: 500 }]); await touch('touchEnd', []); };
  const drag = async (x: number, y: number, dx: number, dy: number) => {
    await touch('touchStart', [{ x, y }]);
    for (let i = 1; i <= 8; i++) await touch('touchMove', [{ x: x + i * dx, y: y + i * dy }]);
    await touch('touchEnd', []);
    await p.waitForTimeout(600);   // momentum ends
  };
  const tool = () => jw(p, 'window.__jw.tool()');
  const pen = () => p.locator('.pens .pen').first().click();
  await tap2(); await p.waitForTimeout(600);   // the first touch in a page is slow in Chromium
  await draw(p, 100, 400);
  await expect.poll(() => jw(p, 'window.__jw.visibleIds().length')).toBe(1);

  // two-finger tap: Eraser instead of undo
  await assign(p, 'Two-finger tap', 'Eraser');
  await p.keyboard.press('Escape');
  await p.waitForTimeout(400);   // a touch right after a pen or mouse stroke is taken for the palm
  await tap2();
  await expect.poll(tool).toBe('eraser');
  await expect(p.getByTestId('gesture-label')).toHaveText('Eraser');
  await expect(p.getByTestId('gesture-label')).toHaveCount(0, { timeout: 3000 });
  expect(await jw(p, 'window.__jw.visibleIds().length')).toBe(1);   // no undo
  await pen();

  // a swipe action turns the default "Scroll up and down only" on, and says so
  const m = await settings(p);
  await into(p, 'defaults-menu');
  await expect(m.getByRole('switch', { name: 'Scroll up and down only' })).toHaveAttribute('aria-checked', 'false');
  await assign(p, 'Swipe left', 'Lasso');
  await expect(p.getByTestId('swipe-hint')).toBeVisible();
  await back(p);
  await into(p, 'defaults-menu');
  await expect(m.getByRole('switch', { name: 'Scroll up and down only' })).toHaveAttribute('aria-checked', 'true');
  await p.keyboard.press('Escape');
  expect(await jw(p, 'window.__jw.locks().pan')).toBe(true);

  // a swipe left fires; the view does not move
  const v0 = await jw(p, 'window.__jw.ink()');
  await drag(300, 600, -15, 1);
  await expect.poll(tool).toBe('lasso');
  await expect(p.getByTestId('gesture-label')).toHaveText('Lasso');
  expect((await jw(p, 'window.__jw.ink()')).ox).toBe(v0.ox);
  await pen();
  // too short, a swipe right (Nothing), and a slanted vertical scroll: no action
  await drag(300, 600, -8, 0);
  await drag(100, 600, 15, 0);
  await drag(300, 700, -6, -30);
  expect(await tool()).toBe('pen');
  // with this note's "Scroll up and down only" off, a swipe is a sideways scroll
  await p.getByRole('button', { name: 'More' }).click();
  await p.getByRole('switch', { name: 'Scroll up and down only' }).click();
  await p.keyboard.press('Escape');
  const v1 = await jw(p, 'window.__jw.ink()');
  await drag(300, 600, -15, 0);
  expect(await tool()).toBe('pen');
  expect((await jw(p, 'window.__jw.ink()')).ox).not.toBe(v1.ox);
  await ctx.close();
  expect(errors).toEqual([]);
});

test('no browser menu on the page (a two-finger tap or a long press opens it on touch screens)', async ({ browser }) => {
  const { ctx, page: p } = await device(browser, 'phone', PHONE, { touch: true });
  await newNote(p);
  const prevented = await p.evaluate(() => {
    const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 150, clientY: 500 });
    document.querySelector('canvas.ink')!.dispatchEvent(e);
    return e.defaultPrevented;
  });
  expect(prevented).toBe(true);
  await ctx.close();
});

test('no arrow under a pen or a finger on the page; the mouse keeps it', async ({ browser }) => {
  const { ctx, page: p } = await device(browser, 'ipad');
  await newNote(p);
  const cursorAfter = (pointerType: string) => p.evaluate(t => {
    const c = document.querySelector('canvas.ink') as HTMLCanvasElement;
    c.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: t, clientX: 400, clientY: 500 }));
    return getComputedStyle(c).cursor;
  }, pointerType);
  expect(await cursorAfter('pen')).toBe('none');
  expect(await cursorAfter('mouse')).not.toBe('none');
  expect(await cursorAfter('touch')).toBe('none');
  await ctx.close();
  expect(errors).toEqual([]);
});

test('one-shot shape returns to the pen; the eraser stays by default', async ({ browser }) => {
  const { ctx, page: p } = await device(browser, 'ipad');
  const m = await settings(p);
  await into(p, 'tools-menu');
  await m.getByTestId('oneshot-shape').getByRole('button', { name: 'Back to the pen' }).click();
  await expect(m.getByTestId('oneshot-shape').getByRole('button', { name: 'Back to the pen' })).toHaveAttribute('aria-pressed', 'true');
  await expect(m.getByTestId('oneshot-eraser').getByRole('button', { name: 'Stay on the eraser' })).toHaveAttribute('aria-pressed', 'true');
  await p.keyboard.press('Escape');
  await newNote(p);
  const tool = () => jw(p, 'window.__jw.tool()');
  await p.getByRole('button', { name: 'Shapes' }).click();
  expect(await tool()).toBe('line');
  await draw(p, 300, 300);
  await expect.poll(() => jw(p, 'window.__jw.visibleIds().length')).toBe(1);
  await expect.poll(tool).toBe('pen');
  // from a key too
  await p.keyboard.press('s');
  expect(await tool()).toBe('line');
  await draw(p, 300, 500);
  await expect.poll(tool).toBe('pen');
  await p.keyboard.press('e');
  await p.mouse.move(280, 290); await p.mouse.down(); await p.mouse.move(420, 310, { steps: 8 }); await p.mouse.up();
  await expect.poll(() => jw(p, 'window.__jw.visibleIds().length')).toBe(1);
  expect(await tool()).toBe('eraser');
  // the pen's side button held: its action runs once and nothing is drawn
  await p.locator('.pens .pen').first().click();
  await assign(p, 'Pen side button', 'Lasso');
  await p.keyboard.press('Escape');
  const cdp = await ctx.newCDPSession(p);
  const pen = (type: string, x: number, buttons: number) => cdp.send('Input.dispatchMouseEvent',
    { type, x, y: 700, button: type === 'mouseMoved' ? 'none' : 'right', buttons, clickCount: 1, pointerType: 'pen' } as any);
  await pen('mousePressed', 300, 2);
  for (let x = 310; x <= 400; x += 10) await pen('mouseMoved', x, 2);
  await pen('mouseReleased', 400, 0);
  await expect.poll(tool).toBe('lasso');
  expect(await jw(p, 'window.__jw.visibleIds().length')).toBe(1);
  await ctx.close();
  expect(errors).toEqual([]);
});

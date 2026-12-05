// Settings > Look: colours (Warm paper / Calm) and bar shape (Full width / Floating) of this device.
// The body class changes at once, survives a reload, and the note's page shows in the new colours.
// With SHOTS=1 it also saves screenshots of every combination to test-results/look/.
import { expect, test, type Page } from '@playwright/test';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 20000 + Math.floor(Math.random() * 20000);
const BASE = `http://127.0.0.1:${PORT}/write/`;
const OUT = 'test-results/look';
let dir: string, server: ChildProcess, link = '';

test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'jw-e2e-look-'));
  mkdirSync(OUT, { recursive: true });
  const now = Date.now();
  for (const [id, title, folder] of [['n1', 'Dynamics 3: modal analysis', 'Lectures'], ['n2', 'Weekly sync', ''], ['n3', 'Reading list', '']]) {
    mkdirSync(join(dir, 'notes', id), { recursive: true });
    writeFileSync(join(dir, 'notes', id, 'note.json'), JSON.stringify({ id, title, folder: folder || undefined, bg: 'lined', created: now - 5e4, changed: now - 1e4 }));
  }
  link = execFileSync(process.execPath, ['scripts/key.ts', 'look'], { env: { ...process.env, DATA_DIR: dir, PUBLIC_URL: BASE } }).toString().trim();
  server = spawn(process.execPath, ['server/main.ts'], { env: { ...process.env, PORT: String(PORT), DATA_DIR: dir, BASE_PATH: '/write' } });
  await new Promise<void>(res => server.stdout!.on('data', d => { if (String(d).includes('just-write on')) res(); }));
});
test.afterAll(() => { server?.kill(); rmSync(dir, { recursive: true, force: true }); });

async function open(browser: import('@playwright/test').Browser, width: number, height: number) {
  const ctx = await browser.newContext({ viewport: { width, height }, hasTouch: true });
  await ctx.addInitScript(() => { localStorage.setItem('jw-tip-seen', '1'); localStorage.setItem('jw-follow', 'off'); localStorage.setItem('jw-finger', 'off'); });
  const page = await ctx.newPage();
  await page.goto(link);
  await expect(page.getByTestId('status')).toHaveClass(/synced/);
  return { ctx, page };
}
const pick = async (p: Page, row: string, label: string) => {
  await p.getByRole('button', { name: 'Settings' }).click();
  await p.locator('.menu').last().getByTestId(row).getByRole('button', { name: label }).click();
};
const cls = (p: Page) => p.evaluate(() => document.body.className);

test('Settings > Look changes the body class at once and keeps it after a reload', async ({ browser }) => {
  const { ctx, page: p } = await open(browser, 1180, 820);
  expect(await cls(p)).toContain('look-warm');          // the default
  expect(await cls(p)).not.toContain('bar-float');
  const warmDesk = await p.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await pick(p, 'look-colours', 'Calm');
  expect(await cls(p)).toContain('look-calm');
  expect(await cls(p)).not.toContain('look-warm');
  expect(await p.evaluate(() => getComputedStyle(document.body).backgroundColor)).not.toBe(warmDesk);
  await p.locator('.menu').last().getByTestId('look-bar').getByRole('button', { name: 'Floating' }).click();
  expect(await cls(p)).toContain('bar-float');
  await p.reload();
  await expect(p.getByTestId('status')).toHaveClass(/synced/);
  expect(await cls(p)).toContain('look-calm');
  expect(await cls(p)).toContain('bar-float');
  // back to the defaults
  await pick(p, 'look-colours', 'Warm paper');
  await p.locator('.menu').last().getByTestId('look-bar').getByRole('button', { name: 'Full width' }).click();
  expect(await cls(p)).toContain('look-warm');
  expect(await cls(p)).not.toContain('bar-float');
  await ctx.close();
});

test('the page of an open note takes the colours, and the floating bar keeps content below it', async ({ browser }) => {
  const { ctx, page: p } = await open(browser, 1180, 820);
  await p.goto(BASE + '#n=n1');
  await expect(p.locator('canvas.ink').first()).toBeVisible();
  const paper = () => p.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>('canvas.ink')!, g = c.getContext('2d')!;
    // a point in the middle of the page, between the ruled lines
    const d = g.getImageData(Math.round(c.width / 2) + 7, Math.round(c.height / 2) + 7, 1, 1).data;
    return [d[0], d[1], d[2]];
  });
  await expect.poll(paper).toEqual([0xff, 0xfd, 0xf8]);     // Warm paper #fffdf8
  await p.evaluate(() => { localStorage.setItem('jw-colours', 'calm'); dispatchEvent(new Event('jw-look')); document.body.className = 'in-note look-calm'; });
  await expect.poll(paper).toEqual([0xff, 0xff, 0xff]);     // Calm: white
  await p.evaluate(() => { localStorage.setItem('jw-bar', 'float'); document.body.classList.add('bar-float'); });
  const r = await p.evaluate(() => {
    const groups = [...document.querySelectorAll('.toolbar .bgrp')].map(g => g.getBoundingClientRect());
    return { n: groups.length, left: groups[0].left, right: groups[1].right, bottom: Math.max(...groups.map(g => g.bottom)), bar: document.querySelector('.toolbar')!.getBoundingClientRect().bottom };
  });
  expect(r.n).toBe(2);
  expect(r.left).toBeGreaterThanOrEqual(10); expect(r.right).toBeLessThanOrEqual(1180 - 10);
  expect(r.bar).toBeGreaterThan(r.bottom);                 // the top inset (bar bottom) is below both panels
  await ctx.close();
});

test('the floating bar has a full screen switch next to Back; the full bar does not', async ({ browser }) => {
  const { ctx, page: p } = await open(browser, 1180, 820);
  await p.goto(BASE + '#n=n1');
  await expect(p.locator('canvas.ink').first()).toBeVisible();
  const fs = p.getByTestId('fullscreen');
  await expect(fs).toBeHidden();                            // full bar
  await p.evaluate(() => { localStorage.setItem('jw-bar', 'float'); document.body.classList.add('bar-float'); });
  await expect(fs).toBeVisible();
  await expect(fs).toHaveAttribute('aria-label', 'Full screen');
  // it sits in the left panel, after Back
  expect(await p.evaluate(() => document.querySelector('.toolbar .bgrp')!.contains(document.querySelector('[data-testid="fullscreen"]')))).toBe(true);
  await fs.click();
  await expect.poll(() => p.evaluate(() => !!document.fullscreenElement)).toBe(true);
  await expect(fs).toHaveAttribute('aria-label', 'Exit full screen');
  await fs.click();
  await expect.poll(() => p.evaluate(() => !!document.fullscreenElement)).toBe(false);
  await expect(fs).toHaveAttribute('aria-label', 'Full screen');
  await ctx.close();
});

test('the floating bar can hide its tools panel; Back stays, and the choice is kept', async ({ browser }) => {
  const { ctx, page: p } = await open(browser, 1180, 820);
  await p.goto(BASE + '#n=n1');
  await expect(p.locator('canvas.ink').first()).toBeVisible();
  const toggle = p.getByTestId('tools-toggle'), tools = p.locator('.toolbar .bgrp.tools');
  await expect(toggle).toBeHidden();                        // full bar: no switch
  await p.evaluate(() => { localStorage.setItem('jw-bar', 'float'); document.body.classList.add('bar-float'); });
  await expect(tools).toBeVisible();
  await toggle.click();
  await expect(tools).toBeHidden();
  await expect(p.getByRole('button', { name: 'Back to notes' })).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-label', 'Show the tools');
  await p.reload();
  await expect(p.locator('canvas.ink').first()).toBeVisible();
  await expect(tools).toBeHidden();
  await p.getByTestId('tools-toggle').click();
  await expect(tools).toBeVisible();
  await expect(p.getByRole('button', { name: 'More', exact: true })).toBeVisible();
  // the full bar always shows the tools, whatever the switch says
  await p.getByTestId('tools-toggle').click();
  await p.evaluate(() => document.body.classList.remove('bar-float'));
  await expect(p.getByRole('button', { name: 'More', exact: true })).toBeVisible();
  await ctx.close();
});

// ---------- screenshots (SHOTS=1) ----------
const SETS: [string, string, string][] = [['warm-full', 'warm', 'full'], ['calm-full', 'calm', 'full'], ['warm-float', 'warm', 'float']];
const SIZES: [string, number, number, boolean][] = [['ipad', 1180, 820, false], ['phone', 412, 915, true]];
test('screenshots of every look', async ({ browser }) => {
  test.skip(!process.env.SHOTS, 'set SHOTS=1');
  test.setTimeout(240_000);
  let first = true;
  for (const [sz, w, h, touch] of SIZES) for (const [name, col, bar] of SETS) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: touch, isMobile: touch, deviceScaleFactor: 1 });
    await ctx.addInitScript(([c, b]) => {
      localStorage.setItem('jw-tip-seen', '1'); localStorage.setItem('jw-follow', 'off'); localStorage.setItem('jw-finger', 'off');
      localStorage.setItem('jw-colours', c); localStorage.setItem('jw-bar', b);
    }, [col, bar]);
    const p = await ctx.newPage();
    await p.goto(link);
    await expect(p.getByTestId('status')).toHaveClass(/synced/);
    await p.screenshot({ path: `${OUT}/list-${sz}-${name}.png` });
    await p.goto(BASE + '#n=n1');
    await expect(p.locator('canvas.ink').first()).toBeVisible();
    await p.waitForTimeout(600);
    if (first) {   // a few strokes, once: the note keeps them for the other shots
      first = false;
      for (let i = 0; i < 4; i++) {
        const y = 200 + i * 40, x0 = w * 0.25;
        await p.mouse.move(x0, y); await p.mouse.down();
        for (let k = 1; k <= 24; k++) await p.mouse.move(x0 + k * (w * 0.02), y + Math.sin(k) * 9);
        await p.mouse.up();
      }
    }
    await p.waitForTimeout(300);
    await p.screenshot({ path: `${OUT}/note-${sz}-${name}.png` });
    await p.keyboard.press('e');   // the eraser as the active tool
    await p.screenshot({ path: `${OUT}/note-eraser-${sz}-${name}.png` });
    if (sz === 'ipad') {   // the More menu over the page
      await p.getByRole('button', { name: 'More', exact: true }).click();
      await p.waitForTimeout(200);
      await p.screenshot({ path: `${OUT}/menu-${sz}-${name}.png` });
    }
    await ctx.close();
  }
});

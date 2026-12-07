// End-to-end for the Settings panel: it sits on the right over the page with nothing behind it,
// screens go in and back, and on a phone it fills the screen. Screenshots go to SETTINGS_SHOTS if set.
import { expect, test, type Browser } from '@playwright/test';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 20000 + Math.floor(Math.random() * 20000);
const BASE = `http://127.0.0.1:${PORT}/write/`;
const SHOTS = process.env.SETTINGS_SHOTS ?? 'test-results/settings-shots';
let dir: string, server: ChildProcess, link = '';

test.beforeAll(async () => {
  mkdirSync(SHOTS, { recursive: true });
  dir = mkdtempSync(join(tmpdir(), 'jw-e2e-spanel-'));
  link = execFileSync(process.execPath, ['scripts/key.ts', 'tablet'], { env: { ...process.env, DATA_DIR: dir, PUBLIC_URL: BASE } }).toString().trim();
  server = spawn(process.execPath, ['server/main.ts'], { env: { ...process.env, PORT: String(PORT), DATA_DIR: dir, BASE_PATH: '/write' } });
  await new Promise<void>(res => server.stdout!.on('data', d => { if (String(d).includes('just-write on')) res(); }));
});
test.afterAll(() => { server?.kill(); rmSync(dir, { recursive: true, force: true }); });

async function open(browser: Browser, width: number, height: number, colours = 'warm') {
  const ctx = await browser.newContext({ viewport: { width, height }, hasTouch: width < 600, isMobile: width < 600 });
  await ctx.addInitScript(c => { localStorage.setItem('jw-tip-seen', '1'); localStorage.setItem('jw-follow', 'off'); localStorage.setItem('jw-colours', c); }, colours);
  const page = await ctx.newPage();
  await page.goto(link);
  await expect(page.getByTestId('status')).toHaveClass(/synced/);
  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByTestId('settings-panel')).toBeVisible();
  return { ctx, page };
}

test('panel: 360 px on the right, nothing over the page; into Gestures, pick, back, Done closes', async ({ browser }) => {
  const { ctx, page: p } = await open(browser, 1366, 1024);
  const panel = p.getByTestId('settings-panel');
  const box = (await panel.boundingBox())!;
  expect(box).toMatchObject({ x: 1366 - 360, y: 0, width: 360, height: 1024 });
  // no backdrop: the page left of the panel is what is under the pointer, and no layer covers it
  expect(await p.evaluate(() => document.elementFromPoint(100, 500)?.closest('.spanel, .modal-back') ?? null)).toBeNull();
  expect(await p.locator('.modal-back').count()).toBe(0);
  await expect(panel.getByRole('heading')).toHaveText('Settings');
  await expect(panel.getByRole('button', { name: /^Back to/ })).toBeHidden();
  for (const n of ['Pens', 'Palette', 'Gestures', 'Defaults for notes', 'Look', 'Tools', 'Follow', 'Maths solver', 'Help'])
    await expect(panel.getByRole('button', { name: n, exact: true })).toBeVisible();
  await expect(panel.getByRole('switch', { name: 'Draw with finger' })).toBeVisible();
  await expect(panel.getByText('Settings of this device.')).toBeVisible();
  await expect(panel.getByTestId('version')).toHaveText(/^Version /);
  await p.screenshot({ path: `${SHOTS}/root-1366x1024.png` });

  await panel.getByTestId('gestures-menu').click();
  await expect(panel.getByRole('heading')).toHaveText('Gestures');
  await expect(panel.getByRole('button', { name: 'Back to Settings' })).toHaveText('‹ Settings');
  await expect(panel.getByRole('button', { name: 'Two-finger tap', exact: true })).toContainText('Undo');
  await p.screenshot({ path: `${SHOTS}/gestures-1366x1024.png` });
  await panel.getByRole('button', { name: 'Two-finger tap', exact: true }).click();
  await expect(panel.getByRole('heading')).toHaveText('Two-finger tap');
  await expect(panel.getByRole('button', { name: 'Back to Gestures' })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Undo', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await panel.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect(panel.getByRole('heading')).toHaveText('Gestures');
  await expect(panel.getByRole('button', { name: 'Two-finger tap', exact: true })).toContainText('Redo');
  await panel.getByRole('button', { name: 'Back to Settings' }).click();
  await expect(panel.getByRole('heading')).toHaveText('Settings');
  await expect(panel.getByTestId('gestures-menu')).toContainText('Double tap');

  await panel.getByRole('button', { name: 'Done' }).click();
  await expect(panel).toHaveCount(0);
  // Esc closes it too, and only one panel is ever open
  await p.getByRole('button', { name: 'Settings' }).click();
  await expect(p.locator('.spanel')).toHaveCount(1);
  await p.keyboard.press('Escape');
  await expect(p.locator('.spanel')).toHaveCount(0);
  await ctx.close();
});

test('panel in Dark: Look screen', async ({ browser }) => {
  const { ctx, page: p } = await open(browser, 1366, 1024, 'dark');
  const panel = p.getByTestId('settings-panel');
  await panel.getByTestId('look-menu').click();
  await expect(panel.getByTestId('look-colours').getByRole('button', { name: 'Dark' })).toHaveAttribute('aria-pressed', 'true');
  await p.screenshot({ path: `${SHOTS}/look-dark-1366x1024.png` });
  await ctx.close();
});

test('panel on a phone fills the screen', async ({ browser }) => {
  const { ctx, page: p } = await open(browser, 390, 800);
  const panel = p.getByTestId('settings-panel');
  expect(await panel.boundingBox()).toMatchObject({ x: 0, y: 0, width: 390, height: 800 });
  await p.screenshot({ path: `${SHOTS}/root-phone-390x800.png` });
  await panel.getByTestId('pens-menu').click();
  await expect(panel.getByRole('heading')).toHaveText('Pens');
  await p.screenshot({ path: `${SHOTS}/pens-phone-390x800.png` });
  await panel.getByRole('button', { name: 'Done' }).click();
  await expect(panel).toHaveCount(0);
  await ctx.close();
});

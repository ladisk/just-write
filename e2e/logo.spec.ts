// End-to-end for the logo in the corner of a note (Settings > Logo): pick, switch, remove, reload,
// fixed while the page moves, the pen goes through it, not in the PDF. The logo is generated here.
import { expect, test, type Page } from '@playwright/test';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 20000 + Math.floor(Math.random() * 20000);
const BASE = `http://127.0.0.1:${PORT}/write/`;
const SHOTS = 'test-results/screens';
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="300" height="100"><rect width="300" height="100" rx="20" fill="#2b4c7e"/><circle cx="50" cy="50" r="30" fill="#fff"/></svg>');
let dir: string, server: ChildProcess, link = '';

test.beforeAll(async () => {
  mkdirSync(SHOTS, { recursive: true });
  dir = mkdtempSync(join(tmpdir(), 'jw-e2e-logo-'));
  link = execFileSync(process.execPath, ['scripts/key.ts', 'laptop'], { env: { ...process.env, DATA_DIR: dir, PUBLIC_URL: BASE } }).toString().trim();
  server = spawn(process.execPath, ['server/main.ts'], { env: { ...process.env, PORT: String(PORT), DATA_DIR: dir, BASE_PATH: '/write' } });
  await new Promise<void>(res => server.stdout!.on('data', d => { if (String(d).includes('just-write on')) res(); }));
});
test.afterAll(() => { server?.kill(); rmSync(dir, { recursive: true, force: true }); });

const jw = (p: Page, expr: string) => p.evaluate(`window.__jw ? (${expr}) : null`) as Promise<any>;
const visible = (p: Page) => jw(p, 'window.__jw.visibleIds().length');
const panel = (p: Page) => p.getByTestId('settings-panel');

async function openLogo(p: Page) {
  await p.getByRole('button', { name: 'More' }).click();
  await p.getByRole('button', { name: 'Settings…' }).click();
  await panel(p).getByTestId('logo-menu').click();
}
async function pick(p: Page, button: string, file: { name: string; mimeType: string; buffer: Buffer }) {
  const chooser = p.waitForEvent('filechooser');
  await panel(p).getByRole('button', { name: button }).click();
  await (await chooser).setFiles(file);
}
async function exportPdf(p: Page) {
  await p.getByRole('button', { name: 'More' }).click();
  const dl = p.waitForEvent('download');
  await p.getByRole('button', { name: 'Export PDF' }).click();
  // the dates in the file change with every export
  return readFileSync(await (await dl).path()).toString('latin1').replace(/D:\d{14}Z?/g, 'D:');
}

test('logo: pick, fixed in the corner, the pen goes through it, not in the PDF, switch, reload, remove', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 1024 }, acceptDownloads: true });
  await ctx.addInitScript(() => localStorage.setItem('jw-tip-seen', '1'));
  const p = await ctx.newPage(), errors: string[] = [];
  p.on('pageerror', e => errors.push(e.message));
  p.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await p.goto(link);
  await expect(p.getByTestId('status')).toHaveClass(/synced/);
  await p.getByRole('button', { name: '+ New note' }).click();
  await expect(p).toHaveURL(/#n=/);
  const logo = p.getByTestId('logo');
  await expect(logo).toBeHidden();   // off by default

  const stroke = async () => {   // ends in the corner, across the place of the logo
    await p.mouse.move(1000, 980); await p.mouse.down();
    await p.mouse.move(1340, 995, { steps: 12 }); await p.mouse.up();
  };
  await stroke();
  await expect.poll(() => visible(p)).toBe(1);
  const pdf = await exportPdf(p);

  await openLogo(p);
  await expect(panel(p).getByRole('switch', { name: 'Show the logo' })).toHaveCount(0);
  await pick(p, 'Pick image', { name: 'logo.svg', mimeType: 'image/svg+xml', buffer: SVG });
  const show = panel(p).getByRole('switch', { name: 'Show the logo' });
  await expect(show).toHaveAttribute('aria-checked', 'true');
  await p.screenshot({ path: `${SHOTS}/logo-settings.png` });
  await panel(p).getByRole('button', { name: 'Done' }).click();
  const corner = { x: 1366 - 12 - 120, y: 1024 - 12 - 40, width: 120, height: 40 };   // 3:1 kept
  await expect.poll(() => logo.boundingBox()).toEqual(corner);
  await p.screenshot({ path: `${SHOTS}/logo-a4.png` });

  expect(await exportPdf(p)).toBe(pdf);

  // the same stroke again, now with the logo over it: the same points
  await stroke();
  await expect.poll(() => visible(p)).toBe(2);
  const [a, b] = await jw(p, 'window.__jw.state.visible().map(e => e.stroke.p)');
  expect(b).toEqual(a);

  const moves = async () => {
    await p.mouse.move(600, 600);
    await p.mouse.wheel(0, 300);
    await p.keyboard.press('Control+=');
    await p.waitForTimeout(200);
    expect(await logo.boundingBox()).toEqual(corner);
  };
  await moves();
  await p.getByRole('button', { name: 'More' }).click();
  await p.getByRole('button', { name: 'Page style…' }).click();
  await p.locator('.menu button', { hasText: 'Infinite canvas' }).click();
  await p.getByTestId('status').click();   // closes the menu
  await expect.poll(() => jw(p, 'window.__jw.ink().pages')).toBe(0);
  await moves();
  await p.screenshot({ path: `${SHOTS}/logo-infinite.png` });

  await p.reload();
  await expect.poll(() => logo.boundingBox()).toEqual(corner);

  await openLogo(p);
  await show.click();
  await expect(logo).toBeHidden();
  await p.reload();
  await expect(p.getByTestId('status')).toHaveClass(/synced/);
  await expect(logo).toBeHidden();
  await openLogo(p);
  await show.click();   // the image was kept
  await expect(logo).toBeVisible();

  // a file that is no image: a message, and the old logo stays
  const kept = await logo.getAttribute('src');
  await pick(p, 'Change image', { name: 'bad.png', mimeType: 'image/png', buffer: Buffer.from('no image') });
  await expect(p.locator('.modal')).toContainText('could not be read');
  await p.locator('.modal').getByRole('button', { name: 'OK' }).click();
  expect(await logo.getAttribute('src')).toBe(kept);

  await panel(p).getByRole('button', { name: 'Remove logo' }).click();
  await expect(logo).toBeHidden();
  await expect(panel(p).getByRole('button', { name: 'Pick image' })).toBeVisible();
  expect(await p.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('jw-logo')))).toEqual([]);

  await panel(p).getByRole('button', { name: 'Done' }).click();
  await p.getByRole('button', { name: 'Back to notes' }).click();
  await expect(logo).toHaveCount(0);
  expect(errors).toEqual([]);
  await ctx.close();
});

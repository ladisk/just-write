// Keyboard shortcuts in a note (laptop): undo/redo, select all, copy/paste, tool keys, Follow,
// and no reaction inside a dialog.
import { expect, test, type Page } from '@playwright/test';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 20000 + Math.floor(Math.random() * 20000);
const BASE = `http://127.0.0.1:${PORT}/write/`;
let dir: string, server: ChildProcess, link = '';

test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'jw-e2e-keys-'));
  link = execFileSync(process.execPath, ['scripts/key.ts', 'laptop'], { env: { ...process.env, DATA_DIR: dir, PUBLIC_URL: BASE } }).toString().trim();
  server = spawn(process.execPath, ['server/main.ts'], { env: { ...process.env, PORT: String(PORT), DATA_DIR: dir, BASE_PATH: '/write' } });
  await new Promise<void>(res => server.stdout!.on('data', d => { if (String(d).includes('just-write on')) res(); }));
});
test.afterAll(() => { server?.kill(); rmSync(dir, { recursive: true, force: true }); });

const jw = (p: Page, expr: string) => p.evaluate(`window.__jw ? (${expr}) : null`) as Promise<any>;
const visible = (p: Page) => jw(p, 'window.__jw.visibleIds().length');
async function draw(p: Page, x: number, y: number) {
  await p.mouse.move(x, y); await p.mouse.down();
  for (let i = 1; i <= 12; i++) await p.mouse.move(x + i * 8, y + Math.sin(i) * 10);
  await p.mouse.up();
}

test('keyboard shortcuts', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 1024 } });
  const p = await ctx.newPage();
  await p.goto(link);
  await expect(p.getByTestId('status')).toHaveClass(/synced/);
  await p.getByRole('button', { name: '+ New note' }).click();
  await expect.poll(() => jw(p, 'window.__jw.ink().pages')).toBeGreaterThan(0);
  const tool = () => p.locator('.toolbar .tool.on').first().getAttribute('data-tool');

  // titles show the keys
  await expect(p.getByRole('button', { name: 'Lasso' })).toHaveAttribute('title', 'Lasso (L)');
  await expect(p.getByRole('button', { name: 'Undo' })).toHaveAttribute('title', 'Undo (Ctrl+Z)');

  // undo and redo
  await draw(p, 300, 300); await draw(p, 300, 400);
  await expect.poll(() => visible(p)).toBe(2);
  await p.keyboard.press('Control+z');
  await expect.poll(() => visible(p)).toBe(1);
  await p.keyboard.press('Control+Shift+z');
  await expect.poll(() => visible(p)).toBe(2);
  await p.keyboard.press('Control+z');
  await p.keyboard.press('Control+y');
  await expect.poll(() => visible(p)).toBe(2);

  // select all, copy, paste, delete
  await p.keyboard.press('Control+a');
  await expect.poll(() => jw(p, 'window.__jw.ink().selected')).toBe(2);
  await p.keyboard.press('Control+c');
  await p.keyboard.press('Escape');
  await expect.poll(() => jw(p, 'window.__jw.ink().selected')).toBe(0);
  await p.keyboard.press('Control+v');
  await expect.poll(() => visible(p)).toBe(4);
  await expect.poll(() => jw(p, 'window.__jw.ink().selected')).toBe(2);
  await p.keyboard.press('Control+x');
  await expect.poll(() => visible(p)).toBe(2);
  await p.keyboard.press('Control+a');
  await p.keyboard.press('Delete');
  await expect.poll(() => visible(p)).toBe(0);
  await p.keyboard.press('Control+z');
  await expect.poll(() => visible(p)).toBe(2);

  // tool keys, Follow, zoom
  await p.keyboard.press('e');
  expect(await tool()).toBe('eraser');
  await p.keyboard.press('l');
  expect(await tool()).toBe('lasso');
  await p.keyboard.press('2');
  await expect(p.locator('.pens .pen').nth(1)).toHaveClass(/on/);
  await p.keyboard.press('1');
  await expect(p.locator('.pens .pen').first()).toHaveClass(/on/);
  const f = (await p.getByTestId('follow').getAttribute('aria-pressed')) === 'true';
  await p.keyboard.press('f');
  await expect(p.getByTestId('follow')).toHaveAttribute('aria-pressed', String(!f));
  const s0 = await jw(p, 'window.__jw.ink().s');
  await p.keyboard.press('Control+=');
  await expect.poll(() => jw(p, 'window.__jw.ink().s')).toBeGreaterThan(s0);
  await p.keyboard.press('Control+-');
  await p.keyboard.press('0');
  await expect.poll(() => jw(p, 'window.__jw.ink().s')).toBeCloseTo(1366 / 595, 1);

  // keys in the rename dialog do not trigger anything
  await p.getByRole('button', { name: 'More' }).click();
  await p.getByTestId('title').click();
  const box = p.getByRole('textbox');
  await box.fill('');
  const before = await p.getByTestId('follow').getAttribute('aria-pressed');
  await box.pressSequentially('fle1 ');
  await p.keyboard.press('Control+a');
  await expect(box).toHaveValue('fle1 ');
  expect(await p.getByTestId('follow').getAttribute('aria-pressed')).toBe(before);
  expect(await visible(p)).toBe(2);
  expect(await jw(p, 'window.__jw.ink().selected')).toBe(0);
  await p.keyboard.press('Escape');
  expect(await tool()).toBe('pen');
  await ctx.close();
});

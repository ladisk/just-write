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

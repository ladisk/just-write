// End-to-end for the tools of the second round: lasso, shapes, laser, copy and paste,
// folders and page kinds. A real server on a temp data dir, two devices.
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
  dir = mkdtempSync(join(tmpdir(), 'jw-e2e-tools-'));
  mkdirSync(SHOTS, { recursive: true });
  for (const n of ['ipad', 'laptop'])
    links[n] = execFileSync(process.execPath, ['scripts/key.ts', n], { env: { ...process.env, DATA_DIR: dir, PUBLIC_URL: BASE } }).toString().trim();
  server = spawn(process.execPath, ['server/main.ts'], { env: { ...process.env, PORT: String(PORT), DATA_DIR: dir, BASE_PATH: '/write' } });
  await new Promise<void>(res => server.stdout!.on('data', d => { if (String(d).includes('just-write on')) res(); }));
});
test.afterAll(() => { server?.kill(); rmSync(dir, { recursive: true, force: true }); });

async function device(browser: Browser, name: string) {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 1024 }, acceptDownloads: true });
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push(`${name}: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error') errors.push(`${name}: ${m.text()}`); });
  await page.goto(links[name]);
  await expect(page.getByTestId('status')).toHaveClass(/synced/);
  return { ctx, page };
}

const jw = (p: Page, expr: string) => p.evaluate(`window.__jw ? (${expr}) : null`) as Promise<any>;
const visible = (p: Page) => jw(p, 'window.__jw.visibleIds().length');
const strokes = (p: Page) => jw(p, 'window.__jw.state.visible().map(e => e.stroke ? { color: e.stroke.color, p: e.stroke.p } : { img: e.img })');

async function draw(p: Page, x: number, y: number) {
  await p.mouse.move(x, y);
  await p.mouse.down();
  for (let i = 1; i <= 12; i++) await p.mouse.move(x + i * 8, y + Math.sin(i) * 10);
  await p.mouse.up();
}
/** A loop around a rectangle of the screen. */
async function loop(p: Page, x0: number, y0: number, x1: number, y1: number) {
  await p.mouse.move(x0, y0); await p.mouse.down();
  await p.mouse.move(x1, y0, { steps: 6 }); await p.mouse.move(x1, y1, { steps: 6 });
  await p.mouse.move(x0, y1, { steps: 6 }); await p.mouse.move(x0, y0, { steps: 6 });
  await p.mouse.up();
}
async function newNote(p: Page) {
  await p.getByRole('button', { name: '+ New note' }).click();
  await expect(p).toHaveURL(/#n=/);
  return new URL(p.url()).hash;
}

let A: { ctx: BrowserContext; page: Page }, B: { ctx: BrowserContext; page: Page }, noteHash = '';

test('lasso selects, moves, recolours and deletes; the other device follows', async ({ browser }) => {
  A = await device(browser, 'ipad');
  noteHash = await newNote(A.page);
  B = await device(browser, 'laptop');
  await B.page.goto(BASE + noteHash);
  await expect(B.page.getByTestId('status')).toHaveClass(/synced/);

  await draw(A.page, 300, 300);
  await draw(A.page, 300, 500);
  await expect.poll(() => visible(B.page)).toBe(2);
  const before = await strokes(A.page);

  await A.page.getByRole('button', { name: 'Lasso' }).click();
  await loop(A.page, 280, 270, 420, 340);   // only the first stroke
  await expect.poll(() => jw(A.page, 'window.__jw.ink().selected')).toBe(1);
  await expect(A.page.getByTestId('selbar')).toBeVisible();
  await A.page.screenshot({ path: `${SHOTS}/lasso-selected.png` });

  // drag the selection by (100, 50) screen px
  await A.page.mouse.move(340, 300); await A.page.mouse.down();
  await A.page.mouse.move(440, 350, { steps: 8 }); await A.page.mouse.up();
  const s = await jw(A.page, 'window.__jw.ink().s');
  await expect.poll(async () => (await strokes(B.page))[0].p[0]).toBeCloseTo(before[0].p[0] + 100 / s, 1);
  expect((await strokes(B.page))[1].p).toEqual(before[1].p);
  // the moved stroke is drawn on screen at its new place (it once went invisible after a drop)
  const darkAt = (x0: number, y0: number, w: number, h: number) => A.page.evaluate(([x0, y0, w, h]) => {
    const c = document.querySelector('canvas.ink:not(.ink-ov)') as HTMLCanvasElement, k = c.width / c.clientWidth;
    const r = c.getBoundingClientRect();
    const d = c.getContext('2d')!.getImageData((x0 - r.left) * k, (y0 - r.top) * k, w * k, h * k).data;
    let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] < 90 && d[i + 1] < 90 && d[i + 2] < 90 && d[i + 3] > 200) n++;
    return n;
  }, [x0, y0, w, h]);
  await expect.poll(() => darkAt(410, 335, 80, 30)).toBeGreaterThan(20);
  await A.page.mouse.move(450, 350); await A.page.mouse.down();   // a second drag and drop
  await A.page.mouse.move(450, 360, { steps: 4 }); await A.page.mouse.up();
  await expect.poll(() => darkAt(410, 345, 80, 30)).toBeGreaterThan(20);

  // recolour with a colour button of the selection bar
  await A.page.getByRole('button', { name: 'Recolour Red' }).click();
  await expect.poll(async () => (await strokes(B.page)).map((x: any) => x.color).sort()).toEqual(['#111111', '#d92d20']);
  expect(await jw(A.page, 'window.__jw.ink().selected')).toBe(1);   // still the lasso

  // undo the recolour and the two moves
  await A.page.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(async () => (await strokes(B.page)).map((x: any) => x.color)).toEqual(['#111111', '#111111']);
  await A.page.getByRole('button', { name: 'Undo' }).click();
  await A.page.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(async () => (await strokes(B.page))[0].p).toEqual(before[0].p);

  // delete
  await A.page.getByRole('button', { name: 'Delete selection' }).click();
  await expect.poll(() => visible(B.page)).toBe(1);
  await A.page.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => visible(B.page)).toBe(2);
  // the Delete key deletes the selection too
  await loop(A.page, 280, 270, 420, 340);
  await expect.poll(() => jw(A.page, 'window.__jw.ink().selected')).toBe(1);
  await A.page.keyboard.press('Delete');
  await expect.poll(() => visible(B.page)).toBe(1);
  await A.page.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => visible(B.page)).toBe(2);
  expect(errors).toEqual([]);
});

test('shapes are saved as strokes', async () => {
  await A.page.getByRole('button', { name: 'Shapes' }).click();   // picks the last shape
  await A.page.getByRole('button', { name: 'Shapes' }).click();   // a second tap opens the menu
  await A.page.getByRole('button', { name: 'Rectangle' }).click();
  await A.page.mouse.move(600, 300); await A.page.mouse.down();
  await A.page.mouse.move(800, 420, { steps: 5 }); await A.page.mouse.up();
  await expect.poll(() => visible(B.page)).toBe(3);
  const r = (await strokes(B.page))[2];
  expect(r.p).toHaveLength(10);   // closed rectangle: 5 points
  expect(r.p[0]).toBe(r.p[8]);
  await A.page.getByRole('button', { name: 'Shapes' }).click();
  await A.page.getByRole('button', { name: 'Arrow' }).click();
  await A.page.mouse.move(600, 500); await A.page.mouse.down();
  await A.page.mouse.move(800, 560, { steps: 5 }); await A.page.mouse.up();
  await expect.poll(() => visible(B.page)).toBe(4);
  expect((await strokes(B.page))[3].p).toHaveLength(10);
  await A.page.screenshot({ path: `${SHOTS}/shapes.png` });
});

test('laser pointer reaches the follower and is never saved', async () => {
  await A.page.getByRole('button', { name: 'Laser pointer' }).click();
  await A.page.mouse.move(500, 700); await A.page.mouse.down();
  await A.page.mouse.move(700, 760, { steps: 10 });
  await expect.poll(() => jw(B.page, 'window.__jw.ink().laser')).toBeGreaterThan(3);
  await A.page.mouse.up();
  await expect.poll(() => jw(B.page, 'window.__jw.ink().laser'), { timeout: 3000 }).toBe(0);   // faded
  expect(await visible(B.page)).toBe(4);
});

test('a longer laser trail stays longer, also on the follower', async () => {
  await A.page.evaluate(() => localStorage.setItem('jw-laser', '3000'));
  await A.page.mouse.move(500, 700); await A.page.mouse.down();
  await A.page.mouse.move(700, 760, { steps: 10 });
  await expect.poll(() => jw(B.page, 'window.__jw.ink().laser')).toBeGreaterThan(3);
  await A.page.mouse.up();
  await A.page.waitForTimeout(1800);   // past the default 1 s
  expect(await jw(A.page, 'window.__jw.ink().laser')).toBeGreaterThan(3);
  expect(await jw(B.page, 'window.__jw.ink().laser')).toBeGreaterThan(3);
  await expect.poll(() => jw(B.page, 'window.__jw.ink().laser'), { timeout: 4000 }).toBe(0);
  await A.page.evaluate(() => localStorage.removeItem('jw-laser'));
});

test('copy in one note, paste into another', async () => {
  await A.page.getByRole('button', { name: 'Lasso' }).click();
  await loop(A.page, 580, 280, 820, 600);   // the two shapes
  await expect.poll(() => jw(A.page, 'window.__jw.ink().selected')).toBe(2);
  await A.page.getByRole('button', { name: 'Copy selection' }).click();
  await A.page.getByRole('button', { name: 'Back to notes' }).click();
  const second = await newNote(A.page);
  expect(second).not.toBe(noteHash);
  await A.page.getByRole('button', { name: 'More' }).click();
  await A.page.getByRole('button', { name: 'Paste' }).click();
  await expect.poll(() => visible(A.page)).toBe(2);
  expect(await jw(A.page, 'window.__jw.ink().selected')).toBe(2);   // selected, so it can be moved
  // the pasted shapes are centred in the view
  const [cx, cy] = await jw(A.page, '(() => { const d = window.__jw.ink(); return [(d.W / 2 - d.ox) / d.s, ((d.H + 57) / 2 - d.oy) / d.s]; })()');
  const pts = (await strokes(A.page)).flatMap((x: any) => x.p);
  const xs = pts.filter((_: number, i: number) => i % 2 === 0), ys = pts.filter((_: number, i: number) => i % 2 === 1);
  expect((Math.min(...xs) + Math.max(...xs)) / 2).toBeCloseTo(cx, 0);
  expect((Math.min(...ys) + Math.max(...ys)) / 2).toBeCloseTo(cy, 0);
  await A.page.screenshot({ path: `${SHOTS}/pasted.png` });
  // drag the pasted selection
  const [sx, sy] = await jw(A.page, `window.__jw.ink().toScreen(${cx}, ${cy})`);
  await A.page.mouse.move(sx, sy); await A.page.mouse.down();
  await A.page.mouse.move(sx - 100, sy + 80, { steps: 6 }); await A.page.mouse.up();
  await expect.poll(async () => (await strokes(A.page))[0].p[0]).not.toBe(pts[0]);
  expect(errors).toEqual([]);
});

test('folders: create, nest, move a note, rename, delete when empty', async () => {
  const p = A.page;
  await p.goto(BASE);
  await expect(p.locator('ul.notes li .title')).toHaveCount(2);
  const ask = async (text: string) => { await p.locator('.modal input').fill(text); await p.locator('.modal button[type=submit]').click(); };
  await p.getByRole('button', { name: '+ Folder' }).click();
  await ask('VD');
  await p.getByRole('button', { name: 'VD' }).click();
  await expect(p.getByTestId('crumbs')).toContainText('VD');
  await p.getByRole('button', { name: '+ Folder' }).click();
  await ask('vaja 1');
  await expect(p.locator('li.folder')).toHaveCount(1);
  await p.getByRole('button', { name: 'All notes' }).click();

  // move the first note into VD/vaja 1
  await p.getByRole('button', { name: 'Note actions' }).first().click();
  await p.locator('.menu').getByRole('button', { name: 'Move to folder' }).click();
  await p.locator('.choices button', { hasText: 'VD / vaja 1' }).click();
  await expect(p.locator('ul.notes li:not(.folder) .open')).toHaveCount(1);
  await p.locator('li.folder .open').click();                     // VD
  await p.locator('li.folder .open', { hasText: 'vaja 1' }).click();
  await expect(p.locator('ul.notes li:not(.folder):not(.crumbs) .open')).toHaveCount(1);
  await expect(p.getByTestId('crumbs')).toContainText('All notes/VD/vaja 1');
  await p.screenshot({ path: `${SHOTS}/folder.png` });

  // the other device sees the note in the folder
  await B.page.goto(BASE + '#f=' + encodeURIComponent('VD/vaja 1'));
  await expect(B.page.locator('ul.notes li:not(.folder):not(.crumbs) .open')).toHaveCount(1);

  // rename VD; the note moves along
  await p.getByRole('button', { name: 'All notes' }).click();
  await p.getByRole('button', { name: 'Rename folder' }).click();
  await ask('Dinamika');
  await expect(p.locator('li.folder .title')).toHaveText(/Dinamika/);
  // the other device's open folder is gone: it goes up to the top level, which shows the new name
  await expect(B.page.locator('li.folder .title')).toHaveText(/Dinamika/);

  // a folder with a note asks first (its notes would go to the trash); after moving the note out it is empty
  await p.getByRole('button', { name: 'Delete folder' }).click();
  await expect(p.locator('.modal h2')).toHaveText('Delete folder "Dinamika" with its 1 note? The notes go to the trash.');
  await p.locator('.modal button', { hasText: 'Cancel' }).click();
  await p.locator('li.folder .open').click();
  await p.locator('li.folder .open').click();
  await p.getByRole('button', { name: 'Note actions' }).click();
  await p.locator('.menu').getByRole('button', { name: 'Move to folder' }).click();
  await p.locator('.choices button', { hasText: 'top level' }).click();
  await expect(p.locator('ul.notes li.empty')).toHaveText('This folder is empty.');
  await p.getByRole('button', { name: 'Dinamika' }).click();
  await p.getByRole('button', { name: 'Delete folder' }).click();
  await p.locator('.modal .danger').click();
  await expect(p.locator('li.folder')).toHaveCount(0);
  await p.getByRole('button', { name: 'All notes' }).click();
  await p.getByRole('button', { name: 'Delete folder' }).click();
  await p.locator('.modal .danger').click();
  await expect(p.locator('li.folder')).toHaveCount(0);
  await expect(p.locator('ul.notes li .open')).toHaveCount(2);
  expect(errors).toEqual([]);
});

test('page kinds: lined, grid, dots, infinite canvas; stored in the meta', async () => {
  const p = A.page;
  await p.goto(BASE + noteHash);
  await expect.poll(() => visible(p)).toBe(4);
  for (const bg of ['Lined', 'Grid', 'Dots']) {
    await p.getByRole('button', { name: 'More' }).click();
    await p.getByRole('button', { name: 'Page style…' }).click();
    await p.locator('.menu button', { hasText: bg }).click();
    await p.getByTestId('status').click();   // closes the menu
    await p.waitForTimeout(150);
    await p.screenshot({ path: `${SHOTS}/page-${bg.toLowerCase()}.png` });
  }
  await p.getByRole('button', { name: 'More' }).click();
  await p.getByRole('button', { name: 'Page style…' }).click();
  await p.locator('.menu button', { hasText: 'Infinite canvas' }).click();
  await p.getByTestId('status').click();   // closes the menu
  await expect.poll(() => jw(p, 'window.__jw.ink().pages')).toBe(0);
  await p.mouse.move(600, 600);
  for (let i = 0; i < 10; i++) await p.mouse.wheel(-200, 0);   // sideways works on an infinite canvas
  await p.waitForTimeout(150);
  await p.screenshot({ path: `${SHOTS}/page-infinite.png` });
  // the other device gets the meta and shows the same kind
  await B.page.goto(BASE + noteHash);
  await expect.poll(() => jw(B.page, 'window.__jw.ink().pages')).toBe(0);
  await p.reload();
  await expect.poll(() => jw(p, 'window.__jw.ink().pages')).toBe(0);
  await p.getByRole('button', { name: 'More' }).click();
  await p.getByRole('button', { name: 'Page style…' }).click();
  await expect(p.locator('.menu button', { hasText: 'Dots' })).toHaveAttribute('aria-pressed', 'true');
  await p.getByTestId('status').click();
  await p.getByRole('button', { name: 'More' }).click();
  await p.getByRole('button', { name: 'Page style…' }).click();
  await p.locator('.menu button', { hasText: 'A4 pages' }).click();
  await p.getByTestId('status').click();   // closes the menu
  await expect.poll(() => jw(B.page, 'window.__jw.ink().pages')).toBe(2);
  expect(errors).toEqual([]);
});

test('overlapping highlights look like one even layer', async () => {
  const p = A.page;
  await p.getByRole('button', { name: 'Back to notes' }).click();
  await newNote(p);
  await p.getByRole('button', { name: 'Highlighter' }).click();
  const k = await jw(p, 'window.__jw.ink().s');   // screen px per pt
  for (const y of [400, 400 + 6 * k]) {   // two strokes 12 pt wide, 6 pt apart
    await p.mouse.move(300, y); await p.mouse.down();
    await p.mouse.move(600, y, { steps: 12 }); await p.mouse.up();
  }
  await expect.poll(() => visible(p)).toBe(2);
  expect(await jw(p, 'window.__jw.state.visible().map(e => e.stroke.w)')).toEqual([12, 12]);
  await p.getByRole('button', { name: 'Blue pen' }).click();
  const rgb = (x: number, y: number) => p.evaluate(([x, y]) => {
    const c = document.querySelector('canvas.ink:not(.ink-ov)') as HTMLCanvasElement, k = c.width / c.clientWidth;
    const r = c.getBoundingClientRect();
    return [...c.getContext('2d')!.getImageData(Math.round((x - r.left) * k), Math.round((y - r.top) * k), 1, 1).data].slice(0, 3);
  }, [x, y]);
  const paper = await rgb(450, 470);
  await expect.poll(async () => (await rgb(450, 400 + 3 * k)).join()).not.toBe(paper.join());
  const one = await rgb(450, 400 - 4 * k), both = await rgb(450, 400 + 3 * k), other = await rgb(450, 400 + 10 * k);
  expect(one).not.toEqual(paper);
  for (let i = 0; i < 3; i++) {
    expect(Math.abs(both[i] - one[i])).toBeLessThanOrEqual(2);
    expect(Math.abs(other[i] - one[i])).toBeLessThanOrEqual(2);
  }
  expect(errors).toEqual([]);
});

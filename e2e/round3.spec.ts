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

async function device(browser: Browser, name: string, viewport = { width: 1366, height: 1024 }, opts: { touch?: boolean; init?: Record<string, string> } = {}) {
  const ctx = await browser.newContext({ viewport, acceptDownloads: true, hasTouch: opts.touch ?? false });
  if (opts.init) await ctx.addInitScript(kv => { for (const [k, v] of Object.entries(kv)) if (localStorage.getItem(k) === null) localStorage.setItem(k, v); }, opts.init);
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

const pins = (p: Page) => jw(p, 'window.__jw.pins()') as Promise<{ id: string; collapsed: boolean; redraws: number; area: number[]; win: number[] }[]>;

test('pin an area: a floating window that moves, collapses and updates with new strokes', async ({ browser }) => {
  A = await device(browser, 'ipad');
  await A.page.goto(BASE + noteHash);
  await expect.poll(() => visible(A.page)).toBe(1);
  B = await device(browser, 'laptop');
  await B.page.goto(BASE + noteHash);
  await expect.poll(() => visible(B.page)).toBe(1);
  const p = A.page;
  await p.getByRole('button', { name: 'More' }).click();
  await p.getByRole('button', { name: 'Pin area' }).click();
  await expect(p.getByTestId('pick-hint')).toBeVisible();
  await p.mouse.move(250, 250); await p.mouse.down();
  await p.mouse.move(450, 400, { steps: 5 }); await p.mouse.up();
  await expect(p.getByTestId('pin')).toHaveCount(1);
  await expect(p.getByTestId('pick-hint')).toHaveCount(0);
  expect(await visible(p)).toBe(1);   // the drag did not draw
  await expect.poll(async () => (await pins(p))[0].redraws).toBeGreaterThan(0);
  await p.screenshot({ path: `${SHOTS}/pin-1366x1024.png` });

  // a tap inside the window does not draw; a drag moves it
  const win = p.getByTestId('pin');
  const bb = (await win.boundingBox())!;
  await p.mouse.click(bb.x + bb.width / 2, bb.y + bb.height / 2);
  await p.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2); await p.mouse.down();
  await p.mouse.move(bb.x + bb.width / 2 - 300, bb.y + bb.height / 2 + 200, { steps: 6 }); await p.mouse.up();
  expect(await visible(p)).toBe(1);
  const moved = (await win.boundingBox())!;
  expect(Math.round(moved.x)).toBe(Math.round(bb.x - 300));
  expect(Math.round(moved.y)).toBe(Math.round(bb.y + 200));
  // up to the top of the screen, over the bar, and back
  const cx = moved.x + moved.width / 2, cy = moved.y + moved.height / 2;
  await p.mouse.move(cx, cy); await p.mouse.down();
  await p.mouse.move(cx, cy - 2000, { steps: 6 }); await p.mouse.up();
  const top = (await win.boundingBox())!;
  expect(Math.round(top.y)).toBe(4);
  expect(top.y).toBeLessThan((await p.locator('.toolbar').boundingBox())!.height);
  await p.mouse.move(cx, top.y + moved.height / 2); await p.mouse.down();
  await p.mouse.move(cx, top.y + moved.height / 2 + (moved.y - 4), { steps: 6 }); await p.mouse.up();
  expect(Math.round((await win.boundingBox())!.y)).toBe(Math.round(moved.y));

  // the window stays while the view scrolls; a stroke in the area, here and from the other device, redraws it
  await p.mouse.wheel(0, 120);
  await expect(win).toBeVisible();
  await p.mouse.wheel(0, -120);
  let before = (await pins(p))[0].redraws;
  await draw(p, 270, 300);
  await expect.poll(() => visible(p)).toBe(2);
  await expect.poll(async () => (await pins(p))[0].redraws).toBeGreaterThan(before);
  before = (await pins(p))[0].redraws;
  await draw(p, 700, 800);   // outside the area: no redraw
  await expect.poll(() => visible(p)).toBe(3);
  await p.waitForTimeout(100);
  expect((await pins(p))[0].redraws).toBe(before);
  await draw(B.page, 280, 330);
  await expect.poll(() => visible(p)).toBe(4);
  await expect.poll(async () => (await pins(p))[0].redraws).toBeGreaterThan(before);

  // resize keeps the aspect of the area
  const cv0 = (await win.locator('canvas').boundingBox())!;
  const grip = (await win.locator('.pin-resize').boundingBox())!;
  await p.mouse.move(grip.x + 14, grip.y + 14); await p.mouse.down();
  await p.mouse.move(grip.x + 114, grip.y + 14, { steps: 5 }); await p.mouse.up();
  const cv1 = (await win.locator('canvas').boundingBox())!;
  expect(Math.round(cv1.width)).toBe(Math.round(cv0.width + 100));
  expect(cv1.height / cv1.width).toBeCloseTo(cv0.height / cv0.width, 1);

  // collapse to a tab and back
  await win.getByRole('button', { name: 'Collapse pin' }).click();
  await expect(win).toBeHidden();
  await expect(p.getByTestId('pin-tab')).toBeVisible();
  await p.screenshot({ path: `${SHOTS}/pin-collapsed-1366x1024.png` });
  await p.getByTestId('pin-tab').click();
  await expect(win).toBeVisible();

  // a second pin from a selection; both survive a reload
  await p.getByRole('button', { name: 'Lasso' }).click();
  await p.mouse.move(680, 770); await p.mouse.down();
  await p.mouse.move(820, 770, { steps: 4 }); await p.mouse.move(820, 840, { steps: 4 });
  await p.mouse.move(680, 840, { steps: 4 }); await p.mouse.move(680, 770, { steps: 4 }); await p.mouse.up();
  await expect(p.getByTestId('selbar')).toBeVisible();
  await p.getByRole('button', { name: 'Pin selection' }).click();
  await expect(p.getByTestId('pin')).toHaveCount(2);
  await p.reload();
  await expect(p.getByTestId('pin')).toHaveCount(2);
  // go to the area; close
  await p.getByTestId('pin').first().getByRole('button', { name: 'Close pin' }).click();
  await expect(p.getByTestId('pin')).toHaveCount(1);
  await p.getByTestId('pin').first().getByRole('button', { name: 'Go to pinned area' }).click();
  // the other device has no pins
  expect(await pins(B.page)).toEqual([]);
  await A.ctx.close();
  expect(errors).toEqual([]);
});

/** A solid w x h PNG (opaque, so the app stores it as JPEG). */
async function png(w: number, h: number, rgb: [number, number, number]) {
  const { deflateSync, crc32 } = await import('node:zlib');
  const row = Buffer.alloc(1 + w * 3);
  for (let x = 0; x < w; x++) row.set(rgb, 1 + x * 3);
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]), crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const images = (p: Page) => jw(p, 'window.__jw.state.visible().filter(e => e.img).map(e => e.img)') as Promise<{ asset: string; x: number; y: number; w: number; h: number }[]>;

test('insert an image: shown, moved with the lasso, kept after reload, on the other device and in the PDF', async ({ browser }) => {
  A = await device(browser, 'ipad');
  const p = A.page;
  const hash = await newNote(p);
  await B.page.goto(BASE + hash);
  await expect.poll(() => jw(B.page, 'window.__jw.ink().pages')).toBeGreaterThan(0);
  await draw(p, 200, 200);
  await expect.poll(() => visible(p)).toBe(1);
  await p.getByRole('button', { name: 'More' }).click();
  const chooser = p.waitForEvent('filechooser');
  await p.getByRole('button', { name: 'Insert image' }).click();
  await (await chooser).setFiles({ name: 'pic.png', mimeType: 'image/png', buffer: await png(3000, 1500, [220, 40, 40]) });
  await expect.poll(async () => (await images(p))?.length).toBe(1);
  const [g] = await images(p);
  expect(g.w / g.h).toBeCloseTo(2, 2);
  expect(g.w).toBeLessThanOrEqual(476);
  expect(await jw(p, 'window.__jw.ink().selected')).toBe(1);
  await expect(p.getByRole('button', { name: 'Lasso' })).toHaveClass(/on/);
  await expect.poll(() => jw(p, 'window.__jw.ink().images')).toBe(1);
  // the stored file was scaled down to 2000 px and made a JPEG
  const stored = await p.evaluate(async (sha) => {
    const d: IDBDatabase = await new Promise(r => { const q = indexedDB.open('just-write'); q.onsuccess = () => r(q.result); });
    const row: any = await new Promise(r => { const q = d.transaction('assets').objectStore('assets').get(sha); q.onsuccess = () => r(q.result); });
    const bm = await createImageBitmap(new Blob([row.bytes]));
    return { type: row.type, w: bm.width, h: bm.height };
  }, g.asset);
  expect(stored).toEqual({ type: 'image/jpeg', w: 2000, h: 1000 });
  await p.screenshot({ path: `${SHOTS}/image-selected-1366x1024.png` });

  // move it with the lasso: drag inside the selection
  const [sx, sy] = await jw(p, `window.__jw.ink().toScreen(${g.x + g.w / 2}, ${g.y + g.h / 2})`);
  await p.mouse.move(sx, sy); await p.mouse.down();
  await p.mouse.move(sx + 60, sy + 40, { steps: 6 }); await p.mouse.up();
  await expect.poll(async () => (await images(p))[0].x).not.toBe(g.x);
  const moved = (await images(p))[0];
  expect(moved.w).toBe(g.w);

  // the other device gets the op, then fetches the file over HTTP
  await expect.poll(async () => (await images(B.page))[0]?.x).toBe(moved.x);
  await expect.poll(() => jw(B.page, 'window.__jw.ink().images'), { timeout: 15_000 }).toBe(1);

  // after a reload it comes from this device's store
  await p.reload();
  await expect.poll(async () => (await images(p))?.length).toBe(1);
  await expect.poll(() => jw(p, 'window.__jw.ink().images')).toBe(1);

  // in the PDF export, beneath the stroke
  await p.getByRole('button', { name: 'More' }).click();
  const dl = p.waitForEvent('download');
  await p.getByRole('button', { name: 'Export PDF' }).click();
  const d = await dl;
  const { PDFDocument, PDFName, PDFDict } = await import('pdf-lib');
  const { readFileSync } = await import('node:fs');
  const out = `${SHOTS}/../image-note.pdf`;
  await d.saveAs(out);
  const doc = await PDFDocument.load(readFileSync(out));
  const xo = doc.getPage(0).node.Resources()!.lookup(PDFName.of('XObject'), PDFDict);
  expect(xo.keys().length).toBe(1);

  // inserted while offline: sent once online, then the other device shows it
  await A.ctx.setOffline(true);
  await expect(p.getByTestId('status')).toHaveClass(/offline/);
  await p.getByRole('button', { name: 'More' }).click();
  const ch2 = p.waitForEvent('filechooser');
  await p.getByRole('button', { name: 'Insert image' }).click();
  await (await ch2).setFiles({ name: 'blue.png', mimeType: 'image/png', buffer: await png(300, 300, [30, 60, 220]) });
  await expect.poll(async () => (await images(p))?.length).toBe(2);
  await expect.poll(() => jw(p, 'window.__jw.ink().images')).toBe(2);
  await A.ctx.setOffline(false);
  await expect.poll(async () => (await images(B.page))?.length, { timeout: 20_000 }).toBe(2);
  await expect.poll(() => jw(B.page, 'window.__jw.ink().images'), { timeout: 20_000 }).toBe(2);
  await A.ctx.close();
  expect(errors).toEqual([]);
});

const pal = (p: Page) => jw(p, 'window.__jw.palette()') as Promise<{ open: boolean; x: number; y: number; moves: number; edge: number } | null>;

test('floating palette: off by default, loaded when on, picks tools, moves by drag', async ({ browser }) => {
  A = await device(browser, 'ipad');
  const p = A.page;
  const scripts: string[] = [];
  p.on('request', r => { if (r.url().endsWith('.js')) scripts.push(r.url()); });
  await p.goto(BASE + noteHash);
  await expect.poll(() => visible(p)).toBeGreaterThan(0);
  const n0 = await visible(p);
  await expect(p.getByTestId('palette')).toHaveCount(0);
  expect(scripts.some(u => /\/palette-[\w-]+\.js$/.test(u))).toBe(false);

  await p.getByRole('button', { name: 'More' }).click();
  await p.getByTestId('settings-menu').click();
  await p.getByTestId('palette-menu').click();
  await p.getByRole('switch', { name: 'Floating palette' }).click();
  await expect(p.getByTestId('palette')).toHaveCount(1);
  expect(scripts.some(u => /\/palette-[\w-]+\.js$/.test(u))).toBe(true);
  await expect(p.getByTestId('settings-panel')).toContainText('Double tap the page to bring it there.');
  await p.getByRole('button', { name: 'Done' }).click();

  // a tap on the button opens the ring; picking a tool keeps it open; nothing is drawn
  const hub = p.getByTestId('palette-hub');
  await hub.click();
  expect((await pal(p))!.open).toBe(true);
  await p.locator('.palette [data-pal="lasso"]').click();
  await expect(p.getByRole('button', { name: 'Lasso', exact: true })).toHaveClass(/on/);
  expect((await pal(p))!.open).toBe(true);
  await p.screenshot({ path: `${SHOTS}/palette-open-1366x1024.png` });
  const pen = p.locator('.palette .it').first();
  await pen.click();
  await expect(p.locator('.toolbar .pen.on')).toHaveCount(1);
  expect(await visible(p)).toBe(n0);
  await hub.click();
  expect((await pal(p))!.open).toBe(false);

  // drag the button: it moves and keeps the place
  const b0 = (await hub.boundingBox())!;
  await p.mouse.move(b0.x + 26, b0.y + 26); await p.mouse.down();
  await p.mouse.move(b0.x + 326, b0.y + 126, { steps: 6 }); await p.mouse.up();
  const at = (await pal(p))!;
  expect(Math.round(at.x)).toBe(Math.round(b0.x + 26 + 300));
  expect(await visible(p)).toBe(n0);
  expect(JSON.parse(await p.evaluate(() => localStorage.getItem('jw-palette-pos')!)).landscape).toEqual({ x: Math.round(at.x), y: Math.round(at.y) });

  // a stroke next to the palette: it stays where it is
  await draw(p, at.x + 104, at.y + 50);
  await expect.poll(() => visible(p)).toBe(n0 + 1);
  expect(await pal(p)).toMatchObject({ x: at.x, y: at.y });

  // switched off: gone
  await p.getByRole('button', { name: 'More' }).click();
  await p.getByTestId('settings-menu').click();
  await p.getByTestId('palette-menu').click();
  await p.getByRole('switch', { name: 'Floating palette' }).click();
  await expect(p.getByTestId('palette')).toHaveCount(0);
  await p.getByRole('button', { name: 'Done' }).click();
  await A.ctx.close();
  expect(errors).toEqual([]);
});

/** Ticks every item that is not yet in "Tools in the palette" (More > Palette). */
async function tickAll(p: Page) {
  const off = p.locator('.spanel .paltools button[aria-pressed="false"]');
  while (await off.count()) await off.first().click();
}
const strokeColors = (p: Page) => jw(p, 'window.__jw.state.visible().map(e => e.stroke?.color)') as Promise<string[]>;

test('palette: more items (undo, redo, line, colour, follow), existing choices stay', async ({ browser }) => {
  const P = await device(browser, 'ipad');
  const p = P.page;
  // an existing user: a saved palette with only the old items keeps exactly those
  await p.evaluate(() => localStorage.setItem('jw-palette', JSON.stringify({ on: true, keep: true, tools: ['shape', 'lasso'] })));
  await newNote(p);
  await expect(p.getByTestId('palette')).toHaveCount(1);
  await p.getByTestId('palette-hub').click();
  await expect(p.locator('.palette .it')).toHaveCount(2);
  await p.getByRole('button', { name: 'More' }).click();
  await p.getByTestId('settings-menu').click();
  await p.getByTestId('palette-menu').click();
  // every choice has a visible name; the new ones are off
  await expect(p.getByRole('button', { name: 'In palette: Undo' })).toHaveText('Undo');
  await expect(p.getByRole('button', { name: 'In palette: Undo' })).toHaveAttribute('aria-pressed', 'false');
  for (const n of ['Undo', 'Redo', 'Line', 'Colour', 'Follow']) await p.getByRole('button', { name: 'In palette: ' + n }).click();
  await p.getByRole('button', { name: 'Done' }).click();
  expect(JSON.parse(await p.evaluate(() => localStorage.getItem('jw-palette')!)).tools).toEqual(['shape', 'lasso', 'line', 'undo', 'redo', 'follow', 'color']);
  await expect(p.locator('.palette .it')).toHaveCount(7);
  for (const it of await p.locator('.palette .it').all()) expect(await it.getAttribute('aria-label')).toMatch(/^Palette: \S/);

  // undo and redo from the palette; they do not change the tool (the hub keeps showing it)
  await draw(p, 300, 400);
  await expect.poll(() => visible(p)).toBe(1);
  await p.locator('.palette [data-pal="undo"]').click();
  await expect.poll(() => visible(p)).toBe(0);
  await p.locator('.palette [data-pal="redo"]').click();
  await expect.poll(() => visible(p)).toBe(1);
  await expect(p.locator('.palette [data-pal="undo"]')).not.toHaveClass(/on/);

  // the line item sets the line tool
  await p.locator('.palette [data-pal="line"]').click();
  await expect(p.locator('.palette [data-pal="line"]')).toHaveClass(/on/);
  await expect(p.locator('.toolbar [data-tool="shape"]')).toHaveClass(/on/);
  expect(await p.evaluate(() => localStorage.getItem('jw-shape'))).toBe('line');

  // Follow toggles, like the toolbar's button
  const fol = p.locator('.palette [data-pal="follow"]'), was = await p.getByTestId('follow').getAttribute('aria-pressed');
  await fol.click();
  await expect(p.getByTestId('follow')).toHaveAttribute('aria-pressed', was === 'true' ? 'false' : 'true');
  await expect(p.locator('.palette [data-pal="follow"]')).toHaveAttribute('aria-pressed', was === 'true' ? 'false' : 'true');
  await p.locator('.palette [data-pal="follow"]').click();
  await expect(p.getByTestId('follow')).toHaveAttribute('aria-pressed', was!);

  // Colour changes the current pen; the next stroke has it; taps on the chooser draw nothing
  await p.locator('.toolbar .pen').first().click();   // back to the first pen
  await p.locator('.palette [data-pal="color"]').click();
  await expect(p.locator('.palcolors')).toBeVisible();
  const box = (await p.locator('.palcolors').boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0); expect(box.x + box.width).toBeLessThanOrEqual(1366);
  await p.locator('.palcolors [data-color="#7c3aed"]').first().click();
  await expect(p.locator('.palcolors')).toHaveCount(0);
  expect(await visible(p)).toBe(1);
  await expect(p.locator('.palette [data-pal="color"] circle')).toHaveAttribute('fill', '#7c3aed');
  expect(JSON.parse(await p.evaluate(() => localStorage.getItem('jw-pens')!)).some((x: any) => x.color === '#7c3aed')).toBe(true);
  await draw(p, 300, 500);
  await expect.poll(() => strokeColors(p)).toEqual(['#111111', '#7c3aed']);

  // with a selection, Colour recolours the selection; the pen stays
  await p.locator('.palette [data-pal="lasso"]').click();
  await p.mouse.move(280, 440); await p.mouse.down();
  for (const [x, y] of [[280, 350], [420, 350], [420, 440], [280, 440]]) await p.mouse.move(x, y, { steps: 4 });
  await p.mouse.up();
  await expect.poll(() => jw(p, 'window.__jw.ink().selected')).toBe(1);
  await p.locator('.palette [data-pal="color"]').click();
  await p.locator('.palcolors [data-color="#d92d20"]').first().click();
  await expect.poll(() => strokeColors(p)).toEqual(['#d92d20', '#7c3aed']);
  await p.screenshot({ path: `${SHOTS}/palette-colour-1366x1024.png` });
  await P.ctx.close();
  expect(errors).toEqual([]);
});

for (const [w, hh] of [[820, 1180], [1366, 1024], [412, 915]]) {
  test(`palette with all items open at ${w}x${hh}: inside the screen, no overlaps`, async ({ browser }) => {
    const P = await device(browser, 'ipad', { width: w, height: hh });
    const p = P.page;
    await newNote(p);
    await p.getByRole('button', { name: 'More' }).click();
    await p.getByTestId('settings-menu').click();
    await p.getByTestId('palette-menu').click();
    await p.getByRole('switch', { name: 'Floating palette' }).click();
    await tickAll(p);
    await p.getByRole('button', { name: 'Done' }).click();
    await p.getByTestId('palette-hub').click();
    const items = p.locator('.palette .it');
    expect(await items.count()).toBeGreaterThanOrEqual(20);
    const boxes = await Promise.all((await items.all()).map(i => i.boundingBox()));
    const top = await p.evaluate(() => document.querySelector('.toolbar')!.getBoundingClientRect().bottom);
    for (const [i, b] of boxes.entries()) {
      expect(b!.x, 'item ' + i).toBeGreaterThanOrEqual(0); expect(b!.x + b!.width).toBeLessThanOrEqual(w);
      expect(b!.y).toBeGreaterThanOrEqual(top); expect(b!.y + b!.height).toBeLessThanOrEqual(hh);
      for (const c of boxes.slice(i + 1)) expect(b!.x + b!.width <= c!.x + 1 || c!.x + c!.width <= b!.x + 1 || b!.y + b!.height <= c!.y + 1 || c!.y + c!.height <= b!.y + 1
        || Math.hypot(b!.x - c!.x, b!.y - c!.y) >= 40).toBe(true);
    }
    await p.screenshot({ path: `${SHOTS}/palette-all-${w}x${hh}.png` });
    await P.ctx.close();
    expect(errors).toEqual([]);
  });
}

test('screens at 820x1180: pin, image selected, palette open, palette settings', async ({ browser }) => {
  const P = await device(browser, 'ipad', { width: 820, height: 1180 });
  const p = P.page;
  await newNote(p);
  for (let i = 0; i < 4; i++) await draw(p, 120, 300 + i * 30);
  await p.getByRole('button', { name: 'More' }).click();
  const chooser = p.waitForEvent('filechooser');
  await p.getByRole('button', { name: 'Insert image' }).click();
  await (await chooser).setFiles({ name: 'pic.png', mimeType: 'image/png', buffer: await png(800, 500, [40, 120, 200]) });
  await expect.poll(() => jw(p, 'window.__jw.ink().images')).toBe(1);
  await p.screenshot({ path: `${SHOTS}/image-selected-820x1180.png` });
  await p.getByRole('button', { name: 'Deselect' }).click();
  await p.getByRole('button', { name: 'More' }).click();
  await p.getByRole('button', { name: 'Pin area' }).click();
  await p.mouse.move(100, 280); await p.mouse.down(); await p.mouse.move(260, 410, { steps: 4 }); await p.mouse.up();
  await expect(p.getByTestId('pin')).toHaveCount(1);
  await p.screenshot({ path: `${SHOTS}/pin-820x1180.png` });
  await p.getByRole('button', { name: 'More' }).click();
  await p.getByTestId('settings-menu').click();
  await p.getByTestId('palette-menu').click();
  await p.getByRole('switch', { name: 'Floating palette' }).click();
  const menu = (await p.getByTestId('settings-panel').boundingBox())!;
  expect(menu.x + menu.width).toBeLessThanOrEqual(820);
  await p.screenshot({ path: `${SHOTS}/palette-settings-820x1180.png` });
  await p.getByRole('button', { name: 'Done' }).click();
  await p.getByTestId('palette-hub').click();
  await p.screenshot({ path: `${SHOTS}/palette-open-820x1180.png` });
  await P.ctx.close();
  expect(errors).toEqual([]);
});

// ---------- double tap places the palette ----------

async function dblSetup(browser: Browser, init: Record<string, string>, viewport = { width: 820, height: 1180 }) {
  const P = await device(browser, 'ipad', viewport, { touch: true, init: { 'jw-tip-seen': '1', 'jw-finger': 'off', ...init } });
  await newNote(P.page);
  const cdp = await P.ctx.newCDPSession(P.page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', pts: { x: number; y: number }[]) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts });
  const tap = async (x: number, y: number) => { await touch('touchStart', [{ x, y }]); await touch('touchEnd', []); };
  const dbl = async (x: number, y: number) => { await tap(x, y); await P.page.waitForTimeout(80); await tap(x, y); await P.page.waitForTimeout(100); };
  // the first touch in a page is slow in Chromium: a two-finger tap first
  await touch('touchStart', [{ x: 150, y: 600 }, { x: 220, y: 600 }]); await touch('touchEnd', []); await P.page.waitForTimeout(600);
  return { ...P, cdp, touch, tap, dbl };
}
const palOn = (keep = true, tools: string[] = ['lasso', 'eraser']) => ({ 'jw-palette': JSON.stringify({ on: true, keep, ...(tools.length && { tools }) }) });
const viewOf = (p: Page) => jw(p, 'JSON.stringify([window.__jw.ink().s, window.__jw.ink().ox, window.__jw.ink().oy])');

test('double tap with the palette on: it moves to the tap, opens, saves the place; no stroke, no scroll, no undo; a pick or a tap outside closes it', async ({ browser }) => {
  const { ctx, page: p, tap, dbl } = await dblSetup(browser, palOn(false));
  const n0 = await visible(p), v0 = await viewOf(p);
  await dbl(400, 600);
  await expect.poll(async () => (await pal(p))!.open).toBe(true);
  const at = (await pal(p))!;
  expect(Math.abs(at.x - 400)).toBeLessThan(2); expect(Math.abs(at.y - 600)).toBeLessThan(2);
  expect(JSON.parse(await p.evaluate(() => localStorage.getItem('jw-palette-pos')!)).portrait).toEqual({ x: Math.round(at.x), y: Math.round(at.y) });
  expect(await visible(p)).toBe(n0);
  expect(await viewOf(p)).toBe(v0);
  // a pick closes the ring (keep open is off)
  await p.locator('.palette [data-pal="lasso"]').click();
  await expect(p.getByRole('button', { name: 'Lasso', exact: true })).toHaveClass(/on/);
  expect((await pal(p))!.open).toBe(false);
  // a second double tap elsewhere moves it; a tap on the page outside closes it
  await dbl(300, 300);
  await expect.poll(async () => (await pal(p))!.open).toBe(true);
  expect(Math.abs((await pal(p))!.y - 300)).toBeLessThan(2);
  await tap(650, 900); await p.waitForTimeout(100);
  expect((await pal(p))!.open).toBe(false);
  expect(await visible(p)).toBe(n0);
  expect(await viewOf(p)).toBe(v0);
  // near the toolbar: clamped below it
  await dbl(100, 150);
  await expect.poll(async () => (await pal(p))!.open).toBe(true);
  expect((await pal(p))!.y).toBeGreaterThan(140);
  await ctx.close();
  expect(errors).toEqual([]);
});

test('double tap with the palette off does nothing: no fit, no change of view, no stroke', async ({ browser }) => {
  const { ctx, page: p, dbl } = await dblSetup(browser, { 'jw-palette': '{"on":false}' });
  await p.keyboard.down('Control'); await p.mouse.move(400, 600); await p.mouse.wheel(0, -60); await p.keyboard.up('Control');
  await p.waitForTimeout(300);
  const n0 = await visible(p), v0 = await viewOf(p);
  await dbl(400, 600);
  await expect(p.getByTestId('palette')).toHaveCount(0);
  expect(await viewOf(p)).toBe(v0);
  expect(await visible(p)).toBe(n0);
  await ctx.close();
  expect(errors).toEqual([]);
});

test('a double click with the mouse moves the palette; a pen double tap does not (two dots)', async ({ browser }) => {
  const P = await device(browser, 'laptop', { width: 1366, height: 1024 }, { init: { 'jw-palette': JSON.stringify({ on: true, tools: ['lasso', 'eraser'] }) } });
  const p = P.page;
  await newNote(p);
  await p.mouse.dblclick(600, 500);
  await expect.poll(async () => (await pal(p))!.open).toBe(true);
  const at = (await pal(p))!;
  expect(Math.abs(at.x - 600)).toBeLessThan(2); expect(Math.abs(at.y - 500)).toBeLessThan(2);
  expect(JSON.parse(await p.evaluate(() => localStorage.getItem('jw-palette-pos')!)).landscape).toEqual({ x: Math.round(at.x), y: Math.round(at.y) });
  await p.getByTestId('palette-hub').click();
  expect((await pal(p))!.open).toBe(false);
  // a pen: two quick taps are two dots, the palette stays where it is
  const n0 = await visible(p), cdp = await P.ctx.newCDPSession(p);
  const pen = async (type: 'mousePressed' | 'mouseReleased', x: number, y: number) =>
    cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1, pointerType: 'pen' });
  await p.locator('.toolbar .pen').first().click();
  for (let i = 0; i < 2; i++) { await pen('mousePressed', 900, 700); await pen('mouseReleased', 900, 700); await p.waitForTimeout(60); }
  await expect.poll(() => visible(p)).toBe(n0 + 2);
  expect((await pal(p))!.open).toBe(false);
  expect(Math.abs((await pal(p))!.x - at.x)).toBeLessThan(2);
  await P.ctx.close();
  expect(errors).toEqual([]);
});

test('screen at 820x1180: the palette opened by a double tap', async ({ browser }) => {
  const { ctx, page: p, dbl } = await dblSetup(browser, palOn(true, []));
  await dbl(410, 700);
  await expect.poll(async () => (await pal(p))!.open).toBe(true);
  await p.screenshot({ path: `${SHOTS}/palette-dbltap-820x1180.png` });
  await ctx.close();
  expect(errors).toEqual([]);
});

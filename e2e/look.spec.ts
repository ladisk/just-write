// Settings > Look: colours (Warm paper / Calm / Dark / Auto) and bar shape (Full width / Floating)
// of this device. The body class changes at once, survives a reload, and the note's page shows in
// the new colours; in Dark, ink shows light but keeps its stored colour.
// With SHOTS=1 it also saves screenshots to test-results/look/ and test-results/dark/.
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
/** Opens Settings > Look (the panel stays open) and picks one choice of a row of choices. */
const pick = async (p: Page, row: string, label: string) => {
  const panel = p.getByTestId('settings-panel');
  if (!await panel.count()) await p.getByRole('button', { name: 'Settings' }).click();
  if (!await panel.getByTestId(row).count()) { await panel.getByTestId('look-menu').click(); }
  await panel.getByTestId(row).getByRole('button', { name: label }).click();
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
  await p.getByTestId('settings-panel').getByTestId('look-bar').getByRole('button', { name: 'Floating' }).click();
  expect(await cls(p)).toContain('bar-float');
  await p.reload();
  await expect(p.getByTestId('status')).toHaveClass(/synced/);
  expect(await cls(p)).toContain('look-calm');
  expect(await cls(p)).toContain('bar-float');
  // back to the defaults
  await pick(p, 'look-colours', 'Warm paper');
  await p.getByTestId('settings-panel').getByTestId('look-bar').getByRole('button', { name: 'Full width' }).click();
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

test('Dark is kept after a reload, and Auto follows the device as it switches', async ({ browser }) => {
  const { ctx, page: p } = await open(browser, 1180, 820);
  await pick(p, 'look-colours', 'Dark');
  expect(await cls(p)).toContain('look-dark');
  expect(await cls(p)).not.toContain('look-warm');
  expect(await p.evaluate(() => document.querySelector('meta[name=theme-color]')!.getAttribute('content'))).toBe('#141518');
  expect(await p.evaluate(() => getComputedStyle(document.body).colorScheme)).toBe('dark');
  await p.reload();
  await expect(p.getByTestId('status')).toHaveClass(/synced/);
  expect(await cls(p)).toContain('look-dark');
  await p.emulateMedia({ colorScheme: 'light' });
  await pick(p, 'look-colours', 'Auto');
  expect(await cls(p)).toContain('look-warm');
  await p.emulateMedia({ colorScheme: 'dark' });          // the device switches: live, no reload
  await expect.poll(() => cls(p)).toContain('look-dark');
  await p.emulateMedia({ colorScheme: 'light' });
  await expect.poll(() => cls(p)).toContain('look-warm');
  await p.getByTestId('settings-panel').getByTestId('look-colours').getByRole('button', { name: 'Warm paper' }).click();
  await ctx.close();
});

test('in Dark the page is dark and black ink shows light, but the op keeps its colour', async ({ browser }) => {
  const { ctx, page: p } = await open(browser, 1180, 820);
  await p.evaluate(() => localStorage.setItem('jw-colours', 'dark'));
  await p.goto(BASE + '#n=n2');
  await p.reload();
  await expect(p.locator('canvas.ink').first()).toBeVisible();
  expect(await cls(p)).toContain('look-dark');
  // the brightest pixel of a 7 x 7 px square around (x, y), CSS px
  const px = (x: number, y: number) => p.evaluate(([x, y]) => {
    const c = document.querySelector<HTMLCanvasElement>('canvas.ink')!, g = c.getContext('2d')!, r = devicePixelRatio;
    const d = g.getImageData(Math.round(x * r) - 3, Math.round(y * r) - 3, 7, 7).data;
    let best = [0, 0, 0];
    for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > best[0] + best[1] + best[2]) best = [d[i], d[i + 1], d[i + 2]];
    return best;
  }, [x, y]);
  const paper = await px(590, 520);
  expect(Math.max(...paper)).toBeLessThan(60);               // a dark page (#1f2124, rules a little lighter)
  await p.keyboard.press('1');                                 // the black pen
  await p.mouse.move(400, 500); await p.mouse.down();
  for (let k = 1; k <= 20; k++) await p.mouse.move(400 + k * 15, 500);
  await p.mouse.up();
  await expect.poll(() => p.evaluate('window.__jw.visibleIds().length')).toBe(1);
  await expect.poll(async () => Math.min(...await px(550, 500))).toBeGreaterThan(200);   // shown near-white
  expect(await p.evaluate('window.__jw.state.visible()[0].stroke.color')).toBe('#111111');
  await ctx.close();
});

test('both bars have a full screen switch next to Back', async ({ browser }) => {
  const { ctx, page: p } = await open(browser, 1180, 820);
  await p.goto(BASE + '#n=n1');
  await expect(p.locator('canvas.ink').first()).toBeVisible();
  const fs = p.getByTestId('fullscreen');
  for (const shape of ['full', 'float']) {
    if (shape === 'float') await p.evaluate(() => { localStorage.setItem('jw-bar', 'float'); document.body.classList.add('bar-float'); });
    await expect(fs).toBeVisible();
    await expect(fs).toHaveAttribute('aria-label', 'Full screen');
    // in the left group, after Back
    expect(await p.evaluate(() => document.querySelector('.toolbar .bgrp')!.contains(document.querySelector('[data-testid="fullscreen"]')))).toBe(true);
    await fs.click();
    await expect.poll(() => p.evaluate(() => !!document.fullscreenElement)).toBe(true);
    await expect(fs).toHaveAttribute('aria-label', 'Exit full screen');
    await fs.click();
    await expect.poll(() => p.evaluate(() => !!document.fullscreenElement)).toBe(false);
    await expect(fs).toHaveAttribute('aria-label', 'Full screen');
  }
  // no full screen API (an iPhone): no button
  await p.addInitScript(() => { for (const k of ['fullscreenEnabled', 'webkitFullscreenEnabled']) Object.defineProperty(Document.prototype, k, { get: () => false, configurable: true }); });
  await p.reload();
  await expect(p.locator('canvas.ink').first()).toBeVisible();
  await expect(p.getByTestId('fullscreen')).toBeHidden();
  await expect(p.getByTestId('tools-toggle')).toBeVisible();
  await ctx.close();
});

test('both bars can hide the tools: Back stays, the page goes up to the top, the choice is kept', async ({ browser }) => {
  const { ctx, page: p } = await open(browser, 1180, 820);
  await p.goto(BASE + '#n=n1');
  await expect(p.locator('canvas.ink').first()).toBeVisible();
  const toggle = p.getByTestId('tools-toggle'), tools = p.locator('.toolbar .bgrp.tools');
  const top = () => p.evaluate(() => (window as any).__jw.topInset() as number);
  for (const shape of ['full', 'float']) {
    if (shape === 'float') await p.evaluate(() => { localStorage.setItem('jw-bar', 'float'); localStorage.removeItem('jw-bar-tools'); });
    await p.reload();
    await expect(p.locator('canvas.ink').first()).toBeVisible();
    await expect(tools).toBeVisible();
    const below = await top();
    expect(below, shape).toBeGreaterThanOrEqual(56);
    await toggle.click();
    await expect(tools).toBeHidden();
    for (const name of ['Back to notes', 'Full screen', 'Show the tools']) await expect(p.getByRole('button', { name, exact: true })).toBeVisible();
    expect(await top(), shape).toBe(0);
    // the small panel takes the clicks, the rest of the strip lets them through to the page
    expect(await p.evaluate(() => getComputedStyle(document.querySelector('.bar.toolbar')!).pointerEvents)).toBe('none');
    await p.reload();
    await expect(p.locator('canvas.ink').first()).toBeVisible();
    await expect(tools).toBeHidden();
    expect(await top()).toBe(0);
    await p.getByTestId('tools-toggle').click();
    await expect(tools).toBeVisible();
    await expect(p.getByRole('button', { name: 'More', exact: true })).toBeVisible();
    expect(await top()).toBe(below);
  }
  // a change of bar style measures the page top again
  await p.evaluate(() => document.body.classList.remove('bar-float'));
  await p.evaluate(() => dispatchEvent(new Event('jw-look')));
  expect(await top()).toBe(await p.evaluate(() => document.querySelector('.bar.toolbar')!.getBoundingClientRect().bottom));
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

// Dark next to Warm: a note with black, blue, red, green and highlighter ink, a shape, an image,
// the selection bar and the More menu; the notes list and the Settings menu. iPad and phone.
test('screenshots of Dark', async ({ browser }) => {
  test.skip(!process.env.SHOTS, 'set SHOTS=1');
  test.setTimeout(240_000);
  const OUTD = 'test-results/dark';
  mkdirSync(OUTD, { recursive: true });
  let first = true;
  for (const [sz, w, h, touch] of SIZES) for (const col of ['dark', 'warm']) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: touch, isMobile: touch, deviceScaleFactor: 1 });
    await ctx.addInitScript(c => {
      localStorage.setItem('jw-tip-seen', '1'); localStorage.setItem('jw-follow', 'off'); localStorage.setItem('jw-finger', 'off');
      localStorage.setItem('jw-colours', c); localStorage.setItem('jw-bar', 'full');
    }, col);
    const p = await ctx.newPage();
    await p.goto(link);
    await expect(p.getByTestId('status')).toHaveClass(/synced/);
    await p.screenshot({ path: `${OUTD}/list-${sz}-${col}.png` });
    await p.getByRole('button', { name: 'Settings' }).click();
    await p.waitForTimeout(200);
    await p.screenshot({ path: `${OUTD}/settings-${sz}-${col}.png` });
    await p.getByTestId('look-menu').click();
    await p.screenshot({ path: `${OUTD}/settings-look-${sz}-${col}.png` });
    await p.getByRole('button', { name: /^Back to/ }).click();
    if (sz === 'ipad') {
      await p.getByTestId('help-menu').click();
      await p.waitForTimeout(200);
      await p.screenshot({ path: `${OUTD}/help-${sz}-${col}.png` });
      await p.keyboard.press('Escape');
      const pairP = await ctx.newPage();   // no key in the URL and a fresh page: still paired, so open the pair screen by its URL
      await pairP.goto(BASE + '#pair=ABCD-EFGH');
      await pairP.waitForTimeout(400);
      await pairP.screenshot({ path: `${OUTD}/pair-${sz}-${col}.png` });
      await pairP.close();
    }
    await p.keyboard.press('Escape');
    await p.goto(BASE + '#n=n3');
    await expect(p.locator('canvas.ink').first()).toBeVisible();
    await p.waitForTimeout(600);
    if (first) {   // the ink, once: the note keeps it for the other shots
      first = false;
      const line = async (key: string, y: number, wave = 9) => {
        await p.keyboard.press(key);
        const x0 = w * 0.3;
        await p.mouse.move(x0, y); await p.mouse.down();
        for (let k = 1; k <= 24; k++) await p.mouse.move(x0 + k * (w * 0.016), y + Math.sin(k) * wave);
        await p.mouse.up();
      };
      await line('5', 214, 0);                                  // the highlighter under the black line
      for (const [i, key] of ['1', '2', '3', '4'].entries()) await line(key, 210 + i * 45);
      await line('5', 345, 0);                                  // and over the green one
      await p.keyboard.press('2'); await p.keyboard.press('s');  // a shape in blue
      await p.mouse.move(w * 0.32, 420); await p.mouse.down(); await p.mouse.move(w * 0.5, 500, { steps: 6 }); await p.mouse.up();
      await p.getByRole('button', { name: 'More', exact: true }).click();
      const chooser = p.waitForEvent('filechooser');
      await p.getByRole('button', { name: 'Insert image' }).click();
      await (await chooser).setFiles({ name: 'pic.png', mimeType: 'image/png', buffer: await png(400, 240) });
      await expect.poll(() => p.evaluate('window.__jw.state.visible().filter(e => e.img).length')).toBe(1);
      await p.keyboard.press('Escape');
      await p.keyboard.press('1');
    }
    await p.waitForTimeout(400);
    await p.screenshot({ path: `${OUTD}/note-${sz}-${col}.png` });
    await p.keyboard.press('Control+a');                        // the selection bar
    await p.waitForTimeout(300);
    await p.screenshot({ path: `${OUTD}/select-${sz}-${col}.png` });
    await p.keyboard.press('Escape');
    await p.getByRole('button', { name: 'More', exact: true }).click();
    await p.waitForTimeout(200);
    await p.screenshot({ path: `${OUTD}/menu-${sz}-${col}.png` });
    await ctx.close();
  }
});

/** A w x h PNG with a colour gradient (opaque). */
async function png(w: number, h: number) {
  const { deflateSync, crc32 } = await import('node:zlib');
  const raw = Buffer.concat(Array.from({ length: h }, (_, y) => {
    const row = Buffer.alloc(1 + w * 3);
    for (let x = 0; x < w; x++) row.set([Math.round(255 * x / w), Math.round(255 * y / h), 160], 1 + x * 3);
    return row;
  }));
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]), crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

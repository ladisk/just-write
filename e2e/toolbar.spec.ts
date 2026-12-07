// End-to-end for the toolbar round: pen icons per line type, room for 8 pens, the shape button,
// the follower's dim toggle, reset view, and the app version and update button.
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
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
  dir = mkdtempSync(join(tmpdir(), 'jw-e2e-toolbar-'));
  mkdirSync(SHOTS, { recursive: true });
  for (const n of ['ipad', 'laptop'])
    links[n] = execFileSync(process.execPath, ['scripts/key.ts', n], { env: { ...process.env, DATA_DIR: dir, PUBLIC_URL: BASE } }).toString().trim();
  // the app files are a copy, so the update test can change sw.js
  cpSync('dist', join(dir, 'dist'), { recursive: true });
  server = spawn(process.execPath, ['server/main.ts'], { env: { ...process.env, PORT: String(PORT), DATA_DIR: dir, BASE_PATH: '/write', DIST_DIR: join(dir, 'dist') } });
  await new Promise<void>(res => server.stdout!.on('data', d => { if (String(d).includes('just-write on')) res(); }));
});
test.afterAll(() => { server?.kill(); rmSync(dir, { recursive: true, force: true }); });

async function device(browser: Browser, name: string, viewport = { width: 1366, height: 1024 }, hasTouch = false) {
  const ctx = await browser.newContext({ viewport, hasTouch });
  await ctx.addInitScript(() => { if (!localStorage.getItem('jw-finger')) localStorage.setItem('jw-finger', 'off'); });   // fingers scroll here
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push(`${name}: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error') errors.push(`${name}: ${m.text()}`); });
  await page.goto(links[name]);
  await expect(page.getByTestId('status')).toHaveClass(/synced/);
  return { ctx, page };
}
const jw = (p: Page, expr: string) => p.evaluate(`window.__jw ? (${expr}) : null`) as Promise<any>;
const closeMenu = (p: Page) => p.locator('body').dispatchEvent('pointerdown');

let A: { ctx: BrowserContext; page: Page }, noteHash = '';

const PENS = [
  { id: 'a', tool: 'pen', color: '#111111', w: 1.6 },
  { id: 'b', tool: 'pen', color: '#1a56db', w: 1.6, dash: 'dash' },
  { id: 'c', tool: 'pen', color: '#1a56db', w: 1.6, dash: 'dot' },
  { id: 'd', tool: 'pen', color: '#1a56db', w: 1.6, dash: 'dashdot' },
  { id: 'e', tool: 'pen', color: '#d92d20', w: 12 },
  { id: 'f', tool: 'pen', color: '#16a34a', w: 3, dash: 'dot' },
  { id: 'g', tool: 'hl', color: '#facc15', w: 12 },
  { id: 'h', tool: 'pen', color: '#1a56db', w: 1.6 },
];

test('pen buttons show the line type, in the pen colour, thick pens capped', async ({ browser }) => {
  A = await device(browser, 'ipad');
  await A.page.evaluate(p => localStorage.setItem('jw-pens', JSON.stringify(p)), PENS);
  await A.page.getByRole('button', { name: '+ New note' }).click();
  await expect(A.page).toHaveURL(/#n=/);
  noteHash = new URL(A.page.url()).hash;
  const pens = A.page.locator('[data-testid=pens] .pen');
  await expect(pens).toHaveCount(8);
  const info = await pens.evaluateAll(bs => bs.map(b => {
    const path = b.querySelector('path')!;
    return { dash: path.dataset.dash, da: path.getAttribute('stroke-dasharray'), color: path.getAttribute('stroke'), w: Number(path.getAttribute('stroke-width')) };
  }));
  expect(info.slice(0, 4).map(i => i.dash)).toEqual(['solid', 'dash', 'dot', 'dashdot']);
  expect(info[0].da).toBeNull();
  // the four line types give four different patterns, all large enough to see
  const das = info.slice(1, 4).map(i => i.da);
  expect(new Set(das).size).toBe(3);
  for (const d of das) expect(Math.max(...d!.split(' ').map(Number))).toBeGreaterThanOrEqual(4);
  expect(info[1].color).toBe('#1a56db');
  expect(info[4].w).toBeLessThanOrEqual(5);           // a 12 pt pen still fits
  expect(info[4].w).toBeGreaterThan(info[0].w);       // and looks thicker
  // the pixels differ too: solid, dashed, dotted and centerline in the same colour
  const shots = await Promise.all([7, 1, 2, 3].map(i => pens.nth(i).locator('svg').screenshot()));
  for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) expect(shots[i].equals(shots[j])).toBe(false);
  await A.page.locator('.toolbar').screenshot({ path: `${SHOTS}/toolbar-pens-1366.png` });
  expect(errors).toEqual([]);
});

test('toolbar fits 8 pens at iPad portrait; title, paste and Follow in the More menu', async ({ browser }) => {
  const P = await device(browser, 'ipad', { width: 820, height: 1180 });
  await P.page.evaluate(p => localStorage.setItem('jw-pens', JSON.stringify(p)), PENS);
  await P.page.goto(BASE + noteHash);
  const strip = P.page.getByTestId('pens');
  await expect(strip.locator('.pen')).toHaveCount(8);
  const fit = await strip.evaluate(s => ({ sw: s.scrollWidth, cw: s.clientWidth, bar: document.querySelector('.toolbar')!.scrollWidth, vw: innerWidth }));
  expect(fit.sw).toBeLessThanOrEqual(fit.cw);     // all 8 pens visible, no scrolling
  expect(fit.bar).toBeLessThanOrEqual(fit.vw);
  for (const b of await strip.locator('.pen').all()) {
    const r = (await b.boundingBox())!;
    expect(r.width).toBeLessThanOrEqual(32);
    expect(r.x + r.width).toBeLessThanOrEqual(820);
  }
  await expect(P.page.locator('.pens-wrap')).not.toHaveClass(/fade-r/);
  await expect(P.page.getByTestId('follow')).toBeVisible();
  await expect(P.page.locator('.toolbar').getByRole('button', { name: 'Paste' })).toHaveCount(0);
  await P.page.locator('.toolbar').screenshot({ path: `${SHOTS}/toolbar-820.png` });

  // with more pens the row scrolls, and its clipped edge fades
  await P.page.evaluate(p => localStorage.setItem('jw-pens', JSON.stringify([...p, ...p.map(x => ({ ...x, id: x.id + '2' }))])), PENS);
  await P.page.reload();
  await expect(strip.locator('.pen')).toHaveCount(16);
  await expect(P.page.locator('.pens-wrap')).toHaveClass(/fade-r/);
  await strip.evaluate(s => { s.scrollLeft = s.scrollWidth; });
  await expect(P.page.locator('.pens-wrap')).toHaveClass(/fade-l/);
  await expect(P.page.locator('.pens-wrap')).not.toHaveClass(/fade-r/);
  await P.page.locator('.toolbar').screenshot({ path: `${SHOTS}/toolbar-820-scroll.png` });

  // the More menu: title (tap to rename), paste, follow
  await P.page.getByRole('button', { name: 'More' }).click();
  await expect(P.page.locator('.menu').getByRole('button', { name: 'Paste' })).toBeDisabled();
  await expect(P.page.locator('.menu').getByRole('switch', { name: 'Follow (others see my view)' })).toHaveAttribute('aria-checked', 'true');
  await P.page.screenshot({ path: `${SHOTS}/more-menu-820.png` });
  await P.page.getByTestId('title').click();
  await P.page.getByRole('textbox').fill('Toolbar test');
  await P.page.getByRole('button', { name: 'OK', exact: true }).click();
  await P.page.getByRole('button', { name: 'More' }).click();
  await expect(P.page.getByTestId('title')).toHaveText('Toolbar test');
  await P.page.locator('.menu').getByRole('switch', { name: 'Follow (others see my view)' }).click();
  await expect(P.page.getByTestId('follow')).toHaveAttribute('aria-pressed', 'false');
  await P.page.getByTestId('follow').click();
  await expect(P.page.getByTestId('follow')).toHaveAttribute('aria-pressed', 'true');
  await P.ctx.close();
  // the list shows the new title
  await A.page.goto(BASE);
  await expect(A.page.getByText('Toolbar test')).toBeVisible();
  await A.page.goto(BASE + noteHash);
  await A.page.locator('.toolbar').screenshot({ path: `${SHOTS}/toolbar-1366.png` });
  expect(errors).toEqual([]);
});

test('shape button: a tap picks the last shape, a long press or a second tap opens the menu', async () => {
  const p = A.page, btn = p.getByRole('button', { name: 'Shapes' });
  const tool = () => p.evaluate(() => document.querySelector('.toolbar .tool.on')?.getAttribute('data-tool'));
  const shapeIcon = () => btn.locator('svg').innerHTML();
  await p.getByRole('button', { name: 'Lasso' }).click();
  await btn.click();                                    // one tap: the shape tool, no menu
  await expect(p.locator('.menu')).toHaveCount(0);
  expect(await tool()).toBe('shape');
  await btn.click();                                    // tap on the active button: the menu
  await expect(p.locator('.menu').getByRole('button', { name: 'Rectangle' })).toBeVisible();
  await p.locator('.menu').getByRole('button', { name: 'Rectangle' }).click();
  const rectIcon = await shapeIcon();
  expect(rectIcon).toContain('<rect');
  // another tool, then one tap: the rectangle again
  await p.getByRole('button', { name: 'Lasso' }).click();
  await btn.click();
  await expect(p.locator('.menu')).toHaveCount(0);
  await p.mouse.move(500, 400); await p.mouse.down(); await p.mouse.move(650, 500, { steps: 4 }); await p.mouse.up();
  await expect.poll(() => jw(p, 'window.__jw.state.visible().length')).toBe(1);
  expect((await jw(p, 'window.__jw.state.visible()[0].stroke.p')).length).toBe(10);   // a rectangle
  // long press with a finger (touch) while another tool is on: the menu, and the release is no tap
  await p.getByRole('button', { name: 'Lasso' }).click();
  const r = (await btn.boundingBox())!;
  const cdp = await p.context().newCDPSession(p);
  const pt = [{ x: r.x + r.width / 2, y: r.y + r.height / 2 }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt });
  await p.waitForTimeout(550);
  await expect(p.locator('.menu').getByRole('button', { name: 'Arrow' })).toBeVisible();
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await p.waitForTimeout(100);
  await expect(p.locator('.menu')).toBeVisible();       // still open: the release did not tap
  expect(await tool()).toBe('lasso');
  await p.locator('.menu').getByRole('button', { name: 'Arrow' }).click();
  expect(await tool()).toBe('shape');
  expect(await shapeIcon()).not.toBe(rectIcon);
  // remembered per device, after a reload
  await p.reload();
  expect(await p.evaluate(() => localStorage.getItem('jw-shape'))).toBe('arrow');
  await btn.click();
  expect(await tool()).toBe('shape');
  await p.mouse.move(500, 600); await p.mouse.down(); await p.mouse.move(650, 650, { steps: 4 }); await p.mouse.up();
  await expect.poll(() => jw(p, 'window.__jw.state.visible().length')).toBe(2);
  expect(errors).toEqual([]);
});

test('follower: the dimmed area outside the followed view can be switched off', async ({ browser }) => {
  const B = await device(browser, 'laptop', { width: 1600, height: 800 });
  await B.page.goto(BASE + noteHash);
  await expect(B.page.getByTestId('status')).toHaveClass(/synced/);
  const px = () => B.page.evaluate(() => {
    const c = document.querySelector('canvas.ink') as HTMLCanvasElement;
    const d = c.getContext('2d')!.getImageData(Math.round(c.width * 0.05), Math.round(c.height * 0.6), 1, 1).data;
    return d[0] + d[1] + d[2];
  });
  // A scrolls: B follows, its view is wider, so the area beside A's view is dimmed
  const oy0 = await jw(B.page, 'window.__jw.ink().oy');
  await A.page.mouse.move(600, 600);
  await A.page.mouse.wheel(0, 120);
  await expect.poll(() => jw(B.page, 'window.__jw.ink().oy')).not.toBe(oy0);
  await B.page.waitForTimeout(300);
  const dimmed = await px();
  await B.page.getByRole('button', { name: 'More' }).click();
  await B.page.getByTestId('settings-menu').click();
  await B.page.getByTestId('follow-menu').click();
  const sw = B.page.getByRole('switch', { name: 'Dim outside the followed view' });
  await expect(sw).toHaveAttribute('aria-checked', 'true');   // on by default
  await B.page.screenshot({ path: `${SHOTS}/follower-dim-on.png` });
  await sw.click();
  expect(await B.page.evaluate(() => localStorage.getItem('jw-dim'))).toBe('off');
  await expect.poll(px).toBeGreaterThan(dimmed + 30);
  await B.page.screenshot({ path: `${SHOTS}/follower-dim-off.png` });
  // still following: A scrolls again, B moves with it
  const oy = await jw(B.page, 'window.__jw.ink().oy');
  await A.page.mouse.wheel(0, 200);
  await expect.poll(() => jw(B.page, 'window.__jw.ink().oy')).not.toBe(oy);
  await B.page.getByRole('switch', { name: 'Dim outside the followed view' }).click();   // the panel is still open
  await expect.poll(px).toBeLessThan(dimmed + 10);
  await B.ctx.close();
  expect(errors).toEqual([]);
});

test('reset view: fit width with the page top in view, also with zoom locked; infinite canvas', async () => {
  const p = A.page;
  const view = () => jw(p, '(() => { const d = window.__jw.ink(); return { s: d.s, ox: d.ox, oy: d.oy, W: d.W }; })()');
  // zoom in, pan sideways and down, then lock zoom
  await p.mouse.move(700, 600);
  await p.keyboard.down('Control'); await p.mouse.wheel(0, -40); await p.keyboard.up('Control');
  await p.waitForTimeout(250);
  await p.mouse.wheel(200, 300);
  await p.getByRole('button', { name: 'More' }).click();
  await p.getByRole('switch', { name: 'Lock zoom' }).click();
  const before = await view();
  expect(before.s).not.toBeCloseTo(before.W / 595, 2);
  await expect(p.getByRole('button', { name: 'Reset view' })).toBeVisible();
  await p.waitForTimeout(900);   // the zoom label is gone
  await p.screenshot({ path: `${SHOTS}/more-menu-1366.png` });
  await p.getByRole('button', { name: 'Reset view' }).click();
  const v = await view();
  expect(v.s).toBeCloseTo(v.W / 595, 3);
  expect(v.ox).toBeCloseTo(0, 0);
  expect(v.oy).toBeCloseTo(57 + 8 - 24 * v.s, 0);    // the top of page 1, just under the toolbar
  // the zoom lock stays on
  expect(await jw(p, 'window.__jw.locks().zoom')).toBe(true);
  await p.getByRole('button', { name: 'More' }).click();
  await p.getByRole('switch', { name: 'Lock zoom' }).click();

  // infinite canvas: back to the opening zoom, centred, at the same height (the menu is still open)
  await p.getByRole('button', { name: 'Page style…' }).click();
  await p.getByRole('button', { name: 'Infinite canvas' }).click();
  await p.getByTestId('status').click();   // closes the menu
  await p.keyboard.down('Control'); await p.mouse.wheel(0, -150); await p.keyboard.up('Control');
  await p.waitForTimeout(250);
  await p.mouse.wheel(150, 0);
  const b2 = await view();
  const yTop = (57 - b2.oy) / b2.s;
  await p.getByRole('button', { name: 'More' }).click();
  await p.getByRole('button', { name: 'Reset view' }).click();
  const v2 = await view();
  const s0 = Math.min((v2.W - 32) / 595, 3);
  expect(v2.s).toBeCloseTo(s0, 3);
  expect(v2.ox).toBeCloseTo((v2.W - 595 * s0) / 2, 0);
  expect((57 - v2.oy) / v2.s).toBeCloseTo(yTop, 0);
  await p.getByRole('button', { name: 'More' }).click();
  await p.getByRole('button', { name: 'Page style…' }).click();
  await p.getByRole('button', { name: 'A4 pages' }).click();
  await p.getByTestId('status').click();   // closes the menu
  expect(errors).toEqual([]);
});

test('Fit width fits unless the view is fit already; only then back', async ({ browser }) => {
  const T = await device(browser, 'ipad', { width: 1366, height: 1024 }, true), p = T.page;
  await p.goto(BASE + noteHash);
  await expect(p.getByTestId('status')).toHaveClass(/synced/);
  const view = () => jw(p, '(() => { const d = window.__jw.ink(); return { s: d.s, ox: d.ox, oy: d.oy, W: d.W }; })()');
  const dbl = async () => { await p.getByRole('button', { name: 'More' }).click(); await p.getByRole('button', { name: 'Fit width' }).click(); await p.waitForTimeout(100); };
  await p.touchscreen.tap(900, 900); await p.waitForTimeout(600);   // the first touch in a page is slow in Chromium
  const start = await view();
  await p.getByRole('button', { name: 'More' }).click();
  await p.getByRole('button', { name: 'Fit width' }).click();
  const fit = start.W / 595;
  expect((await view()).s).toBeCloseTo(fit, 3);
  // pan sideways and down: no longer fit, so Fit width fits again (does not go back)
  await p.mouse.move(600, 600); await p.mouse.wheel(80, 200); await p.waitForTimeout(100);
  const panned = await view();
  expect(panned.ox).not.toBeCloseTo(0, 0);
  await dbl();
  let v = await view();
  expect(v.s).toBeCloseTo(fit, 3);
  expect(v.ox).toBeCloseTo(0, 0);
  // zoom a little: not fit either, so it fits again
  await p.keyboard.down('Control'); await p.mouse.wheel(0, -20); await p.keyboard.up('Control');
  await p.waitForTimeout(250);
  expect((await view()).s).not.toBeCloseTo(fit, 2);
  await dbl();
  expect((await view()).s).toBeCloseTo(fit, 3);
  // the view is fit now: a double tap goes back to the view saved at that last fit
  const savedAtFit = v;   // fit, then zoomed: the zoomed view was saved at the last fit
  await dbl();
  v = await view();
  expect(v.s).not.toBeCloseTo(fit, 2);
  expect(v.s).toBeGreaterThan(savedAtFit.s);
  // and again to fit width
  await dbl();
  expect((await view()).s).toBeCloseTo(fit, 3);
  await T.ctx.close();
  expect(errors).toEqual([]);
});

for (const [w, h] of [[412, 915], [820, 1180], [1366, 1024], [360, 740]])
  test(`More has four groups; Settings opens the device settings; row buttons fit at ${w}x${h}`, async ({ browser }) => {
  {
    const P = await device(browser, 'ipad', { width: w, height: h });
    const p = P.page;
    await p.goto(BASE + noteHash);
    await p.getByRole('button', { name: 'More' }).click();
    const menu = p.locator('.menu');
    await expect(menu.getByTestId('group-add')).toHaveText('Add');
    await expect(menu.getByTestId('group-view')).toHaveText('View');
    for (const n of ['Paste', 'Insert image', 'Pin area', 'Fit width', 'Reset view']) await expect(menu.getByRole('button', { name: n })).toBeVisible();
    for (const n of ['Lock zoom', 'Scroll up and down only']) await expect(menu.getByRole('switch', { name: n })).toBeVisible();
    for (const n of ['Page…', 'Page style…', 'Export PDF', 'Settings…']) await expect(menu.getByRole('button', { name: n })).toBeVisible();
    for (const n of ['Draw with finger', 'Dim outside the followed view', 'Palette…', 'Help']) await expect(menu.getByRole('button', { name: n })).toHaveCount(0);
    // every row button fits inside the menu
    const box = await menu.boundingBox();
    for (const b of await menu.locator('.row.grid .rb').all()) {
      const r = (await b.boundingBox())!;
      expect(r.x).toBeGreaterThanOrEqual(box!.x); expect(r.x + r.width).toBeLessThanOrEqual(box!.x + box!.width + 1);
    }
    expect(box!.x + box!.width).toBeLessThanOrEqual(w);
    if (w !== 360) await p.screenshot({ path: `${SHOTS}/more-${w}x${h}.png` });
    if (w === 820) {
      // a long press on a row button shows its name and does not press it
      const rb = (await menu.getByRole('switch', { name: 'Lock zoom' }).boundingBox())!;
      await p.mouse.move(rb.x + rb.width / 2, rb.y + rb.height / 2); await p.mouse.down(); await p.waitForTimeout(700);
      await expect(p.getByTestId('press-name')).toHaveText('Lock zoom');
      await p.mouse.up();
      await expect(menu.getByRole('switch', { name: 'Lock zoom' })).toHaveAttribute('aria-checked', 'false');
      await menu.getByTestId('pagestyle-menu').click();
      await expect(p.getByRole('button', { name: 'A4 pages' })).toBeVisible();
      await expect(p.getByRole('button', { name: 'Lined' })).toBeVisible();
      await p.screenshot({ path: `${SHOTS}/more-pagestyle-820x1180.png` });
      await p.getByTestId('status').click();
      await p.getByRole('button', { name: 'More' }).click();
      await p.getByTestId('settings-menu').click();
      await expect(p.getByTestId('settings-panel').getByRole('switch', { name: 'Draw with finger' })).toBeVisible();
      await p.screenshot({ path: `${SHOTS}/more-settings-820x1180.png` });
      // pens edited here show in the toolbar at once
      const n0 = await p.getByTestId('pens').locator('.pen').count();
      await p.getByTestId('pens-menu').click();
      await p.getByRole('button', { name: 'Add pen' }).first().click();
      await expect(p.getByTestId('pens').locator('.pen')).toHaveCount(n0 + 1);
    }
    await P.ctx.close();
  }
});

test('app version, check for update, reload; the new version chip waits for the pen', async ({ browser }) => {
  const U = await device(browser, 'ipad'), p = U.page;
  await expect.poll(() => p.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  // the version in the notes list
  await expect(p.locator('li.footer').getByTestId('version')).toHaveText(/^Version \d+\.\d+\.\d+\+[0-9a-f]{7,}, built /);
  await p.screenshot({ path: `${SHOTS}/list-version.png`, fullPage: true });
  await p.goto(BASE + noteHash);
  await expect(p.getByTestId('status')).toHaveClass(/synced/);
  await p.getByRole('button', { name: 'More' }).click();
  await p.getByTestId('settings-menu').click();
  const check = p.locator('.spanel .check-update');
  await expect(p.locator('.spanel').getByTestId('version')).toHaveText(/^Version /);
  await check.click();
  await expect(check).toHaveText('Up to date');
  // a new build on the server: the check finds it, it takes over, the button offers a reload
  appendFileSync(join(dir, 'dist', 'sw.js'), '\n// build 2\n');
  await check.click();
  await expect(check).toHaveText('Update ready: Reload', { timeout: 30_000 });
  await expect(p.locator('.spanel')).toBeVisible();        // the panel stayed open
  await expect(p.getByTestId('update-chip')).toBeVisible({ timeout: 5000 });
  await p.screenshot({ path: `${SHOTS}/update-ready.png` });
  // a stroke right before the reload is kept (ops are in IndexedDB first)
  await closeMenu(p);
  const n0 = await jw(p, 'window.__jw.state.visible().length');
  await p.getByTestId('pens').locator('.pen').first().click();
  await p.mouse.move(400, 700); await p.mouse.down(); await p.mouse.move(500, 720, { steps: 5 }); await p.mouse.up();
  await p.evaluate(() => { (window as any).__before = 1; });
  await p.getByTestId('update-chip').click();
  await expect.poll(() => p.evaluate(() => (window as any).__before)).toBeUndefined();
  await expect.poll(() => jw(p, 'window.__jw.state.visible().length')).toBe(n0 + 1);
  await expect(p.getByTestId('update-chip')).toHaveCount(0);

  // a new version while the pen is down: no chip until the stroke ends
  await expect.poll(() => p.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  await p.evaluate(() => navigator.serviceWorker.addEventListener('controllerchange', () => { (window as any).__took = true; }));
  await p.mouse.move(400, 800); await p.mouse.down();
  appendFileSync(join(dir, 'dist', 'sw.js'), '// build 3\n');
  await p.evaluate(() => navigator.serviceWorker.getRegistration().then(r => r!.update()));
  for (let i = 0; i < 100 && !(await p.evaluate(() => (window as any).__took)); i++) { await p.mouse.move(380 + (i % 4) * 5, 800); await p.waitForTimeout(100); }
  expect(await p.evaluate(() => (window as any).__took)).toBe(true);   // the new version took over mid-stroke
  for (let i = 0; i < 12; i++) { await p.mouse.move(400 + i * 10, 800 + (i % 2) * 6); await p.waitForTimeout(150); }
  await expect(p.getByTestId('update-chip')).toHaveCount(0);
  await p.mouse.up();
  await expect(p.getByTestId('update-chip')).toBeVisible({ timeout: 5000 });
  await p.screenshot({ path: `${SHOTS}/update-chip.png` });
  await U.ctx.close();
  expect(errors).toEqual([]);
});

test('the list opens without its rarely used parts; select mode loads them', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 1024 } });
  const p = await ctx.newPage();
  const urls: string[] = [];
  p.on('request', r => urls.push(r.url()));
  await p.goto(links.laptop);
  await expect(p.locator('ul.notes li.footer')).toBeVisible();
  await expect(p.getByText('Toolbar test')).toBeVisible();
  expect(urls.some(u => u.includes('list-more'))).toBe(false);
  await p.getByRole('button', { name: 'Select' }).click();
  await expect(p.getByTestId('sel-count')).toHaveText('0 selected');
  expect(urls.some(u => u.includes('list-more'))).toBe(true);
  await ctx.close();
  expect(errors).toEqual([]);
});

test('the note title shows small in the bottom-left corner and follows a rename', async ({ browser }) => {
  const P = await device(browser, 'ipad', { width: 820, height: 1180 });
  await P.page.goto(BASE + noteHash);
  const t = P.page.getByTestId('note-title');
  await expect(t).toBeVisible();
  const r = (await t.boundingBox())!;
  expect(r.x).toBeLessThan(20); expect(r.y + r.height).toBeGreaterThan(1180 - 40);
  expect(await t.evaluate(e => getComputedStyle(e).pointerEvents)).toBe('none');   // the pen passes through
  await P.ctx.close();
});

test('Esc closes the menu and a dialog', async ({ browser }) => {
  const P = await device(browser, 'laptop');
  await P.page.goto(BASE + noteHash);
  await expect(P.page.getByTestId('status')).toHaveClass(/synced/);
  await P.page.getByRole('button', { name: 'More' }).click();
  await expect(P.page.locator('.menu')).toHaveCount(1);
  await P.page.keyboard.press('Escape');
  await expect(P.page.locator('.menu')).toHaveCount(0);
  // the rename dialog opens from the menu; Esc cancels it
  await P.page.getByRole('button', { name: 'More' }).click();
  await P.page.getByTestId('title').click();
  await expect(P.page.locator('.modal')).toHaveCount(1);
  await P.page.keyboard.press('Escape');
  await expect(P.page.locator('.modal')).toHaveCount(0);
  await P.ctx.close();
  expect(errors).toEqual([]);
});

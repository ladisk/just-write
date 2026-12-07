// Pinned areas reach a follower: the iPad (Follow off) pins, the laptop (Follow on) sees the same
// areas read-only at the matching place in its letterboxed copy of the iPad's view.
import { expect, test, type Page } from '@playwright/test';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { createKey } from '../server/keys.ts';

const PORT = 20000 + Math.floor(Math.random() * 20000);
const BASE = `http://127.0.0.1:${PORT}/write/`;
const SHOTS = 'test-results/screens';
let dir: string, server: ChildProcess;
const links: Record<string, string> = {};

test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'jw-e2e-pf-'));
  mkdirSync(SHOTS, { recursive: true });
  for (const n of ['ipad', 'laptop'])
    links[n] = execFileSync(process.execPath, ['scripts/key.ts', n], { env: { ...process.env, DATA_DIR: dir, PUBLIC_URL: BASE } }).toString().trim();
  // a second user with one device: its screens must never show in the menu of the first
  writeFileSync(join(dir, 'users.json'), JSON.stringify({ users: [{ id: 'u1', name: 'Ana', created: new Date().toISOString() }] }));
  links.guest = `${BASE}#key=${createKey(dir, 'guest', { user: 'u1' })}`;
  server = spawn(process.execPath, ['server/main.ts'], { env: { ...process.env, PORT: String(PORT), DATA_DIR: dir, BASE_PATH: '/write' } });
  await new Promise<void>(res => server.stdout!.on('data', d => { if (String(d).includes('just-write on')) res(); }));
});
test.afterAll(() => { server?.kill(); rmSync(dir, { recursive: true, force: true }); });

const jw = (p: Page, expr: string) => p.evaluate(`window.__jw ? (${expr}) : null`) as Promise<any>;

test('a follower sees the presenter\'s pins read-only, at the same place, and they go away', async ({ browser }) => {
  const mk = async (name: string, viewport: { width: number; height: number }, follow: 'on' | 'off') => {
    const ctx = await browser.newContext({ viewport });
    await ctx.addInitScript(f => localStorage.setItem('jw-follow', f), follow);
    const page = await ctx.newPage();
    await page.goto(links[name]);
    await expect(page.getByTestId('status')).toHaveClass(/synced/);
    return page;
  };
  const A = await mk('ipad', { width: 1366, height: 1024 }, 'off');
  const B = await mk('laptop', { width: 1100, height: 700 }, 'on');
  await A.getByRole('button', { name: '+ New note' }).click();
  await expect(A).toHaveURL(/#n=/);
  await B.goto(BASE + new URL(A.url()).hash);
  await expect.poll(() => jw(B, 'window.__jw.ink().pages')).toBeGreaterThan(0);
  for (const [x, y] of [[260, 280], [300, 330]]) {
    await A.mouse.move(x, y); await A.mouse.down();
    for (let i = 1; i <= 10; i++) await A.mouse.move(x + i * 9, y + Math.sin(i) * 12);
    await A.mouse.up();
  }
  await A.mouse.wheel(0, 40);   // the iPad's view moves, so the laptop follows it
  await expect.poll(async () => (await jw(B, 'window.__jw.ink()')).oy).toBeDefined();

  await A.getByRole('button', { name: 'More' }).click();
  await A.getByRole('button', { name: 'Pin area' }).click();
  await A.mouse.move(240, 200); await A.mouse.down();
  await A.mouse.move(460, 380, { steps: 5 }); await A.mouse.up();
  await expect(A.getByTestId('pin')).toHaveCount(1);

  const remote = () => jw(B, 'window.__jw.remotePins()') as Promise<{ id: string; area: number[]; rect: number[]; events: string; buttons: number }[]>;
  await expect.poll(async () => (await remote()).length).toBe(1);
  // the iPad never shows the laptop's pins (the laptop has none to send, and Follow is off)
  expect(await jw(A, 'window.__jw.remotePins().length')).toBe(0);

  // where it must be: the iPad's window as fractions of its view, in the laptop's letterboxed copy
  const expected = async () => {
    const cv = (await A.getByTestId('pin').locator('canvas').boundingBox())!;
    const top = (await A.locator('header.toolbar').boundingBox())!.height, vh = 1024 - top;
    const lt = (await B.locator('header.toolbar').boundingBox())!.height, lh = 700 - lt;
    const w = Math.min(1100, lh * 1366 / vh), h = w * vh / 1366, x0 = (1100 - w) / 2, y0 = lt + (lh - h) / 2;
    return [x0 + cv.x / 1366 * w, y0 + (cv.y - top) / vh * h, cv.width / 1366 * w, cv.width / 1366 * w * cv.height / cv.width];
  };
  const near = (a: number[], b: number[]) => a.forEach((v, i) => expect(Math.abs(v - b[i])).toBeLessThan(3));
  let r = (await remote())[0];
  near(r.rect, await expected());
  expect(r.events).toBe('none');
  expect(r.buttons).toBe(0);
  near(r.area, (await jw(A, 'window.__jw.pins()'))[0].area);
  await expect.poll(() => B.evaluate(() => {
    const cv = document.querySelector('[data-testid=pin-remote] canvas') as HTMLCanvasElement;
    const d = cv.getContext('2d')!.getImageData(0, 0, cv.width, cv.height).data;
    for (let i = 0; i < d.length; i += 4) if (d[i] < 128) return true;
    return false;
  })).toBe(true);   // the strokes of the area are drawn
  await B.screenshot({ path: `${SHOTS}/pin-follow-laptop.png` });

  // move it on the iPad: it moves on the laptop
  const bb = (await A.getByTestId('pin').boundingBox())!;
  await A.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2); await A.mouse.down();
  await A.mouse.move(bb.x + bb.width / 2 - 250, bb.y + bb.height / 2 + 250, { steps: 6 }); await A.mouse.up();
  await expect.poll(async () => (await remote())[0].rect[0]).not.toBeCloseTo(r.rect[0], 0);
  await expect.poll(async () => { r = (await remote())[0]; const e = await expected(); return Math.max(...r.rect.map((v, i) => Math.abs(v - e[i]))); }).toBeLessThan(3);
  await A.screenshot({ path: `${SHOTS}/pin-follow-ipad.png` });

  // the laptop taking the lead removes them; the iPad's next move brings them back
  await B.mouse.move(600, 400); await B.mouse.wheel(0, 40);
  await expect.poll(async () => (await remote()).length).toBe(0);
  await A.mouse.move(900, 600); await A.mouse.wheel(0, 40);
  await expect.poll(async () => (await remote()).length).toBe(1);

  // Follow off on the laptop removes them
  await B.getByTestId('follow').click();
  await expect.poll(async () => (await remote()).length).toBe(0);
  await B.getByTestId('follow').click();
  await A.mouse.move(900, 600); await A.mouse.wheel(0, 40);
  await expect.poll(async () => (await remote()).length).toBe(1);

  // closing the pin removes it on the laptop
  await A.getByTestId('pin').getByRole('button', { name: 'Close pin' }).click();
  await expect.poll(async () => (await remote()).length).toBe(0);
});

test('a follower that joins gets the presenter\'s view and pins at once', async ({ browser }) => {
  const mk = async (name: string, viewport: { width: number; height: number }, follow: 'on' | 'off') => {
    const ctx = await browser.newContext({ viewport });
    await ctx.addInitScript(f => localStorage.setItem('jw-follow', f), follow);
    const page = await ctx.newPage();
    await page.goto(links[name]);
    await expect(page.getByTestId('status')).toHaveClass(/synced/);
    return page;
  };
  const A = await mk('ipad', { width: 1366, height: 1024 }, 'off');
  await A.getByRole('button', { name: '+ New note' }).click();
  await expect(A).toHaveURL(/#n=/);
  await expect.poll(() => jw(A, 'window.__jw.ink().pages')).toBeGreaterThan(0);
  await A.mouse.move(300, 300); await A.mouse.down();
  for (let i = 1; i <= 10; i++) await A.mouse.move(300 + i * 9, 300 + Math.sin(i) * 12);
  await A.mouse.up();
  await A.getByRole('button', { name: 'More' }).click();
  await A.getByRole('button', { name: 'Pin area' }).click();
  await A.mouse.move(240, 200); await A.mouse.down();
  await A.mouse.move(460, 380, { steps: 5 }); await A.mouse.up();
  await expect(A.getByTestId('pin')).toHaveCount(1);
  await A.mouse.move(900, 600); await A.mouse.wheel(0, 120);   // the presenter's view moves, then stays still
  await A.waitForTimeout(500);

  // the laptop opens the note only now; the iPad does not move again
  const B = await mk('laptop', { width: 1100, height: 700 }, 'on');
  await B.goto(BASE + new URL(A.url()).hash);
  await expect.poll(async () => (await jw(B, 'window.__jw.remotePins()') ?? []).length).toBe(1);
  // the laptop shows the iPad's view: the doc point at the iPad's top left is at the left of its letterboxed copy
  const a = await jw(A, 'window.__jw.ink()'), b = await jw(B, 'window.__jw.ink()');
  const topA = (await A.locator('header.toolbar').boundingBox())!.height;
  const docY = (topA - a.oy) / a.s;
  const lt = (await B.locator('header.toolbar').boundingBox())!.height, lh = 700 - lt;
  const h = Math.min(lh, 1100 * (1024 - topA) / 1366);
  expect(Math.abs(docY * b.s + b.oy - (lt + (lh - h) / 2))).toBeLessThan(3);
  expect(b.s).toBeCloseTo(a.s * Math.min(1100 / 1366, lh / (1024 - topA)), 2);
});

test('the status dot opens a menu of the other screens: open here, show this note there', async ({ browser }) => {
  const mk = async (name: string, viewport: { width: number; height: number }) => {
    const ctx = await browser.newContext({ viewport });
    await ctx.addInitScript(() => { if (!localStorage.getItem('jw-follow')) localStorage.setItem('jw-follow', 'off'); });
    const page = await ctx.newPage();
    await page.goto(links[name]);
    await expect(page.getByTestId('status')).toHaveClass(/synced/);
    return page;
  };
  for (const c of browser.contexts()) await c.close();   // the screens of the tests before are still connected
  const A = await mk('ipad', { width: 1366, height: 1024 });
  const B = await mk('laptop', { width: 1100, height: 700 });
  const G = await mk('guest', { width: 800, height: 600 });
  await G.getByRole('button', { name: '+ New note' }).click();
  await expect(G).toHaveURL(/#n=/);
  await A.getByRole('button', { name: '+ New note' }).click();
  await expect(A).toHaveURL(/#n=/);
  await expect.poll(() => jw(A, 'window.__jw.ink().pages')).toBeGreaterThan(0);
  await A.mouse.move(600, 600);
  for (let i = 0; i < 6; i++) await A.mouse.wheel(0, 150);   // the iPad's view moves down the page
  const top = (p: Page) => p.evaluate('(() => { const i = window.__jw.ink(); return (window.__jw.topInset() - i.oy) / i.s; })()') as Promise<number>;
  await expect.poll(() => top(A)).toBeGreaterThan(300);
  const aTop = await top(A), aMid = aTop + (1024 - await jw(A, 'window.__jw.topInset()')) / 2 / (await jw(A, 'window.__jw.ink()')).s;
  const menu = B.locator('.menu.screens');
  const bMid = async () => { const i = await jw(B, 'window.__jw.ink()'), t = await jw(B, 'window.__jw.topInset()'); return (t - i.oy) / i.s + (700 - t) / 2 / i.s; };

  // the laptop, in the list: the menu names the state and the iPad with its note, not the other user's screen
  await B.getByTestId('screens').click();
  await expect(menu.getByTestId('screens-state')).toHaveText('Synced');
  await expect(menu.locator('.screen')).toHaveCount(1);
  await expect(menu.locator('.screen')).toContainText('ipad');
  await expect(menu.locator('.screen')).not.toContainText('Notes list');
  await expect(menu).not.toContainText('guest');
  await expect(menu.getByRole('button', { name: 'Show this note there' })).toHaveCount(0);   // no note open here
  // a tap on the dot again only closes it
  await B.getByTestId('screens').click();
  await expect(menu).toHaveCount(0);
  await B.waitForTimeout(900);   // the closing tap is over
  await B.getByTestId('screens').click();
  await menu.getByRole('button', { name: 'Open here' }).click();
  await expect.poll(() => new URL(B.url()).hash).toBe(new URL(A.url()).hash);
  await expect(B.getByTestId('follow')).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => Math.abs(await bMid() - aMid)).toBeLessThan(5);   // the same middle of the view

  // in that note, Follow off: "Open here" turns it on and jumps to the iPad's view at once
  await B.getByTestId('follow').click();
  await expect(B.getByTestId('follow')).toHaveAttribute('aria-pressed', 'false');
  await B.mouse.move(500, 400);
  for (let i = 0; i < 4; i++) await B.mouse.wheel(0, 200);
  await expect.poll(async () => Math.abs(await bMid() - aMid)).toBeGreaterThan(50);
  await B.getByTestId('screens').click();
  await menu.getByRole('button', { name: 'Open here' }).click();
  await expect(B.getByTestId('follow')).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => Math.abs(await bMid() - aMid)).toBeLessThan(5);

  // the iPad goes back to its list: it shows "Notes list", and the laptop shows its note there at once
  await A.evaluate(() => { location.hash = ''; });
  await expect(A.getByRole('button', { name: '+ New note' })).toBeVisible();
  await B.getByTestId('follow').click();   // Follow off here
  await expect.poll(async () => { await B.getByTestId('screens').click(); const t = await menu.textContent(); await B.keyboard.press('Escape'); await B.waitForTimeout(900); return t; }).toContain('Notes list');
  await B.getByTestId('screens').click();
  await expect(menu.getByRole('button', { name: 'Open here' })).toBeDisabled();
  await menu.getByRole('button', { name: 'Show this note there' }).click();
  await expect.poll(() => new URL(A.url()).hash).toBe(new URL(B.url()).hash);
  await expect(A.getByTestId('follow')).toHaveAttribute('aria-pressed', 'true');

  // no other screen of this user: only the guest's is left, and it is not listed
  await A.context().close();
  await expect.poll(async () => { await B.getByTestId('screens').click(); const t = await menu.textContent(); await B.keyboard.press('Escape'); await B.waitForTimeout(900); return t; }).toContain('No other screen is connected.');
  await B.context().close(); await G.context().close();
});

/** A page whose WebSocket goes through `rule`: it sees each message of the page (`out`) and of the server (`in`) and returns false to drop it. */
type Rule = (dir: 'out' | 'in', m: any) => boolean | void;
async function routed(browser: import('@playwright/test').Browser, link: string, rule: Rule, connect = true) {
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 700 } });
  await ctx.addInitScript(() => { if (!localStorage.getItem('jw-follow')) localStorage.setItem('jw-follow', 'off'); });
  const page = await ctx.newPage();
  await page.routeWebSocket(/api\/ws/, ws => {
    if (!connect) return;   // never connects: the page stays offline
    const server = ws.connectToServer();
    ws.onMessage(raw => { let m: any = {}; try { m = JSON.parse(String(raw)); } catch { /* binary */ } if (rule('out', m) !== false) server.send(raw); });
    server.onMessage(raw => { let m: any = {}; try { m = JSON.parse(String(raw)); } catch { /* binary */ } if (rule('in', m) !== false) ws.send(raw); });
  });
  await page.goto(link);
  return page;
}

test('the screens menu opens at once, fills in, and says why when it cannot', async ({ browser }) => {
  for (const c of browser.contexts()) await c.close();
  const sent: string[] = [];
  let hold: 'drop' | 'pass' = 'pass';
  const B = await routed(browser, links.laptop, (dir, m) => {
    if (dir === 'out') sent.push(m.t);
    else if (m.t === 'devices' && hold === 'drop') return false;
  });
  await expect(B.getByTestId('status')).toHaveClass(/synced/);
  const A = await browser.newContext({ viewport: { width: 1100, height: 700 } }).then(async c => { const p = await c.newPage(); await p.goto(links.ipad); await expect(p.getByTestId('status')).toHaveClass(/synced/); return p; });
  const menu = B.locator('.menu.screens');
  const dot = B.getByTestId('screens');

  // the answer never comes: the menu is there at once with the state, then says so after about 3 s
  hold = 'drop';
  await dot.click();
  await expect(menu.getByTestId('screens-state')).toHaveText('Synced');
  await expect(menu).toContainText('Looking for other screens…');
  await expect(menu).toContainText('No answer from the server.', { timeout: 6000 });
  // closed before the answer: a late answer does not bring it back
  await B.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await B.waitForTimeout(900);
  hold = 'pass';
  await dot.click();
  await expect(menu.locator('.screen')).toHaveCount(1);
  await expect(menu.locator('.screen .name')).toHaveText('ipad');
  await expect(menu.locator('.screen .what')).toHaveText('Notes list');
  await expect(menu.getByRole('button', { name: 'Open here' })).toBeDisabled();
  await B.keyboard.press('Escape');
  await B.context().close(); await A.context().close();

  // offline: the menu names it and asks the server nothing
  const asked: string[] = [];
  const O = await routed(browser, links.laptop, (dir, m) => { if (dir === 'out') asked.push(m.t); }, false);
  await expect(O.getByTestId('status')).toHaveClass(/offline/);
  await O.getByTestId('screens').click();
  await expect(O.locator('.menu.screens').getByTestId('screens-state')).toHaveText('Offline');
  await expect(O.locator('.menu.screens')).toContainText('Other screens show while connected.');
  await O.waitForTimeout(500);
  expect(asked).toEqual([]);
  await O.context().close();
});

test('"Show this note there" says why when the note is not on the server or the screen is gone', async ({ browser }) => {
  for (const c of browser.contexts()) await c.close();
  let cut = true;   // this screen's notes and ops do not reach the server
  const B = await routed(browser, links.laptop, (dir, m) => { if (dir === 'out' && cut && (m.t === 'meta' || m.t === 'ops')) return false; });
  await expect(B.getByTestId('status')).toHaveClass(/synced/);
  const actx = await browser.newContext({ viewport: { width: 1100, height: 700 } });
  const A = await actx.newPage();
  await A.goto(links.ipad);
  await expect(A.getByTestId('status')).toHaveClass(/synced/);
  await B.getByRole('button', { name: '+ New note' }).click();
  await expect(B).toHaveURL(/#n=/);
  await expect.poll(() => jw(B, 'window.__jw.ink().pages')).toBeGreaterThan(0);
  const menu = B.locator('.menu.screens');
  await B.getByTestId('screens').click();
  await expect(menu.locator('.screen')).toHaveCount(1);
  await menu.getByRole('button', { name: 'Show this note there' }).click();
  await expect(B.getByText(/hasn't reached the server/)).toBeVisible();
  await B.getByRole('button', { name: 'OK', exact: true }).click();
  expect(new URL(A.url()).hash).toBe('');   // nothing was opened there

  // the same note, once it has reached the server: it works (the menu sends it first)
  cut = false;
  await B.waitForTimeout(900);
  await B.getByTestId('screens').click();
  await expect(menu.locator('.screen')).toHaveCount(1);
  await menu.getByRole('button', { name: 'Show this note there' }).click();
  await expect.poll(() => new URL(A.url()).hash).toBe(new URL(B.url()).hash);

  // the screen goes away while the menu is open
  await A.evaluate(() => { location.hash = ''; });
  await B.waitForTimeout(900);
  await B.getByTestId('screens').click();
  await expect(menu.locator('.screen')).toHaveCount(1);
  await actx.close();
  await B.waitForTimeout(800);
  await menu.getByRole('button', { name: 'Show this note there' }).click();
  await expect(B.getByText('That screen is no longer connected.')).toBeVisible();
  await B.context().close();
});

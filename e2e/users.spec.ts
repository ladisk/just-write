// End-to-end for the admin page, pairing, revoke, two users and sharing. A real server on a temp data
// dir with its admin listener; the owner's notes are seeded on disk.
import { expect, test, type Browser, type Page } from '@playwright/test';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';

const PORT = 20000 + Math.floor(Math.random() * 20000), ADMIN = PORT + 1;
const BASE = `http://127.0.0.1:${PORT}/write/`, ADM = `http://127.0.0.1:${ADMIN}`;
const ADMIN_LINK = 'https://admin.example.ts.net:9443/admin/';
const SHOTS = 'test-results/screens';
let dir: string, server: ChildProcess, ownerLink = '';
const errors: string[] = [];
const stroke = (x: number) => ({ tool: 'pen', color: '#111111', w: 1.6, p: [x, 100, x + 80, 140, x + 160, 100] });

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'jw-e2e-users-'));
  mkdirSync(SHOTS, { recursive: true });
  const now = Date.now();
  for (const [id, title, folder] of [['l1', 'Dynamics lecture 1', 'Lectures'], ['m1', 'Team meeting', '']]) {
    mkdirSync(join(dir, 'notes', id, 'ops'), { recursive: true });
    writeFileSync(join(dir, 'notes', id, 'note.json'), JSON.stringify({ id, title, created: now, changed: now, ...(folder && { folder }) }));
    writeFileSync(join(dir, 'notes', id, 'ops', 'seed.jsonl'), JSON.stringify({ id: 'seed:1', t: 'add', stroke: stroke(100) }) + '\n');
  }
  ownerLink = execFileSync(process.execPath, ['scripts/key.ts', 'ipad'], { env: { ...process.env, DATA_DIR: dir, PUBLIC_URL: BASE } }).toString().trim();
  server = spawn(process.execPath, ['server/main.ts'], { env: { ...process.env, PORT: String(PORT), ADMIN_PORT: String(ADMIN), DATA_DIR: dir, BASE_PATH: '/write', PUBLIC_URL: BASE, ADMIN_URL: ADMIN_LINK } });
  let out = '';
  await new Promise<void>(res => server.stdout!.on('data', d => { out += d; if (out.includes('just-write on') && out.includes('admin page on')) res(); }));
});
test.afterAll(async () => {
  const exited = new Promise(res => server.once('exit', res));
  server?.kill();
  await exited;
  rmSync(dir, { recursive: true, force: true });
});

const admin = async (method: string, path: string, body?: unknown) => (await fetch(`${ADM}/admin/api/${path}`, {
  method, headers: { 'Content-Type': 'application/json', 'X-JW-Admin': '1' }, body: body ? JSON.stringify(body) : undefined })).json();

async function context(browser: Browser, name: string) {
  const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 } });
  await ctx.addInitScript(() => { localStorage.setItem('jw-follow', 'off'); localStorage.setItem('jw-tip-seen', '1'); });
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push(`${name}: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error' && !/40[014]/.test(m.text())) errors.push(`${name}: ${m.text()}`); });
  return { ctx, page };
}
/** A new browser paired with a code from the admin API, for a user. */
async function paired(browser: Browser, name: string, user = 'owner') {
  const d = await context(browser, name);
  const { code } = await admin('POST', 'pair', { user });
  await d.page.goto(BASE + '#pair=' + code);
  await expect(d.page.getByTestId('pair-code')).toHaveValue(code);
  await d.page.getByTestId('pair-name').fill(name);
  await d.page.getByRole('button', { name: 'Pair' }).click();
  await expect(d.page.getByTestId('status')).toHaveClass(/synced/);
  return d;
}
const jw = (p: Page, expr: string) => p.evaluate(`window.__jw ? (${expr}) : null`) as Promise<any>;
const visible = (p: Page) => jw(p, 'window.__jw.visibleIds().length');
async function draw(p: Page, x: number, y: number) {
  await p.mouse.move(x, y);
  await p.mouse.down();
  for (let i = 1; i <= 12; i++) await p.mouse.move(x + i * 8, y + Math.sin(i) * 10);
  await p.mouse.up();
}
const noteRow = (p: Page, title: string) => p.locator('ul.notes li', { has: p.locator('.title', { hasText: title }) });

let A: Awaited<ReturnType<typeof context>>, B: Awaited<ReturnType<typeof context>>, userB = '';

test('admin page: pair a new browser with a code; the QR holds the app URL', async ({ browser }) => {
  const ad = await browser.newContext({ viewport: { width: 1100, height: 900 }, extraHTTPHeaders: { 'Tailscale-User-Login': 'klemen@example.com', 'Tailscale-User-Name': 'Klemen' } });
  const ap = await ad.newPage();
  await ap.goto(`${ADM}/`);
  await expect(ap.getByTestId('viewer')).toHaveText('Signed in to Tailscale as Klemen (klemen@example.com)');
  await ap.getByRole('button', { name: 'New pairing code' }).click();
  await expect(ap.getByTestId('pair-code')).toHaveText(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  await expect(ap.locator('#left')).toHaveText(/Valid for (10:00|9:5\d)/);
  await expect(ap.locator('#qr svg')).toBeVisible();
  await ap.screenshot({ path: `${SHOTS}/admin-pair.png` });
  // the code from the page pairs a browser through the QR link
  const code = await ap.getByTestId('pair-code').textContent();
  const d = await context(browser, 'phone');
  await d.page.goto(BASE + '#pair=' + code);
  await expect(d.page.getByTestId('pair')).toBeVisible();
  await expect(d.page).not.toHaveURL(/pair=/);
  await d.page.screenshot({ path: `${SHOTS}/pair-screen.png` });
  await d.page.getByRole('button', { name: 'Pair' }).click();
  await expect(d.page.getByTestId('status')).toHaveClass(/synced/);
  await expect(d.page.locator('ul.notes .title', { hasText: 'Team meeting' })).toBeVisible();
  // a second use of the code fails
  const e = await context(browser, 'other');
  await e.page.goto(BASE + '#pair=' + code);
  await e.page.getByRole('button', { name: 'Pair' }).click();
  await expect(e.page.getByTestId('pair-status')).toHaveText('Wrong or expired code.');
  await e.page.screenshot({ path: `${SHOTS}/pair-wrong.png` });
  await e.ctx.close();
  await ap.reload();
  await expect(ap.locator('tr', { hasText: 'Linux Chrome' })).toBeVisible();   // the name from the browser
  await ap.screenshot({ path: `${SHOTS}/admin-devices.png` });
  await ad.close(); await d.ctx.close();
});

test('revoke: the device is locked out at once', async ({ browser }) => {
  const d = await paired(browser, 'Spare laptop');
  const dev = (await admin('GET', 'state')).devices.find((x: any) => x.label === 'Spare laptop');
  await admin('DELETE', `devices/${dev.id}`);
  await expect(d.page.getByTestId('pair')).toBeVisible();
  await expect(d.page.getByText('The key of this device was not accepted. Pair it again.')).toBeVisible();
  await d.page.screenshot({ path: `${SHOTS}/pair-revoked.png` });
  await d.page.reload();
  await expect(d.page.getByTestId('pair')).toBeVisible();
  await d.ctx.close();
});

test('two users: B sees none of A\'s notes', async ({ browser }) => {
  userB = (await admin('POST', 'users', { name: 'Ana' })).id;
  await admin('POST', 'users/owner', { name: 'Klemen' });
  A = await context(browser, 'A');
  await A.page.goto(ownerLink);
  await expect(A.page.getByTestId('status')).toHaveClass(/synced/);
  await expect(A.page.locator('ul.notes .title', { hasText: 'Team meeting' })).toBeVisible();
  // the owner's Settings has the admin page row, which opens ADMIN_URL in a new tab
  await A.page.getByRole('button', { name: 'Settings' }).click();
  await A.ctx.route(ADMIN_LINK, r => r.fulfill({ body: 'admin' }));
  const popup = A.page.waitForEvent('popup');
  await A.page.getByTestId('admin-menu').click();
  expect((await popup).url()).toBe(ADMIN_LINK);
  await A.page.getByRole('button', { name: 'Done' }).click();
  B = await paired(browser, 'Ana iPad', userB);
  await expect(B.page.getByText('No notes yet.')).toBeVisible();
  await expect(B.page.locator('li.folder')).toHaveCount(0);
  // Settings names the user only now that there are two
  await B.page.getByRole('button', { name: 'Settings' }).click();
  await expect(B.page.getByTestId('signed-in')).toHaveText('Signed in as Ana');
  // the admin address goes to the owner's devices only
  await expect(B.page.getByTestId('admin-menu')).toHaveCount(0);
  expect(await B.page.evaluate(() => localStorage.getItem('jw-user'))).not.toContain('admin');
  await B.page.keyboard.press('Escape');
  await B.page.mouse.click(600, 600);
});

test('A shares a folder read-only: B sees it under Shared, cannot draw, a forged op is refused', async ({ browser }) => {
  await A.page.reload();   // A learns on connect that there are two users now
  await expect(A.page.getByTestId('status')).toHaveClass(/synced/);
  const folder = A.page.locator('li.folder', { hasText: 'Lectures' });
  await folder.getByRole('button', { name: 'Share folder' }).click();
  await expect(A.page.locator('.modal h2')).toHaveText('Share folder “Lectures”');
  await expect(A.page.getByText('Not shared yet.')).toBeVisible();
  await A.page.getByRole('button', { name: 'New share: Read' }).click();
  await A.page.getByRole('button', { name: 'Share', exact: true }).click();
  await expect(A.page.getByTestId('shares').locator('.who')).toHaveText(['Ana']);
  await A.page.screenshot({ path: `${SHOTS}/share-dialog.png` });
  await A.page.getByRole('button', { name: 'Done' }).click();

  await B.page.getByRole('button', { name: /Shared with me/ }).click();
  await expect(B.page.getByTestId('shared-owner')).toHaveText(['From Klemen']);
  await expect(noteRow(B.page, 'Dynamics lecture 1').locator('.date')).toContainText('read only');
  await expect(noteRow(B.page, 'Team meeting')).toHaveCount(0);
  await B.page.screenshot({ path: `${SHOTS}/share-recipient.png` });
  await noteRow(B.page, 'Dynamics lecture 1').locator('.open').click();
  await expect(B.page.getByTestId('read-only')).toHaveText('Read only');
  await expect.poll(() => visible(B.page)).toBe(1);
  await draw(B.page, 400, 400);
  await B.page.waitForTimeout(300);
  expect(await visible(B.page)).toBe(1);
  await expect(B.page.getByTestId('status')).toHaveClass(/synced/);
  await B.page.screenshot({ path: `${SHOTS}/share-readonly.png` });

  // a forged op with B's key: refused by the server
  const key = await B.page.evaluate(() => localStorage.getItem('jw-key'));
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/write/api/ws`);
  const msgs: any[] = [];
  ws.on('message', d => msgs.push(JSON.parse(String(d))));
  await new Promise(res => ws.on('open', res));
  ws.send(JSON.stringify({ t: 'auth', key }));
  await expect.poll(() => msgs.find(m => m.t === 'auth')?.ok).toBe(true);
  const device = msgs.find(m => m.t === 'auth').device;
  ws.send(JSON.stringify({ t: 'ops', note: 'l1', ops: [{ id: device + ':999', t: 'add', stroke: stroke(300) }] }));
  await expect.poll(() => msgs.find(m => m.t === 'ack')).toEqual({ t: 'ack', note: 'l1', ids: [], denied: [device + ':999'] });
  ws.close();
  await A.page.locator('ul.notes li.folder', { hasText: 'Lectures' }).locator('.open').click();
  await noteRow(A.page, 'Dynamics lecture 1').locator('.open').click();
  await expect.poll(() => visible(A.page)).toBe(1);
  await A.page.getByRole('button', { name: 'Back to notes' }).click();
  await B.page.getByRole('button', { name: 'Back to notes' }).click();
  await expect(B.page.getByTestId('shared-owner')).toBeVisible();
});

test('A shares a note with write: B draws and A sees it live', async () => {
  await A.page.locator('.crumb', { hasText: 'All notes' }).click();
  const row = noteRow(A.page, 'Team meeting');
  await row.getByRole('button', { name: 'Note actions' }).click();
  await A.page.locator('.menu').getByRole('button', { name: 'Share…' }).click();
  await A.page.getByRole('button', { name: 'New share: Write' }).click();
  await A.page.getByRole('button', { name: 'Share', exact: true }).click();
  await expect(A.page.getByRole('button', { name: 'Ana: Write' })).toHaveAttribute('aria-pressed', 'true');
  await A.page.getByRole('button', { name: 'Done' }).click();
  await row.locator('.open').click();
  await expect.poll(() => visible(A.page)).toBe(1);

  await expect(noteRow(B.page, 'Team meeting').locator('.date')).toContainText('can write');
  await B.page.screenshot({ path: `${SHOTS}/share-recipient-write.png` });
  await noteRow(B.page, 'Team meeting').locator('.open').click();
  await expect.poll(() => visible(B.page)).toBe(1);
  await expect(B.page.getByTestId('read-only')).toHaveCount(0);
  await draw(B.page, 400, 420);
  await expect.poll(() => visible(A.page)).toBe(2);
  await expect(B.page.getByTestId('status')).toHaveClass(/synced/);
  await A.page.screenshot({ path: `${SHOTS}/share-write-live.png` });
  expect(errors).toEqual([]);
});

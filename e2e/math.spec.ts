// End-to-end: "Solve maths" on a selection. The server's api/math is answered by the test (no AI
// service), so this checks the image sent, the check-and-fix step, the results and the insert.
import { expect, test } from '@playwright/test';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 20000 + Math.floor(Math.random() * 20000);
const BASE = `http://127.0.0.1:${PORT}/`;
const SHOTS = 'test-results/screens';
let dir: string, server: ChildProcess;

test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'jw-e2e-math-'));
  mkdirSync(SHOTS, { recursive: true });
  server = spawn(process.execPath, ['server/main.ts'], { env: { ...process.env, PORT: String(PORT), DATA_DIR: dir, ADMIN_PORT: '0' } });
  await new Promise<void>(res => server.stdout!.on('data', d => { if (String(d).includes('just-write on')) res(); }));
});
test.afterAll(() => { server?.kill(); rmSync(dir, { recursive: true, force: true }); });

test('solve maths: read, check and fix, solve, insert the result next to the handwriting', async ({ browser }) => {
  const link = execFileSync(process.execPath, ['scripts/key.ts', 'ipad'], { env: { ...process.env, DATA_DIR: dir, PUBLIC_URL: BASE } }).toString().trim();
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 1024 } });
  const p = await ctx.newPage();
  const errors: string[] = [];
  p.on('pageerror', e => errors.push(e.message));
  const sent: any[] = [];
  await p.route('**/api/math', async route => {
    const body = route.request().postDataJSON();
    sent.push(body);
    await new Promise(r => setTimeout(r, 300));
    await route.fulfill({ json: body.step === 'read'
      ? { expressions: [String.raw`F = 2\,\mathrm{kg} \cdot 9.81\,\mathrm{m/s^2}`, 'x + 1 = 3'] }
      : { results: [{ input: body.expressions[0], result: String.raw`19.62\,\mathrm{N}` }, { input: body.expressions[1], result: 'x = 2', note: 'Read as one equation.' }] } });
  });
  await p.goto(link);
  await expect(p.getByTestId('status')).toHaveClass(/synced/);
  await p.getByRole('button', { name: '+ New note' }).click();
  await expect(p).toHaveURL(/#n=/);
  await expect.poll(() => p.evaluate('window.__jw.ink().pages')).toBe(1);

  // handwriting, then select it all
  for (const [x, y] of [[300, 300], [300, 380]]) {
    await p.mouse.move(x, y); await p.mouse.down();
    for (let i = 1; i <= 12; i++) await p.mouse.move(x + i * 10, y + Math.sin(i) * 12);
    await p.mouse.up();
  }
  await p.keyboard.press('Control+a');
  await expect(p.getByTestId('selbar')).toBeVisible();
  await p.getByRole('button', { name: 'Solve maths' }).click();

  const box = p.getByTestId('mathbox');
  await expect(box.getByText('Reading handwriting')).toBeVisible();
  await expect(box.locator('input.math-tex')).toHaveCount(2);
  expect(sent[0].step).toBe('read');
  expect(sent[0].png).toMatch(/^iVBORw0KGgo/);
  // the previews are MathJax SVG; a bad edit shows the TeX error, a fix brings the formula back
  await expect(box.locator('.math-prev svg')).toHaveCount(2);
  const second = box.locator('input.math-tex').nth(1);
  await second.fill(String.raw`x + \frac{1}{ = 3`);
  await expect(box.locator('.math-err')).toHaveCount(1);
  await second.fill('x + 1 = 3');
  await expect(box.locator('.math-prev svg')).toHaveCount(2);
  await p.screenshot({ path: `${SHOTS}/math-check-1366x1024.png` });

  await p.getByRole('button', { name: 'Solve', exact: true }).click();
  await expect(box.getByText('Read as one equation.')).toBeVisible();
  expect(sent[1]).toEqual({ step: 'solve', expressions: [String.raw`F = 2\,\mathrm{kg} \cdot 9.81\,\mathrm{m/s^2}`, 'x + 1 = 3'] });
  await expect(box.locator('.math-prev svg')).toHaveCount(4);
  await p.screenshot({ path: `${SHOTS}/math-result-1366x1024.png` });

  const before = await p.evaluate('window.__jw.visibleIds().length');
  await p.getByRole('button', { name: 'Insert' }).click();
  await expect(box).toHaveCount(0);
  await expect.poll(() => p.evaluate('window.__jw.visibleIds().length')).toBe((before as number) + 1);
  await expect(p.getByTestId('selbar')).toBeVisible();
  await p.screenshot({ path: `${SHOTS}/math-inserted-1366x1024.png` });

  // the result is a tinted image: shown in the ink colour, light in Dark, and the op keeps the real tint
  const img = await p.evaluate('window.__jw.state.visible().find(e => e.img).img') as { x: number; y: number; w: number; h: number; tint: string };
  expect(img.tint).toBe('#111111');
  await p.keyboard.press('Escape');
  const count = (dark: boolean) => p.evaluate(([im, dark]: [typeof img, boolean]) => {
    const c = document.querySelector<HTMLCanvasElement>('canvas.ink')!, g = c.getContext('2d')!, r = c.width / c.getBoundingClientRect().width;
    const v = (window as any).__jw.ink(), r0 = c.getBoundingClientRect();
    const x0 = Math.round((im.x * v.s + v.ox) * r), y0 = Math.round((im.y * v.s + v.oy) * r), w = Math.round(im.w * v.s * r), h = Math.round(im.h * v.s * r);
    const d = g.getImageData(Math.max(0, x0), Math.max(0, y0), Math.max(1, w), Math.max(1, h)).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) { const l = d[i] + d[i + 1] + d[i + 2]; if (dark ? l > 450 : l < 200) n++; }
    return r0 ? n : 0;
  }, [img, dark] as [typeof img, boolean]);
  await expect.poll(() => count(false)).toBeGreaterThan(20);   // Warm: dark pixels
  await p.evaluate(() => { localStorage.setItem('jw-colours', 'dark'); dispatchEvent(new Event('jw-look')); });
  await expect.poll(() => count(true)).toBeGreaterThan(20);    // Dark: light pixels
  expect(await p.evaluate('window.__jw.state.visible().find(e => e.img).img.tint')).toBe('#111111');
  await p.evaluate(() => { localStorage.setItem('jw-colours', 'warm'); dispatchEvent(new Event('jw-look')); });
  await expect(p.getByTestId('status')).toHaveClass(/synced/);
  expect(errors).toEqual([]);
  await ctx.close();
});

test('solve maths without an API key of the user says where to set it', async ({ browser }) => {
  const link = execFileSync(process.execPath, ['scripts/key.ts', 'laptop'], { env: { ...process.env, DATA_DIR: dir, PUBLIC_URL: BASE } }).toString().trim();
  const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 } });
  const p = await ctx.newPage();
  await p.goto(link);
  await expect(p.getByTestId('status')).toHaveClass(/synced/);
  await p.getByRole('button', { name: '+ New note' }).click();
  await expect(p).toHaveURL(/#n=/);
  await expect.poll(() => p.evaluate('window.__jw.ink().pages')).toBe(1);
  await p.mouse.move(300, 300); await p.mouse.down();
  for (let i = 1; i <= 10; i++) await p.mouse.move(300 + i * 10, 300 + i * 3);
  await p.mouse.up();
  await p.keyboard.press('Control+a');
  await expect(p.getByTestId('selbar')).toBeVisible();
  await p.getByRole('button', { name: 'Solve maths' }).click();
  await expect(p.getByTestId('mathbox').getByText(/Settings > Maths solver/)).toBeVisible();
  await expect(p.getByRole('button', { name: 'Try again' })).toBeVisible();
  await ctx.close();
});

test('Settings > Maths solver sets and clears the user\'s key on the server, never shows it; the service is read only', async ({ browser }) => {
  const link = execFileSync(process.execPath, ['scripts/key.ts', 'tablet'], { env: { ...process.env, DATA_DIR: dir, PUBLIC_URL: BASE } }).toString().trim();
  const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 } });
  const p = await ctx.newPage();
  await p.goto(link);
  await expect(p.getByTestId('status')).toHaveClass(/synced/);
  const box = p.getByTestId('math-settings');
  const open = async () => {
    if (await p.getByTestId('settings-panel').count()) await p.getByRole('button', { name: 'Done' }).click();
    await p.getByRole('button', { name: 'Settings' }).click();
    await p.getByTestId('math-menu').click();
    await expect(box.getByText('Model for reading')).toBeVisible();
  };
  await open();
  await expect(box.getByTestId('key-info')).toHaveText('Not set.');
  await expect(box.getByText('https://openrouter.ai/api/v1')).toBeVisible();
  await expect(box.getByText('Changed on the admin page.')).toBeVisible();
  await expect(box.locator('input:not([type=password])')).toHaveCount(0);   // the service cannot be changed here
  await expect(p.getByRole('button', { name: 'Clear key' })).toHaveCount(0);
  await box.getByLabel('Your API key').fill('sk-or-test-abcd');
  await p.screenshot({ path: `${SHOTS}/math-settings-1180x820.png` });
  await p.getByRole('button', { name: 'Save key' }).click();
  await expect(box).toHaveCount(0);
  const saved = () => JSON.parse(readFileSync(join(dir, 'math.json'), 'utf8'));
  expect(saved().keys.owner).toBe('sk-or-test-abcd');
  await open();
  await expect(box.getByTestId('key-info')).toHaveText('Set, ends in abcd. Type a new key to replace it.');
  await expect(box.getByLabel('Your API key')).toHaveValue('');
  expect(await p.content()).not.toContain('sk-or-test');
  await p.getByRole('button', { name: 'Clear key' }).click();
  await expect(box).toHaveCount(0);
  expect(saved().keys.owner).toBeUndefined();
  await ctx.close();
});

test('the offline cache list (sw.js) has every built file but the maths chunk', async ({ request }) => {
  const sw = await (await request.get(BASE + 'sw.js')).text();
  const files: string[] = JSON.parse(/const FILES = (\[.*?\]);/.exec(sw)![1]);
  const built = readdirSync('dist/assets').map(f => './assets/' + f);
  const math = built.filter(f => /\/math-[\w-]+\.js$/.test(f) && !f.includes('math-settings'));
  expect(math).toHaveLength(1);
  expect(readFileSync('dist/' + math[0].slice(2), 'utf8')).toContain('MathJax');
  expect(files).not.toContain(math[0]);
  expect(files.filter(f => f.startsWith('./assets/')).sort()).toEqual(built.filter(f => f !== math[0]).sort());
  expect(files).toContain('./');
  // the excluded chunk is still served
  expect((await request.get(BASE + math[0].slice(2))).status()).toBe(200);
});

// End-to-end: "Solve maths" on a selection. The server's api/math is answered by the test (no AI
// service), so this checks the image sent, the check-and-fix step, the results and the insert.
import { expect, test } from '@playwright/test';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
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
  await expect(p.getByTestId('status')).toHaveClass(/synced/);
  expect(errors).toEqual([]);
  await ctx.close();
});

test('solve maths without an API key on the server says where to set it', async ({ browser }) => {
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
  await expect(p.getByTestId('mathbox').getByText(/admin page/)).toBeVisible();
  await expect(p.getByRole('button', { name: 'Try again' })).toBeVisible();
  await ctx.close();
});

test('Settings > Maths solver saves the service and key on the server, and never shows the key', async ({ browser }) => {
  const link = execFileSync(process.execPath, ['scripts/key.ts', 'tablet'], { env: { ...process.env, DATA_DIR: dir, PUBLIC_URL: BASE } }).toString().trim();
  const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 } });
  const p = await ctx.newPage();
  await p.goto(link);
  await expect(p.getByTestId('status')).toHaveClass(/synced/);
  const open = async () => {
    await p.getByRole('button', { name: 'Settings' }).click();
    await p.getByTestId('math-menu').click();
    await expect(p.getByTestId('math-settings').getByText('Model for reading')).toBeVisible();
  };
  await open();
  const box = p.getByTestId('math-settings');
  await expect(box.getByText('Not set.')).toBeVisible();
  await box.getByLabel('Model for solving').fill('solver/model');
  await box.getByLabel('API key').fill('sk-or-test-abcd');
  await box.getByLabel('Set reasoning effort').check();
  await p.screenshot({ path: `${SHOTS}/math-settings-1180x820.png` });
  await p.getByRole('button', { name: 'Save' }).click();
  await expect(box).toHaveCount(0);
  const saved = JSON.parse(readFileSync(join(dir, 'math.json'), 'utf8'));
  expect(saved).toMatchObject({ solveModel: 'solver/model', apiKey: 'sk-or-test-abcd', setReasoningEffort: true });
  await open();
  await expect(box.getByText('Set, ends in abcd.')).toBeVisible();
  await expect(box.getByLabel('API key')).toHaveValue('');
  await expect(box.getByLabel('Model for solving')).toHaveValue('solver/model');
  await ctx.close();
});

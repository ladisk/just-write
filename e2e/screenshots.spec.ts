// README screenshots. Skipped unless SHOTS=1. Everything is made up: a temp data dir, a demo note
// drawn here with a tiny handwriting generator (Hershey script font), made-up folder and note names.
//
//   npm run -s build
//   SHOTS=1 npx playwright test e2e/screenshots.spec.ts
//
// Writes docs/screens/*.png (device scale 2, then shrunk and joined with ImageMagick).
import { expect, test, type Browser, type Page } from '@playwright/test';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test.skip(!process.env.SHOTS, 'set SHOTS=1 to make the README screenshots');

const PORT = 20000 + Math.floor(Math.random() * 20000);
const BASE = `http://127.0.0.1:${PORT}/write/`;
const OUT = 'docs/screens';
const RAW = 'test-results/screens-raw';
const DAY = 86_400_000;
const NOTE = 'dyn3';
let dir: string, server: ChildProcess, link = '';

// ---------- seeded notes (names are made up) ----------
const now = Date.now();
const SEED: { id: string; title: string; folder?: string; ago: number; bg?: string; pages?: string }[] = [
  { id: NOTE, title: 'Dynamics 3: modal analysis', folder: 'Lectures', ago: 0.02, bg: 'lined' },
  { id: 'n1', title: 'Dynamics 2: damping', folder: 'Lectures', ago: 3, bg: 'lined' },
  { id: 'n2', title: 'Dynamics 1: single degree of freedom', folder: 'Lectures', ago: 10, bg: 'lined' },
  { id: 'n3', title: 'Project kickoff', folder: 'Meetings', ago: 1, bg: 'blank' },
  { id: 'n4', title: 'Weekly sync, week 12', folder: 'Meetings', ago: 6, bg: 'blank' },
  { id: 'n5', title: 'Beam vibration sketches', folder: 'Sketches', ago: 8, bg: 'grid' },
  { id: 'n6', title: 'Shopping and errands', ago: 2, bg: 'lined' },
  { id: 'n7', title: 'Reading list', ago: 12, bg: 'lined' },
  { id: 'n8', title: 'Lab notebook: shaker test', folder: 'Lab', ago: 4, bg: 'dots' },
  { id: 'n9', title: 'Ideas', ago: 20, bg: 'blank' },
];

test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'jw-shots-'));
  mkdirSync(RAW, { recursive: true });
  mkdirSync(OUT, { recursive: true });
  for (const m of SEED) {
    mkdirSync(join(dir, 'notes', m.id), { recursive: true });
    const changed = now - m.ago * DAY;
    writeFileSync(join(dir, 'notes', m.id, 'note.json'), JSON.stringify({ id: m.id, title: m.title, folder: m.folder, bg: m.bg, created: changed - DAY, changed }));
  }
  link = execFileSync(process.execPath, ['scripts/key.ts', 'ipad'], { env: { ...process.env, DATA_DIR: dir, PUBLIC_URL: BASE } }).toString().trim();
  server = spawn(process.execPath, ['server/main.ts'], { env: { ...process.env, PORT: String(PORT), DATA_DIR: dir, BASE_PATH: '/write' } });
  await new Promise<void>(res => server.stdout!.on('data', d => { if (String(d).includes('just-write on')) res(); }));
});
test.afterAll(async () => {
  const done = new Promise(res => server?.once('exit', res));
  server?.kill(); await done;
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

// ---------- tiny handwriting generator ----------
// Glyphs: Hershey "script simplex" single-stroke font (public domain), subset in e2e/fixtures/hershey-script.json
// as char -> [advance, left offset, strokes of flat x,y lists]; y grows downwards, baseline y=9, x-height 9 units.
// Seeded, so every run gives the same page.
let seed = 7;
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const FONT: Record<string, [number, number, number[][]]> = JSON.parse(readFileSync('e2e/fixtures/hershey-script.json', 'utf8'));
type Pt = [number, number];
/** Points of a word as a few strokes, starting at (x0, base) in doc pt; xh is the x-height in pt. Returns the strokes and the end x. */
function word(w: string, x0: number, base: number, xh = 6): { strokes: Pt[][]; end: number } {
  const u = xh / 9, slant = 0.12 + rnd() * 0.08, strokes: Pt[][] = [];
  let x = x0, last: Pt | null = null, cur: Pt[] = [], wob = rnd() * 6;
  for (const ch of w) {
    const g = FONT[ch];
    if (!g) continue;
    const s = u * (0.95 + rnd() * 0.1), dy = (rnd() - 0.5) * 0.5 * u * 2 + Math.sin(wob += 0.9) * 0.35;
    for (const flat of g[2]) {
      const pts: Pt[] = [];
      for (let i = 0; i < flat.length; i += 2) {
        const gx = flat[i] - g[1], gy = flat[i + 1] - 9;   // gy < 0 is above the baseline
        pts.push([x + (gx - slant * gy) * s, base + gy * s + dy]);
      }
      const joins = last && Math.hypot(pts[0][0] - last[0], pts[0][1] - last[1]) < 2.2 * u;
      if (joins) cur.push(...pts); else { if (cur.length) strokes.push(cur); cur = pts; }
      last = pts[pts.length - 1];
    }
    x += g[0] * u * 0.97;
  }
  if (cur.length) strokes.push(cur);
  return { strokes, end: x };
}
/** A gently wavy line through doc points (for underlines). */
const wavy = (a: Pt, b: Pt, amp = 1): Pt[] => Array.from({ length: 30 }, (_, i) => {
  const f = i / 29;
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f + Math.sin(f * 5 + 1) * amp] as Pt;
});
const TEXT = [
  'equation of motion for a damped system',
  'natural frequencies follow from the roots',
  'each mode shape is orthogonal to the rest',
  'modal mass and stiffness decouple the problem',
  'so every mode behaves like one oscillator',
  'next lecture: frequency response functions',
];

// ---------- helpers ----------
const jw = (p: Page, expr: string) => p.evaluate(`window.__jw ? (${expr}) : null`) as Promise<any>;
const visible = (p: Page) => jw(p, 'window.__jw.visibleIds().length') as Promise<number>;
const SIDE = { on: true, keep: true, style: 'side', side: 'left', tools: [] as string[] };

async function device(browser: Browser, viewport: { width: number; height: number }, init: Record<string, string> = {}, touch = false) {
  const ctx = await browser.newContext({ viewport, hasTouch: touch, deviceScaleFactor: 2 });
  await ctx.addInitScript(kv => { for (const [k, v] of Object.entries(kv)) if (localStorage.getItem(k) === null) localStorage.setItem(k, v); },
    { 'jw-tip-seen': '1', 'jw-follow': 'off', 'jw-finger': 'off', ...init });
  const page = await ctx.newPage();
  await page.goto(link);
  await expect(page.getByTestId('status')).toHaveClass(/synced/);
  return { ctx, page };
}
const openNote = async (p: Page) => {
  await p.goto(BASE + '#n=' + NOTE);
  await expect.poll(() => jw(p, 'window.__jw.ink().pages')).toBeGreaterThan(0);
};
/** A small plot as PNG, drawn into a canvas (made-up data). */
const plotPng = (p: Page) => p.evaluate(() => {
  const c = document.createElement('canvas'); c.width = 900; c.height = 560;
  const g = c.getContext('2d')!;
  g.fillStyle = '#fff'; g.fillRect(0, 0, 900, 560);
  g.strokeStyle = '#e4e7ec'; g.lineWidth = 2;
  for (let i = 0; i <= 8; i++) { g.beginPath(); g.moveTo(4 + i * 111.5, 4); g.lineTo(4 + i * 111.5, 556); g.stroke(); }
  for (let i = 0; i <= 5; i++) { g.beginPath(); g.moveTo(4, 4 + i * 110.4); g.lineTo(896, 4 + i * 110.4); g.stroke(); }
  g.strokeStyle = '#222'; g.lineWidth = 4; g.strokeRect(4, 4, 892, 552);
  g.strokeStyle = '#1d4ed8'; g.lineWidth = 6; g.beginPath();
  for (let x = 0; x <= 892; x += 4) {
    const f = x / 892 * 10;   // two resonance peaks
    const y = 1 / Math.hypot(1 - (f / 3) ** 2, 0.22 * f / 3) + 0.7 / Math.hypot(1 - (f / 7.2) ** 2, 0.12 * f / 7.2);
    const py = 556 - Math.min(500, 60 + y * 80);
    x ? g.lineTo(4 + x, py) : g.moveTo(4 + x, py);
  }
  g.stroke();
  g.fillStyle = '#222'; g.font = '30px sans-serif'; g.fillText('|H(f)|', 20, 44); g.fillText('f [Hz]', 790, 536);
  return c.toDataURL('image/png').split(',')[1];
});

/** Takes the screenshot, shrinks it to `width` px and, with `to`, writes it as a 128-colour PNG8 into docs/screens. */
async function shoot(p: Page, name: string, width: number, to = `${OUT}/${name}.png`) {
  const raw = `${RAW}/${name}.png`;
  await p.screenshot({ path: raw });
  execFileSync('magick', [raw, '-resize', `${width}x`, '-colors', '128', '-strip', `PNG8:${to}`]);
  console.log(name, statSync(to).size);
}

test('make the README screenshots', async ({ browser }) => {
  test.setTimeout(300_000);
  // ---- 1. draw the note on a wide screen ----
  const D = await device(browser, { width: 1366, height: 1024 }, { 'jw-palette': JSON.stringify(SIDE), 'jw-colours': 'warm', 'jw-bar': 'float' });
  const p = D.page;
  await openNote(p);
  const cdp = await D.ctx.newCDPSession(p);
  const tf = async () => { const d = await jw(p, 'window.__jw.ink()'); return { s: d.s as number, ox: d.ox as number, oy: d.oy as number }; };
  const T = await tf();
  const scr = ([x, y]: Pt): Pt => [x * T.s + T.ox, y * T.s + T.oy];
  const stroke = async (pts: Pt[]) => {
    const q = pts.map(scr);
    await p.mouse.move(...q[0]); await p.mouse.down();
    for (const a of q.slice(1)) await p.mouse.move(a[0], a[1]);
    await p.mouse.up();
  };
  const pen = (name: RegExp) => p.locator('.toolbar .pen').and(p.getByRole('button', { name })).first().click();
  void cdp;

  // title in blue, underlined in red
  await pen(/^Blue pen/);
  let x = 48;
  for (const w of ['Modal', 'analysis']) { const r = word(w, x, 70, 11); for (const s of r.strokes) await stroke(s); x = r.end + 14; }
  await pen(/^Red pen/);
  await stroke(wavy([44, 80], [380, 82]));
  // handwriting lines on every second ruled line
  await pen(/^Black pen/);
  for (let l = 0; l < TEXT.length; l++) {
    let cx = 48; const base = 120 + l * 24;
    for (const w of TEXT[l].split(' ')) {
      const r = word(w, cx, base); for (const s of r.strokes) await stroke(s); cx = r.end + 5;
    }
  }
  // highlighter over one line
  await p.getByRole('button', { name: /highlighter/i }).first().click();
  await stroke(wavy([44, 168], [430, 168], 0.6));
  await pen(/^Black pen/);

  // diagram: a rectangle (the mass), an arrow (the force) and a circle (a node)
  const shape = async (name: string, a: Pt, b: Pt) => {
    const btn = p.getByRole('button', { name: 'Shapes' });
    await btn.click();
    if (!(await p.locator('.menu').count())) await btn.click();
    await p.locator('.menu').getByRole('button', { name }).click();
    await p.mouse.move(...scr(a)); await p.mouse.down(); await p.mouse.move(...scr(b), { steps: 6 }); await p.mouse.up();
  };
  await pen(/^Red pen/);
  await shape('Rectangle', [70, 300], [170, 360]);
  await shape('Arrow', [20, 330], [68, 330]);
  await pen(/^Blue pen/);
  await shape('Ellipse', [250, 330], [271, 351]);
  await shape('Line', [172, 330], [220, 330]);
  // two more labels next to the shapes
  await pen(/^Black pen/);
  for (const [w, wx, wy] of [['mass', 100, 384], ['node', 236, 384]] as [string, number, number][]) for (const s of word(w, wx, wy).strokes) await stroke(s);

  // the plot, as an image from the More menu
  await p.getByRole('button', { name: 'More' }).click();
  const chooser = p.waitForEvent('filechooser');
  await p.getByRole('button', { name: 'Insert image' }).click();
  await (await chooser).setFiles({ name: 'plot.png', mimeType: 'image/png', buffer: Buffer.from(await plotPng(p), 'base64') });
  await expect.poll(async () => (await jw(p, 'window.__jw.ink().images'))).toBe(1);
  await p.screenshot({ path: `${RAW}/after-image.png` });
  await expect.poll(() => jw(p, 'window.__jw.ink().selected')).toBe(1);
  // scale it down (drag the corner towards the opposite one), then move it to the right of the diagram
  let hd = await jw(p, 'window.__jw.ink().handles()') as Pt[];
  const wantW = 210 * T.s, k = wantW / (hd[2][0] - hd[0][0]);
  await p.mouse.move(...hd[2]); await p.mouse.down();
  await p.mouse.move(hd[0][0] + (hd[2][0] - hd[0][0]) * k, hd[0][1] + (hd[2][1] - hd[0][1]) * k, { steps: 8 }); await p.mouse.up();
  hd = await jw(p, 'window.__jw.ink().handles()') as Pt[];
  const cx = (hd[0][0] + hd[2][0]) / 2, cy = (hd[0][1] + hd[2][1]) / 2;
  const [tx, ty] = scr([430, 345]);
  await p.mouse.move(cx, cy); await p.mouse.down(); await p.mouse.move(tx, ty, { steps: 8 }); await p.mouse.up();
  await pen(/^Black pen/);
  await expect.poll(async () => (await jw(p, 'window.__jw.status()'))).toMatch(/synced/);

  // pinned area: the diagram, shown in a floating window at the top right
  await p.getByRole('button', { name: 'More' }).click();
  await p.getByRole('button', { name: 'Pin area' }).click();
  await p.mouse.move(...scr([40, 285])); await p.mouse.down(); await p.mouse.move(...scr([300, 400]), { steps: 6 }); await p.mouse.up();
  await expect(p.getByTestId('pin')).toHaveCount(1);
  await p.waitForTimeout(500);
  const pb = (await p.getByTestId('pin').boundingBox())!;
  await p.screenshot({ path: `${RAW}/pin-before-move.png` });
  const [px, py] = scr([575, 120]);
  await p.mouse.move(pb.x + pb.width / 2, pb.y + pb.height / 2); await p.mouse.down();
  await p.mouse.move(px - pb.width / 2 - 10, py + pb.height / 2, { steps: 8 }); await p.mouse.up();
  await p.mouse.move(700, 1010);   // park the pointer away from buttons (no hover labels)
  await p.waitForTimeout(1200);
  await shoot(p, 'note-light', 700, `${RAW}/half-light.png`);
  // the same note in Dark (the look is a device setting; the reload applies it)
  await p.evaluate(() => localStorage.setItem('jw-colours', 'dark'));
  await p.reload();
  await expect.poll(() => jw(p, 'window.__jw.ink().pages')).toBeGreaterThan(0);
  await expect(p.getByTestId('pin')).toHaveCount(1);
  await p.mouse.move(700, 1010);
  await p.waitForTimeout(1200);
  await shoot(p, 'note-dark', 700, `${RAW}/half-dark.png`);
  await D.ctx.close();
  // side by side, a small white gap between
  execFileSync('magick', [`${RAW}/half-light.png`, '-background', 'white', '-gravity', 'east', '-splice', '20x0', `${RAW}/half-dark.png`, '+append', '+dither', '-colors', '256', '-strip', `PNG8:${OUT}/note-light-dark.png`]);
  console.log('note-light-dark', statSync(`${OUT}/note-light-dark.png`).size);

  // ---- notes list with the Settings panel open ----
  const L = await device(browser, { width: 1366, height: 1024 }, { 'jw-colours': 'warm', 'jw-bar': 'float' }, true);
  await L.page.goto(BASE);
  await expect(L.page.locator('li.folder').first()).toBeVisible();
  await L.page.getByRole('button', { name: 'Settings' }).click();
  await expect(L.page.getByTestId('settings-panel')).toBeVisible();
  await L.page.mouse.move(700, 1010);
  await L.page.waitForTimeout(800);
  await shoot(L.page, 'settings', 1000);
  await L.ctx.close();
});

// End-to-end for PDF export: the menu item, the background option, the download on a laptop
// and the iPad paths (share sheet, no navigator.share). A real server on a temp data dir.
import { expect, test, type Browser, type Page } from '@playwright/test';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFArray, PDFDocument, PDFRawStream, decodePDFRawStream } from 'pdf-lib';

const PORT = 20000 + Math.floor(Math.random() * 20000);
const BASE = `http://127.0.0.1:${PORT}/write/`;
const OUT = 'test-results/export';
let dir: string, server: ChildProcess;
let link = '';
const errors: string[] = [];

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'jw-e2e-export-'));
  mkdirSync(OUT, { recursive: true });
  link = execFileSync(process.execPath, ['scripts/key.ts', 'laptop'], { env: { ...process.env, DATA_DIR: dir, PUBLIC_URL: BASE } }).toString().trim();
  server = spawn(process.execPath, ['server/main.ts'], { env: { ...process.env, PORT: String(PORT), DATA_DIR: dir, BASE_PATH: '/write' } });
  await new Promise<void>(res => server.stdout!.on('data', d => { if (String(d).includes('just-write on')) res(); }));
});
test.afterAll(() => { server?.kill(); rmSync(dir, { recursive: true, force: true }); });

async function open(browser: Browser, opts: { touch?: boolean; init?: () => void } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 1024 }, acceptDownloads: true, hasTouch: !!opts.touch });
  await ctx.addInitScript(() => { if (!localStorage.getItem('jw-finger')) localStorage.setItem('jw-finger', 'off'); });   // fingers scroll here
  // an iPad reports 5 touch points; Chromium's touch emulation reports 1
  if (opts.touch) await ctx.addInitScript(() => Object.defineProperty(Navigator.prototype, 'maxTouchPoints', { configurable: true, get: () => 5 }));
  if (opts.init) await ctx.addInitScript(opts.init);
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(link);
  await expect(page.getByTestId('status')).toHaveClass(/synced/);
  return { ctx, page };
}

async function stroke(p: Page, pts: [number, number][]) {
  await p.mouse.move(...pts[0]); await p.mouse.down();
  for (const q of pts.slice(1)) await p.mouse.move(...q, { steps: 4 });
  await p.mouse.up();
}

let noteHash = '';

test('exports a note as a PDF download, with the stored colours even in Dark', async ({ browser }) => {
  const { ctx, page: p } = await open(browser, { init: () => localStorage.setItem('jw-colours', 'dark') });
  await p.getByRole('button', { name: '+ New note' }).click();
  await expect(p).toHaveURL(/#n=/);
  noteHash = new URL(p.url()).hash;
  await p.getByRole('button', { name: 'More' }).click();
  await p.getByTestId('title').click();
  await p.getByRole('textbox').fill('Export: test');
  await p.getByRole('button', { name: 'OK', exact: true }).click();
  await p.getByRole('button', { name: 'More' }).click();
  await p.getByRole('button', { name: 'Page style…' }).click();
  await p.getByRole('button', { name: 'Lined' }).click();
  await p.getByTestId('status').click();   // closes the menu

  await stroke(p, [[200, 200], [260, 240], [320, 200], [380, 240], [440, 200]]);
  await p.getByRole('button', { name: 'Blue pen' }).click();
  await stroke(p, [[200, 300], [300, 340], [400, 300]]);
  await p.getByRole('button', { name: 'Highlighter' }).click();
  await stroke(p, [[190, 205], [450, 220]]);
  await p.getByRole('button', { name: 'Red pen' }).click();
  await stroke(p, [[500, 400], [500, 401]]);   // a dot
  await expect.poll(() => p.evaluate('window.__jw.visibleIds().length')).toBe(4);
  await p.screenshot({ path: `${OUT}/screen.png` });

  await p.getByRole('button', { name: 'More' }).click();
  await p.getByRole('button', { name: 'Export PDF' }).click();
  await expect(p.getByRole('checkbox', { name: 'With background' })).toBeChecked();
  const dl = p.waitForEvent('download');
  await p.getByRole('button', { name: 'Export', exact: true }).click();
  const d = await dl;
  expect(d.suggestedFilename()).toBe('Export- test.pdf');
  await d.saveAs(`${OUT}/note.pdf`);
  const doc = await PDFDocument.load(readFileSync(`${OUT}/note.pdf`));
  expect(doc.getPageCount()).toBe(1);
  expect([doc.getPage(0).getWidth(), doc.getPage(0).getHeight()]).toEqual([595, 842]);
  const c = doc.getPage(0).node.Contents()!;
  const content = (c instanceof PDFArray ? c.asArray().map(r => doc.context.lookup(r)) : [c])
    .map(st => new TextDecoder().decode(decodePDFRawStream(st as PDFRawStream).decode())).join('\n');
  expect(content).toMatch(/0\.0666\d* 0\.0666\d* 0\.0666\d* RG/);   // the black pen as stored (#111111)
  expect(content).not.toMatch(/0\.9254/);                             // not the near-white it shows in Dark
  expect(errors).toEqual([]);
  await ctx.close();
});

test('on a touch device without navigator.share it downloads', async ({ browser }) => {
  const { ctx, page: p } = await open(browser, {
    touch: true,
    init: () => { delete (Navigator.prototype as any).share; delete (Navigator.prototype as any).canShare; },
  });
  await p.goto(BASE + noteHash);
  expect(await p.evaluate('navigator.maxTouchPoints > 1 && !("share" in navigator)')).toBe(true);
  await p.getByRole('button', { name: 'More' }).click();
  await expect(p.getByTestId('title')).toHaveText('Export: test');
  await p.getByRole('button', { name: 'Export PDF' }).click();
  const dl = p.waitForEvent('download');
  await p.getByRole('button', { name: 'Export', exact: true }).click();
  expect((await dl).suggestedFilename()).toBe('Export- test.pdf');
  expect(errors).toEqual([]);
  await ctx.close();
});

test('on a touch device with navigator.share it opens the share sheet', async ({ browser }) => {
  const { ctx, page: p } = await open(browser, {
    touch: true,
    init: () => {
      // the first call fails as when the tap has expired; the second one, from a new tap, works
      const w = window as any;
      w.__shared = [];
      Object.defineProperty(Navigator.prototype, 'canShare', { configurable: true, value: (d: any) => !!d?.files?.length });
      Object.defineProperty(Navigator.prototype, 'share', { configurable: true, value: (d: any) => {
        w.__shared.push(d.files.map((f: File) => `${f.name} ${f.type} ${f.size}`));
        return w.__shared.length === 1 ? Promise.reject(new DOMException('no tap', 'NotAllowedError')) : Promise.resolve();
      } });
    },
  });
  await p.goto(BASE + noteHash);
  await p.getByRole('button', { name: 'More' }).click();
  await expect(p.getByTestId('title')).toHaveText('Export: test');
  await p.getByRole('button', { name: 'Export PDF' }).click();
  await p.getByRole('checkbox', { name: 'With background' }).uncheck();
  await p.getByRole('button', { name: 'Export', exact: true }).click();
  await p.getByRole('button', { name: 'Share', exact: true }).click();
  const shared = await p.evaluate('window.__shared') as string[][];
  expect(shared).toHaveLength(2);
  expect(shared[1][0]).toMatch(/^Export- test\.pdf application\/pdf \d+$/);
  expect(errors).toEqual([]);
  await ctx.close();
});

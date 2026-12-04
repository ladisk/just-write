// Asset upload and download over HTTP: device key, sha256 check, type check, size limit.

import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MAX_ASSET, handleAssets, sniff } from '../server/assets.ts';
import { createKey } from '../server/keys.ts';
import { Storage } from '../server/storage.ts';

let dir: string, server: Server, base: string, key: string;
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201ffa1c6c80d0000000049454e44ae426082', 'hex');
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'jw-assets-'));
  key = createKey(dir, 'ipad');
  const store = new Storage(dir);
  store.setMeta('n1', { title: 'One' });
  store.setMeta('n2', { title: 'Two' });
  server = createServer((req, res) => handleAssets(req, res, req.url!, dir, store));
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });

const put = (note: string, h: string, body: Uint8Array, opts: { key?: string; type?: string } = {}) =>
  fetch(`${base}/api/assets/${note}/${h}`, { method: 'PUT', body: body as BodyInit,
    headers: { 'Content-Type': opts.type ?? 'image/png', ...(opts.key !== '' && { Authorization: 'Bearer ' + (opts.key ?? key) }) } });
const get = (note: string, h: string, k = key) => fetch(`${base}/api/assets/${note}/${h}`, { headers: { Authorization: 'Bearer ' + k } });

describe('asset endpoints', () => {
  it('stores an upload under its sha256 and serves it back', async () => {
    const h = sha(PNG);
    expect((await put('n1', h, PNG)).status).toBe(201);
    expect(readFileSync(join(dir, 'notes/n1/assets', h))).toEqual(PNG);
    expect((await put('n1', h, PNG)).status).toBe(204);   // already there
    const r = await get('n1', h);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await r.arrayBuffer())).toEqual(PNG);
  });

  it('needs a valid device key for upload and download', async () => {
    const h = sha(PNG);
    expect((await put('n1', h, PNG, { key: '' })).status).toBe(401);
    expect((await put('n1', h, PNG, { key: 'x'.repeat(43) })).status).toBe(401);
    expect((await get('n1', h, 'nope'.repeat(10))).status).toBe(401);
  });

  it('refuses a body whose sha256 is not its name', async () => {
    const wrong = sha(Buffer.from('other'));
    expect((await put('n1', wrong, PNG)).status).toBe(400);
    expect(existsSync(join(dir, 'notes/n1/assets', wrong))).toBe(false);
  });

  it('checks the content type and the content', async () => {
    const txt = Buffer.from('hello');
    expect((await put('n1', sha(txt), txt, { type: 'text/plain' })).status).toBe(415);
    expect((await put('n1', sha(txt), txt, { type: 'image/png' })).status).toBe(415);   // not a PNG
    expect((await put('n1', sha(PNG), PNG, { type: 'image/jpeg' })).status).toBe(415);  // a PNG sent as JPEG
  });

  it('refuses files over the size limit', async () => {
    const big = Buffer.alloc(MAX_ASSET + 1);
    PNG.copy(big);
    expect((await put('n1', sha(big), big)).status).toBe(413);
  });

  it('refuses unknown notes and bad names; finds an asset of another note', async () => {
    expect((await put('nope', sha(PNG), PNG)).status).toBe(404);
    expect((await put('n1', 'abc', PNG)).status).toBe(404);
    expect((await get('..', sha(PNG))).status).toBe(404);
    expect((await get('n1', sha(Buffer.from('missing')))).status).toBe(404);
    expect((await get('n2', sha(PNG))).status).toBe(200);   // pasted from n1
  });

  it('sniffs the allowed kinds', () => {
    expect(sniff(PNG)).toBe('image/png');
    expect(sniff(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(sniff(Buffer.from('%PDF-1.7'))).toBe('application/pdf');
    expect(sniff(Buffer.from('<svg'))).toBe(null);
  });
});

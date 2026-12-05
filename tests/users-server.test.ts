// The server with two users over real HTTP and WebSockets: the admin listener (and that the public
// port has none of it), pairing, revoke, what each user sees, read and write shares, live relay.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createKey } from '../server/keys.ts';

const PORT = 20000 + Math.floor(Math.random() * 20000), ADMIN = PORT + 1;
const PUB = `http://127.0.0.1:${PORT}`, ADM = `http://127.0.0.1:${ADMIN}`;
let dir: string, proc: ChildProcess, keyA: string, keyB = '', userB = '';
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201ffa1c6c80d0000000049454e44ae426082', 'hex');

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'jw-users-'));
  keyA = createKey(dir, 'ipad');
  proc = spawn(process.execPath, ['server/main.ts'], { env: { ...process.env, PORT: String(PORT), ADMIN_PORT: String(ADMIN), DATA_DIR: dir, BASE_PATH: '/write', ADMIN_URL: 'https://admin.test/admin/' } });
  let out = '';
  await new Promise<void>(res => proc.stdout!.on('data', d => { out += d; if (out.includes('just-write on') && out.includes('admin page on')) res(); }));
});
afterAll(() => { proc.kill(); rmSync(dir, { recursive: true, force: true }); });

const admin = (method: string, path: string, body?: unknown, headers: Record<string, string> = { 'X-JW-Admin': '1' }) =>
  fetch(`${ADM}/admin/api/${path}`, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
const pair = (code: string, name: string, ip = '10.0.0.1') =>
  fetch(`${PUB}/write/api/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip }, body: JSON.stringify({ code, name }) });

function client(key: string) {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/write/api/ws`);
  const inbox: any[] = [], waiters: [(m: any) => boolean, (m: any) => void][] = [];
  ws.on('message', d => {
    const m = JSON.parse(String(d));
    const i = waiters.findIndex(([f]) => f(m));
    if (i >= 0) waiters.splice(i, 1)[0][1](m); else inbox.push(m);
  });
  const next = (f: (m: any) => boolean, ms = 3000) => new Promise<any>((res, rej) => {
    const i = inbox.findIndex(f);
    if (i >= 0) return res(inbox.splice(i, 1)[0]);
    const w: [(m: any) => boolean, (m: any) => void] = [f, res];
    waiters.push(w);
    setTimeout(() => { const j = waiters.indexOf(w); if (j >= 0) { waiters.splice(j, 1); rej(new Error('timeout')); } }, ms);
  });
  /** True if no message matching f arrives within ms. */
  const none = async (f: (m: any) => boolean, ms = 300) => { try { await next(f, ms); return false; } catch { return true; } };
  const opened = new Promise(res => ws.on('open', res));
  const send = async (m: unknown) => { await opened; ws.send(JSON.stringify(m)); };
  const auth = async () => { await send({ t: 'auth', key }); return next(m => m.t === 'auth'); };
  return { ws, next, none, send, auth, inbox };
}
const stroke = { tool: 'pen', color: '#111111', w: 1.6, p: [1, 2, 3, 4] };
const sha = async (b: Buffer) => (await import('node:crypto')).createHash('sha256').update(b).digest('hex');

describe('admin listener', () => {
  const routes = ['/admin/', '/admin', '/admin/api/state', '/admin/api/users', '/admin/api/pair', '/admin/api/devices/ipad', '/admin/api/shares'];

  it('the public port answers 404 for every admin route, with and without the base path', async () => {
    for (const r of routes) for (const p of [r, '/write' + r])
      for (const method of ['GET', 'POST', 'DELETE']) {
        const res = await fetch(PUB + p, { method, headers: { 'Content-Type': 'application/json', 'X-JW-Admin': '1' }, body: method === 'GET' ? undefined : '{}' });
        expect(res.status, `${method} ${p}`).toBe(404);
      }
  });

  it('serves the page and the state on its own port, and shows the Tailscale login', async () => {
    const res = await fetch(`${ADM}/admin/`, { headers: { 'Tailscale-User-Login': 'k@example.com', 'Tailscale-User-Name': 'K' } });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(await res.text()).toContain('Signed in to Tailscale as K (k@example.com)');
    const st = await (await fetch(`${ADM}/admin/api/state`)).json();
    expect(st.users.map((u: any) => u.id)).toEqual(['owner']);
    expect(st.devices.map((d: any) => d.id)).toEqual(['ipad']);
  });

  it('refuses changes without the admin header or a JSON body', async () => {
    expect((await admin('POST', 'users', { name: 'X' }, {})).status).toBe(403);
    expect((await fetch(`${ADM}/admin/api/users`, { method: 'POST', headers: { 'X-JW-Admin': '1', 'Content-Type': 'text/plain' }, body: '{"name":"X"}' })).status).toBe(403);
  });
});

describe('pairing over HTTP', () => {
  it('a code from the admin API gives a working key once; the QR holds the app URL', async () => {
    const r = await (await admin('POST', 'pair', {})).json();
    expect(r.code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    expect(r.url).toBe(`http://localhost:${PORT}/write/#pair=${r.code}`);
    expect(r.svg).toMatch(/^<svg/);
    const res = await pair(r.code.toLowerCase(), 'iPad Safari');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.device).toMatch(/^ipad-safari-/);
    expect(body.user).toEqual({ id: 'owner', name: 'Owner' });
    const c = client(body.deviceKey);
    expect(await c.auth()).toMatchObject({ ok: true, device: body.device, user: { id: 'owner' }, users: 1 });
    expect((await pair(r.code, 'Again')).status).toBe(400);
    const st = await (await fetch(`${ADM}/admin/api/state`)).json();
    expect(st.devices.find((d: any) => d.id === body.device)).toMatchObject({ label: 'iPad Safari', user: 'owner' });
    expect(st.devices.find((d: any) => d.id === body.device).lastSeen).toBeGreaterThan(0);
    // revoke: the open socket closes and the key no longer works
    const closed = new Promise(res => c.ws.on('close', res));
    expect((await admin('DELETE', `devices/${body.device}`)).status).toBe(200);
    await closed;
    expect(await client(body.deviceKey).auth()).toEqual({ t: 'auth', ok: false });
  });

  it('allows 10 attempts per IP in 10 minutes', async () => {
    for (let i = 0; i < 10; i++) expect((await pair('AAAA-AAAA', 'x', '10.9.9.9')).status).toBe(400);
    expect((await pair('AAAA-AAAA', 'x', '10.9.9.9')).status).toBe(429);
    // a client cannot dodge it with its own X-Forwarded-For entry: the proxy's (last) entry counts
    expect((await pair('AAAA-AAAA', 'x', '1.1.1.1, 10.9.9.9')).status).toBe(429);
  });

  it('rename a device', async () => {
    expect((await admin('POST', 'devices/ipad', { label: 'Klemen iPad' })).status).toBe(200);
    expect((await (await fetch(`${ADM}/admin/api/state`)).json()).devices.find((d: any) => d.id === 'ipad').label).toBe('Klemen iPad');
    expect((await admin('POST', 'devices/..%2Fx', { label: 'x' })).status).toBe(404);
  });
});

describe('two users', () => {
  it('a second user pairs a device and sees none of the owner\'s notes or folders', async () => {
    const a = client(keyA);
    await a.auth();
    await a.send({ t: 'meta', note: 'mine1', title: 'Owner note', folder: 'Lectures/VD' });
    await a.send({ t: 'meta', note: 'mine2', title: 'Other', folder: 'Private' });
    await a.send({ t: 'ops', note: 'mine1', ops: [{ id: 'ipad:1', t: 'add', stroke }] });
    await a.next(m => m.t === 'ack');
    userB = (await (await admin('POST', 'users', { name: 'Ana' })).json()).id;
    const r = await (await admin('POST', 'pair', { user: userB })).json();
    const p = await (await pair(r.code, 'Ana laptop', '10.0.0.2')).json();
    expect(p.user).toEqual({ id: userB, name: 'Ana' });
    keyB = p.deviceKey;
    const b = client(keyB);
    expect(await b.auth()).toMatchObject({ ok: true, user: { id: userB, name: 'Ana' }, users: 2 });
    expect((await client(keyB).auth()).user.admin).toBeUndefined();
    expect((await client(keyA).auth()).user.admin).toBe('https://admin.test/admin/');
    await b.send({ t: 'list' });
    expect((await b.next(m => m.t === 'folders')).folders).toEqual([]);
    expect((await b.next(m => m.t === 'notes')).notes).toEqual([]);
    // open, ops, meta and purge of a note that is not hers do nothing
    await b.send({ t: 'open', note: 'mine1', have: {} });
    expect((await b.next(m => m.t === 'ops')).ops).toEqual([]);
    const devB = p.device;
    await b.send({ t: 'ops', note: 'mine1', ops: [{ id: devB + ':1', t: 'add', stroke }] });
    expect(await b.next(m => m.t === 'ack')).toMatchObject({ ids: [], denied: [devB + ':1'] });
    await b.send({ t: 'meta', note: 'mine1', title: 'Hacked' });
    expect(await b.next(m => m.t === 'metaDenied')).toEqual({ t: 'metaDenied', note: 'mine1' });
    await b.send({ t: 'shares', kind: 'note', target: 'mine1' });
    expect(await b.next(m => m.t === 'shares')).toMatchObject({ ok: false });
    // her own note is hers, and the owner does not see it
    await b.send({ t: 'meta', note: 'hers1', title: 'Ana note' });
    expect((await b.next(m => m.t === 'notes')).notes[0]).toMatchObject({ id: 'hers1', owner: userB });
    expect(await a.none(m => m.t === 'notes' && m.notes.some((n: any) => n.id === 'hers1'))).toBe(true);
    // assets: not readable or writable in a note that is not hers
    const h = await sha(PNG);
    const put = (note: string, key: string) => fetch(`${PUB}/write/api/assets/${note}/${h}`, { method: 'PUT', body: PNG, headers: { 'Content-Type': 'image/png', Authorization: 'Bearer ' + key } });
    const get = (note: string, key: string) => fetch(`${PUB}/write/api/assets/${note}/${h}`, { headers: { Authorization: 'Bearer ' + key } });
    expect((await put('mine1', keyA)).status).toBe(201);
    expect((await put('mine1', keyB)).status).toBe(404);
    expect((await get('mine1', keyB)).status).toBe(404);
    // nor through her own note (the lookup in other notes' folders checks access too)
    expect((await get('hers1', keyB)).status).toBe(404);
    expect((await fetch(`${PUB}/write/api/assets/mine1/${h}`, { method: 'HEAD', headers: { Authorization: 'Bearer ' + keyB } })).status).toBe(404);
    a.ws.close(); b.ws.close();
  });

  it('a read share of a folder: B sees the notes, cannot write, gets them gone when it ends', async () => {
    const a = client(keyA), b = client(keyB);
    await a.auth(); await b.auth();
    await a.send({ t: 'shares', kind: 'folder', target: 'Lectures' });
    expect(await a.next(m => m.t === 'shares')).toMatchObject({ users: [{ id: userB, name: 'Ana' }], shares: [] });
    await a.send({ t: 'share', act: 'set', kind: 'folder', target: 'Lectures', user: userB, mode: 'read' });
    expect((await a.next(m => m.t === 'shares')).shares).toEqual([{ user: userB, mode: 'read' }]);
    const got = await b.next(m => m.t === 'notes');
    expect(got.notes.map((n: any) => [n.id, n.access, n.ownerName])).toEqual([['mine1', 'read', 'Owner']]);
    // a note added to the folder later is shared too
    await a.send({ t: 'meta', note: 'mine3', title: 'Later', folder: 'Lectures' });
    expect((await b.next(m => m.t === 'notes')).notes[0]).toMatchObject({ id: 'mine3', access: 'read' });
    // she can open and read it
    await b.send({ t: 'open', note: 'mine1', have: {} });
    expect((await b.next(m => m.t === 'ops')).ops.map((o: any) => o.id)).toEqual(['ipad:1']);
    // a forged op is refused, and the others never get it
    await a.send({ t: 'open', note: 'mine1', have: { ipad: 1 } });
    await a.next(m => m.t === 'ops');
    const devB = (await (await fetch(`${ADM}/admin/api/state`)).json()).devices.find((d: any) => d.user === userB).id;
    await b.send({ t: 'ops', note: 'mine1', ops: [{ id: devB + ':2', t: 'add', stroke }] });
    expect(await b.next(m => m.t === 'ack')).toMatchObject({ ids: [], denied: [devB + ':2'] });
    expect(await a.none(m => m.t === 'ops')).toBe(true);
    // live strokes from a reader are dropped; the owner's go to her
    await b.send({ t: 'live', note: 'mine1', m: { t: 'b', id: devB + ':3', p: [1, 1] } });
    expect(await a.none(m => m.t === 'live')).toBe(true);
    await a.send({ t: 'live', note: 'mine1', m: { t: 'b', id: 'ipad:9', p: [1, 1] } });
    expect((await b.next(m => m.t === 'live')).m.id).toBe('ipad:9');
    // views stay within one user: Follow is between one user's devices
    await a.send({ t: 'live', note: 'mine1', m: { t: 'v', x0: 0, y0: 0, w: 1, h: 1 } });
    expect(await b.none(m => m.t === 'live' && m.m.t === 'v')).toBe(true);
    // asset reads are allowed, writes are not
    const h = await sha(PNG);
    expect((await fetch(`${PUB}/write/api/assets/mine1/${h}`, { headers: { Authorization: 'Bearer ' + keyB } })).status).toBe(200);
    expect((await fetch(`${PUB}/write/api/assets/mine1/${h}`, { method: 'PUT', body: PNG, headers: { 'Content-Type': 'image/png', Authorization: 'Bearer ' + keyB } })).status).toBe(403);
    // moving a note out of the shared folder takes it away from her
    await a.send({ t: 'meta', note: 'mine3', folder: 'Private' });
    expect(await b.next(m => m.t === 'gone')).toEqual({ t: 'gone', notes: ['mine3'] });
    // the share follows a renamed folder
    await a.send({ t: 'folder', act: 'rename', path: 'Lectures', to: 'Courses' });
    expect(await a.next(m => m.t === 'folderAck')).toMatchObject({ ok: true });
    expect((await (await fetch(`${ADM}/admin/api/state`)).json()).shares[0].target).toBe('Courses');
    // the share removed on the admin page: gone
    expect((await admin('DELETE', 'shares', { owner: 'owner', kind: 'folder', target: 'Courses', user: userB })).status).toBe(200);
    expect((await b.next(m => m.t === 'gone')).notes).toEqual(['mine1']);
    await b.send({ t: 'list' });
    expect((await b.next(m => m.t === 'notes' && m.full)).notes.map((n: any) => n.id)).toEqual(['hers1']);
    a.ws.close(); b.ws.close();
  });

  it('a write share of a note: B draws, A gets the ops and the live stroke', async () => {
    const a = client(keyA), b = client(keyB);
    await a.auth(); const ab = await b.auth();
    await a.send({ t: 'share', act: 'set', kind: 'note', target: 'mine2', user: userB, mode: 'write' });
    expect((await b.next(m => m.t === 'notes')).notes[0]).toMatchObject({ id: 'mine2', access: 'write' });
    await a.send({ t: 'open', note: 'mine2', have: {} }); await a.next(m => m.t === 'ops');
    await b.send({ t: 'open', note: 'mine2', have: {} }); await b.next(m => m.t === 'ops');
    await b.send({ t: 'live', note: 'mine2', m: { t: 'b', id: ab.device + ':5', p: [1, 1] } });
    expect((await a.next(m => m.t === 'live')).m.id).toBe(ab.device + ':5');
    await b.send({ t: 'ops', note: 'mine2', ops: [{ id: ab.device + ':5', t: 'add', stroke }] });
    expect(await b.next(m => m.t === 'ack')).toEqual({ t: 'ack', note: 'mine2', ids: [ab.device + ':5'] });
    expect((await a.next(m => m.t === 'ops')).ops.map((o: any) => o.id)).toEqual([ab.device + ':5']);
    // a writer may not rename, move or delete the note
    await b.send({ t: 'meta', note: 'mine2', deleted: true });
    expect(await b.next(m => m.t === 'metaDenied')).toBeTruthy();
    // the owner trashes the note: it is gone for her
    await a.send({ t: 'meta', note: 'mine2', deleted: true });
    expect(await b.next(m => m.t === 'gone')).toEqual({ t: 'gone', notes: ['mine2'] });
    a.ws.close(); b.ws.close();
  });
});

describe('maths solver on the admin page', () => {
  it('sets the server settings (https only) and each user\'s key; the public port changes neither', async () => {
    const pubMath = (key: string, body?: unknown) => fetch(`${PUB}/write/api/math`, body === undefined ? { headers: { Authorization: 'Bearer ' + key } }
      : { method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    expect((await admin('POST', 'math', { baseUrl: 'http://example.test/v1' })).status).toBe(400);
    expect(await (await admin('POST', 'math', { baseUrl: 'https://example.test/v1', model: 'read-m' })).json()).toMatchObject({ baseUrl: 'https://example.test/v1', model: 'read-m' });
    expect((await admin('POST', 'math', { model: 'x' }, {})).status).toBe(403);
    expect((await pubMath(keyA, { step: 'settings', baseUrl: 'https://evil.test/v1' })).status).toBe(403);
    expect(await (await pubMath(keyA)).json()).toMatchObject({ baseUrl: 'https://example.test/v1', model: 'read-m', keySet: false });
    const u = (await (await admin('POST', 'users', { name: 'Bo' })).json()).id;
    expect(await (await admin('POST', 'math/keys/owner', { key: 'sk-admin-secret-7777' })).json()).toEqual({ keySet: true, keyEnd: '7777' });
    expect(await (await admin('POST', `math/keys/${u}`, { key: 'sk-bo-secret-2222' })).json()).toEqual({ keySet: true, keyEnd: '2222' });
    expect((await admin('POST', 'math/keys/nobody', { key: 'x' })).status).toBe(404);
    const html = await (await fetch(`${ADM}/admin/`)).text();
    expect(html).toContain('set, ends in 7777');
    expect(html).toContain('set, ends in 2222');
    expect(html).not.toContain('secret');
    expect(await (await pubMath(keyA)).json()).toMatchObject({ keySet: true, keyEnd: '7777' });
    expect(await (await admin('POST', `math/keys/${u}`, { key: '' })).json()).toEqual({ keySet: false, keyEnd: '' });
    expect(await (await pubMath(keyA)).json()).toMatchObject({ keySet: true, keyEnd: '7777' });
  });
});

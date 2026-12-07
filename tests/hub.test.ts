// The server over a real WebSocket: auth, device-prefix check, open with `have`, room broadcast.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createKey } from '../server/keys.ts';

const PORT = 20000 + Math.floor(Math.random() * 20000);
let dir: string, proc: ChildProcess, keyA: string, keyB: string, keyC: string, keyG: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'jw-hub-'));
  keyA = createKey(dir, 'ipad'); keyB = createKey(dir, 'laptop'); keyC = createKey(dir, 'phone');
  writeFileSync(join(dir, 'users.json'), JSON.stringify({ users: [{ id: 'u1', name: 'Ana', created: new Date().toISOString() }] }));
  keyG = createKey(dir, 'guest', { user: 'u1' });
  proc = spawn(process.execPath, ['server/main.ts'], { env: { ...process.env, PORT: String(PORT), DATA_DIR: dir, BASE_PATH: '/write' } });
  await new Promise<void>(res => proc.stdout!.on('data', d => { if (String(d).includes('just-write on')) res(); }));
});
afterAll(() => { proc.kill(); rmSync(dir, { recursive: true, force: true }); });

function client(path = '/write/api/ws') {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}${path}`);
  const inbox: any[] = [], waiters: [(m: any) => boolean, (m: any) => void][] = [];
  ws.on('message', d => {
    const m = JSON.parse(String(d));
    const i = waiters.findIndex(([f]) => f(m));
    if (i >= 0) waiters.splice(i, 1)[0][1](m); else inbox.push(m);
  });
  const next = (f: (m: any) => boolean) => new Promise<any>(res => {
    const i = inbox.findIndex(f);
    if (i >= 0) res(inbox.splice(i, 1)[0]); else waiters.push([f, res]);
  });
  const opened = new Promise(res => ws.on('open', res));
  return { ws, next, send: async (m: unknown) => { await opened; ws.send(JSON.stringify(m)); } };
}
const stroke = { tool: 'pen', color: '#111111', w: 1.6, p: [1, 2, 3, 4] };

describe('hub', () => {
  it('closes the connection on a bad key', async () => {
    const c = client();
    await c.send({ t: 'auth', key: 'x'.repeat(43) });
    expect(await c.next(m => m.t === 'auth')).toEqual({ t: 'auth', ok: false });
    await new Promise(res => c.ws.on('close', res));
  });

  it('accepts both the prefixed and the stripped path', async () => {
    const c = client('/api/ws');
    await c.send({ t: 'auth', key: keyA });
    expect(await c.next(m => m.t === 'auth')).toMatchObject({ ok: true, device: 'ipad' });
    c.ws.close();
  });

  it('syncs ops between two devices and rejects foreign ids', async () => {
    const a = client(), b = client();
    await a.send({ t: 'auth', key: keyA });
    await b.send({ t: 'auth', key: keyB });
    expect(await a.next(m => m.t === 'auth')).toMatchObject({ device: 'ipad', next: 0 });
    await b.next(m => m.t === 'auth');
    await a.send({ t: 'meta', note: 'n1', title: 'Lecture' });
    expect((await b.next(m => m.t === 'notes')).notes[0]).toMatchObject({ id: 'n1', title: 'Lecture' });
    await b.send({ t: 'open', note: 'n1', have: {} });
    expect(await b.next(m => m.t === 'ops')).toEqual({ t: 'ops', note: 'n1', ops: [] });
    await a.send({ t: 'ops', note: 'n1', ops: [{ id: 'ipad:1', t: 'add', stroke }, { id: 'laptop:1', t: 'add', stroke }] });
    expect(await a.next(m => m.t === 'ack')).toEqual({ t: 'ack', note: 'n1', ids: ['ipad:1'] });
    expect((await b.next(m => m.t === 'ops')).ops.map((o: any) => o.id)).toEqual(['ipad:1']);
    // live messages go only to others in the room
    await a.send({ t: 'open', note: 'n1', have: { ipad: 1 } });
    expect((await a.next(m => m.t === 'ops')).ops).toEqual([]);
    await a.send({ t: 'live', note: 'n1', m: { t: 'b', id: 'ipad:2', p: [1, 1] } });
    expect((await b.next(m => m.t === 'live')).m).toEqual({ t: 'b', id: 'ipad:2', p: [1, 1] });
    // view and pins messages carry the sender's device; a screen that joins gets the last ones
    const pin = { id: 'p1', x0: 0, y0: 0, x1: 10, y1: 10, x: 0.5, y: 0.1, w: 0.2 };
    await a.send({ t: 'live', note: 'n1', m: { t: 'v', x0: 0, y0: 0, w: 100, h: 50 } });
    await a.send({ t: 'live', note: 'n1', m: { t: 'n', pins: [pin] } });
    expect((await b.next(m => m.t === 'live' && m.m.t === 'v')).m).toMatchObject({ d: 'ipad' });
    expect((await b.next(m => m.t === 'live' && m.m.t === 'n')).m).toEqual({ t: 'n', pins: [pin], d: 'ipad' });
    await b.send({ t: 'open', note: 'n1', have: {} });
    expect((await b.next(m => m.t === 'live' && m.m.t === 'v')).m.d).toBe('ipad');
    expect((await b.next(m => m.t === 'live' && m.m.t === 'n')).m.pins).toEqual([pin]);
    // a reconnecting device learns its highest counter
    const a2 = client();
    await a2.send({ t: 'auth', key: keyA });
    expect(await a2.next(m => m.t === 'auth')).toMatchObject({ next: 1 });
    for (const c of [a, b, a2]) c.ws.close();
  });

  it('deletes a folder with its notes in one request and tells every device; delete forever', async () => {
    const a = client(), b = client();
    await a.send({ t: 'auth', key: keyA }); await b.send({ t: 'auth', key: keyB });
    await a.next(m => m.t === 'auth'); await b.next(m => m.t === 'auth');
    await a.send({ t: 'meta', note: 'f1', folder: 'Del/x' });
    await a.send({ t: 'meta', note: 'f2', folder: 'Del' });
    await b.next(m => m.t === 'notes' && m.notes[0].id === 'f2');
    await a.send({ t: 'folder', act: 'del', path: 'Del' });            // not empty: refused
    expect(await a.next(m => m.t === 'folderAck')).toMatchObject({ ok: false });
    await a.send({ t: 'folder', act: 'del', path: 'Del', all: true });
    expect(await a.next(m => m.t === 'folderAck')).toMatchObject({ ok: true });
    const notes = await b.next(m => m.t === 'notes' && m.notes.length === 2);
    expect(notes.notes.every((n: any) => typeof n.deleted === 'number')).toBe(true);
    expect((await b.next(m => m.t === 'folders' && !m.folders.includes('Del'))).folders).not.toContain('Del/x');
    await a.send({ t: 'purge', note: 'f1' });
    expect(await b.next(m => m.t === 'gone')).toEqual({ t: 'gone', notes: ['f1'] });
    for (const c of [a, b]) c.ws.close();
  });

  it('replays every other device\'s last view (latest last) and pins to a screen that joins; a device that leaves takes them', async () => {
    const a = client(), c = client();
    await a.send({ t: 'auth', key: keyA }); await c.send({ t: 'auth', key: keyC });
    await a.next(m => m.t === 'auth'); await c.next(m => m.t === 'auth');
    const synced = async (x: ReturnType<typeof client>) => { const at = Math.random(); await x.send({ t: 'ping', at }); await x.next(m => m.t === 'pong' && m.at === at); };
    /** Nothing live is waiting for x (after a round trip). */
    const noLive = async (x: ReturnType<typeof client>) => {
      await synced(x);
      let got = false;
      x.next(m => m.t === 'live').then(() => { got = true; });
      await synced(x);
      expect(got).toBe(false);
    };
    const pin = { id: 'p1', x0: 0, y0: 0, x1: 10, y1: 10, x: 0.5, y: 0.1, w: 0.2 };
    for (const x of [a, c]) { await x.send({ t: 'open', note: 'v1', have: {} }); await x.next(m => m.t === 'ops'); }
    await c.send({ t: 'live', note: 'v1', m: { t: 'v', x0: 5, y0: 5, w: 100, h: 50 } }); await synced(c);
    await a.send({ t: 'live', note: 'v1', m: { t: 'v', x0: 0, y0: 0, w: 100, h: 50 } });
    await a.send({ t: 'live', note: 'v1', m: { t: 'n', pins: [pin] } }); await synced(a);
    // the laptop joins: both views, the iPad's (the latest) last, and the iPad's pins
    const b = client();
    await b.send({ t: 'auth', key: keyB }); await b.next(m => m.t === 'auth');
    await b.send({ t: 'open', note: 'v1', have: {} });
    await b.next(m => m.t === 'ops');
    const v1 = await b.next(m => m.t === 'live' && m.m.t === 'v'), v2 = await b.next(m => m.t === 'live' && m.m.t === 'v');
    expect([v1.m.d, v2.m.d]).toEqual(['phone', 'ipad']);
    expect((await b.next(m => m.t === 'live' && m.m.t === 'n')).m).toEqual({ t: 'n', pins: [pin], d: 'ipad' });
    // the iPad leaves the note: a screen that joins now gets only the phone's view
    await a.send({ t: 'close' }); await synced(a);
    await b.send({ t: 'open', note: 'v1', have: {} });
    await b.next(m => m.t === 'ops'); await synced(b);
    expect((await b.next(m => m.t === 'live' && m.m.t === 'v')).m.d).toBe('phone');
    await noLive(b);
    await c.send({ t: 'close' }); await synced(c);
    const d = client();
    await d.send({ t: 'auth', key: keyB }); await d.next(m => m.t === 'auth');
    await d.send({ t: 'open', note: 'v1', have: {} }); await d.next(m => m.t === 'ops');
    await noLive(d);
    for (const x of [a, b, c, d]) x.ws.close();
  });

  it('lists the user\'s other screens and lets one show a note on another', async () => {
    const a = client(), b = client(), g = client(), c = client();
    for (const [x, k] of [[a, keyA], [b, keyB], [g, keyG], [c, keyC]] as const) { await x.send({ t: 'auth', key: k }); await x.next(m => m.t === 'auth'); }
    await a.send({ t: 'meta', note: 'sc1', title: 'Screens one' });
    await a.send({ t: 'open', note: 'sc1', have: {} }); await a.next(m => m.t === 'ops');
    await a.send({ t: 'live', note: 'sc1', m: { t: 'v', x0: 0, y0: 0, w: 100, h: 50 } });
    await g.send({ t: 'meta', note: 'sc2', title: 'Ana only' });
    await g.send({ t: 'open', note: 'sc2', have: {} }); await g.next(m => m.t === 'ops');
    // the laptop: the iPad (note, moved) and the phone (list); not itself, not the guest
    await b.send({ t: 'devices' });
    expect((await b.next(m => m.t === 'devices')).list).toEqual([{ device: 'ipad', note: 'sc1', title: 'Screens one' }, { device: 'phone', note: null }]);
    // show: only to a device of the same user, and only a note the user may read; always answered
    const shown = async (m: object) => { await b.send({ t: 'show', ...m }); return b.next(x => x.t === 'shown'); };
    expect(await shown({ device: 'guest', note: 'sc1' })).toEqual({ t: 'shown', ok: false, reason: 'device' });   // another user's screen
    expect(await shown({ device: 'phone', note: 'sc2' })).toEqual({ t: 'shown', ok: false, reason: 'note' });    // a note b may not read
    expect(await shown({ device: 'phone', note: 'nope' })).toEqual({ t: 'shown', ok: false, reason: 'note' });   // not on the server yet
    expect(await shown({ device: 'phone', note: '../x' })).toEqual({ t: 'shown', ok: false, reason: 'note' });
    expect(await shown({ device: 'tablet', note: 'sc1' })).toEqual({ t: 'shown', ok: false, reason: 'device' }); // not connected
    expect(await shown({ device: 'laptop', note: 'sc1' })).toEqual({ t: 'shown', ok: false, reason: 'device' }); // itself
    expect(await shown({ device: 'phone', note: 'sc1' })).toEqual({ t: 'shown', ok: true });
    expect(await c.next(m => m.t === 'go')).toEqual({ t: 'go', note: 'sc1' });
    // the guest (another user) was not asked, and the earlier refusals reached nobody
    expect(await Promise.race([g.next(m => m.t === 'go'), c.next(m => m.t === 'go'), new Promise(r => setTimeout(r, 150, 'none'))])).toBe('none');
    for (const x of [a, b, g, c]) x.ws.close();
  });

  it('ignores everything before auth', async () => {
    const c = client();
    await c.send({ t: 'list' });
    expect(await c.next(m => m.t === 'auth')).toEqual({ t: 'auth', ok: false });
  });
});

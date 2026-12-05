// Maths solver on the server: reply parsing, settings, the OpenAI-compatible requests and api/math.
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createKey } from '../server/keys.ts';
import { decodeJson, escapeLatexBackslashes, handleMath, keyInfos, readSettings, recognize, saveSettings, setUserKey, solve, userKey } from '../server/math.ts';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'jw-math-')); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A fetch that records the request and answers with `content` (or a whole body and status). */
function fakeFetch(content: string, status = 200, body?: unknown) {
  const calls: { url: string; init: any }[] = [];
  const f = (async (url: string, init: any) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body ?? { choices: [{ finish_reason: 'stop', message: { content } }] }), { status });
  }) as unknown as typeof fetch;
  return { f, calls };
}

describe('reply parsing', () => {
  it('doubles lone backslashes, also before n, t, f, b and r, and keeps JSON escapes', () => {
    expect(escapeLatexBackslashes(String.raw`{"a": "\frac{1}{2} \nu \theta"}`)).toBe(String.raw`{"a": "\\frac{1}{2} \\nu \\theta"}`);
    expect(escapeLatexBackslashes(String.raw`{"a": "\\, \" é"}`)).toBe(String.raw`{"a": "\\, \" é"}`);
  });

  it('takes the last JSON object with the key, after working and in a code fence', () => {
    const text = 'Working: {"x": 1}\nso\n```json\n{"results": [{"input": "1+1", "result": "2"}]}\n```';
    expect(decodeJson(text, 'results')).toEqual({ results: [{ input: '1+1', result: '2' }] });
    expect(decodeJson(String.raw`{"expressions": ["\frac{a}{b}"]}`, 'expressions')).toEqual({ expressions: [String.raw`\frac{a}{b}`] });
    expect(() => decodeJson('no json here', 'results')).toThrow('Could not understand the reply.');
  });
});

describe('settings and keys', () => {
  it('default to OpenRouter; save with mode 600; keep absent fields; https only', () => {
    expect(readSettings(dir)).toMatchObject({ baseUrl: 'https://openrouter.ai/api/v1' });
    saveSettings(dir, { model: 'm1', setReasoningEffort: true });
    expect(statSync(join(dir, 'math.json')).mode & 0o777).toBe(0o600);
    saveSettings(dir, { model: 'm2' });
    expect(readSettings(dir)).toMatchObject({ model: 'm2', setReasoningEffort: true });
    expect(() => saveSettings(dir, { baseUrl: 'file:///etc' })).toThrow();
    expect(() => saveSettings(dir, { baseUrl: 'http://example.test/v1' })).toThrow('https://');
    expect(saveSettings(dir, { baseUrl: 'https://example.test/v1' }).baseUrl).toBe('https://example.test/v1');
  });

  it('keep one key per user, apart from the settings; shown only as their end', () => {
    setUserKey(dir, 'owner', 'sk-or-secret-1234');
    setUserKey(dir, 'u1', 'sk-or-other-5678');
    saveSettings(dir, { model: 'm3' });
    expect(userKey(dir, 'owner')).toBe('sk-or-secret-1234');
    expect(userKey(dir, 'u1')).toBe('sk-or-other-5678');
    expect(statSync(join(dir, 'math.json')).mode & 0o777).toBe(0o600);
    const infos = keyInfos(dir);
    expect(infos).toEqual({ owner: { keySet: true, keyEnd: '1234' }, u1: { keySet: true, keyEnd: '5678' } });
    expect(JSON.stringify(infos)).not.toContain('secret');
    expect(JSON.stringify(readSettings(dir))).not.toContain('secret');
    setUserKey(dir, 'u1', ' ');
    expect(userKey(dir, 'u1')).toBe('');
    expect(userKey(dir, 'owner')).toBe('sk-or-secret-1234');
  });

  it('take an old single apiKey as the owner\'s key, and write the new form on the next save', () => {
    writeFileSync(join(dir, 'math.json'), JSON.stringify({ baseUrl: 'https://x.test/v1', model: 'm', solveModel: '', setReasoningEffort: false, apiKey: 'sk-old-key-4321' }));
    expect(userKey(dir, 'owner')).toBe('sk-old-key-4321');
    expect(userKey(dir, 'u1')).toBe('');
    saveSettings(dir, { model: 'm4' });
    const saved = JSON.parse(readFileSync(join(dir, 'math.json'), 'utf8'));
    expect(saved.apiKey).toBeUndefined();
    expect(saved.keys).toEqual({ owner: 'sk-old-key-4321' });
    expect(saved.baseUrl).toBe('https://x.test/v1');
  });
});

describe('requests', () => {
  const s = { baseUrl: 'https://example.test/v1/', model: 'read-m', solveModel: '', setReasoningEffort: true, apiKey: 'k' };

  it('reading sends the image to the reading model with low effort', async () => {
    const { f, calls } = fakeFetch(String.raw`{"expressions": ["F = m a", " ", "9.81\,\mathrm{m/s^2}"]}`);
    expect(await recognize(s, 'iVBORw0KGgo', f)).toEqual(['F = m a', String.raw`9.81\,\mathrm{m/s^2}`]);
    expect(calls[0].url).toBe('https://example.test/v1/chat/completions');
    expect(calls[0].init.headers.Authorization).toBe('Bearer k');
    const body = JSON.parse(calls[0].init.body);
    expect(body).toMatchObject({ model: 'read-m', reasoning_effort: 'low' });
    expect(body.messages[1].content[1].image_url.url).toBe('data:image/png;base64,iVBORw0KGgo');
  });

  it('solving numbers the expressions, uses the solving model if set, and keeps notes', async () => {
    const { f, calls } = fakeFetch('m = 2 kg ... {"results": [{"input": "x+1=3", "result": "x = 2", "note": " "}, {"input": "y", "result": "", "note": "no value"}]}');
    const r = await solve({ ...s, solveModel: 'solve-m', setReasoningEffort: false }, ['x+1=3', 'y'], f);
    expect(r).toEqual([{ input: 'x+1=3', result: 'x = 2' }, { input: 'y', result: '', note: 'no value' }]);
    const body = JSON.parse(calls[0].init.body);
    expect(body.model).toBe('solve-m');
    expect(body.reasoning_effort).toBeUndefined();
    expect(body.messages[1].content).toBe('1. x+1=3\n2. y');
  });

  it('turns service errors into messages for the user', async () => {
    await expect(recognize(s, 'iVBORw0KGgo', fakeFetch('', 401, { error: { message: 'no' } }).f)).rejects.toThrow('The API key was not accepted.');
    await expect(recognize(s, 'iVBORw0KGgo', fakeFetch('', 200, { choices: [{ finish_reason: 'length', message: { content: 'x' } }] }).f)).rejects.toThrow('cut off');
  });
});

describe('api/math', () => {
  let server: Server, base: string, key: string, other: string;
  const answer = { f: fakeFetch('{"expressions": ["1+1"]}').f };
  beforeEach(async () => {
    key = createKey(dir, 'ipad');
    other = createKey(dir, 'guest', { user: 'u1' });
    answer.f = fakeFetch('{"expressions": ["1+1"]}').f;
    server = createServer((req, res) => { handleMath(req, res, dir, answer.f); });
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/math`;
  });
  afterEach(() => new Promise<void>(r => server.close(() => r())));
  const post = (body: unknown, k = key) => fetch(base, { method: 'POST', headers: { Authorization: 'Bearer ' + k, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const get = (k = key) => fetch(base, { headers: { Authorization: 'Bearer ' + k } });

  it('needs a device key, and an API key of the device\'s user', async () => {
    expect((await post({ step: 'read', png: 'iVBORw0KGgo' }, 'wrong')).status).toBe(401);
    expect((await get('wrong')).status).toBe(401);
    const r = await post({ step: 'read', png: 'iVBORw0KGgo' });
    expect(r.status).toBe(503);
    expect((await r.json()).error).toMatch(/Settings > Maths solver/);
  });

  it('reads a PNG and solves expressions; refuses anything else', async () => {
    setUserKey(dir, 'owner', 'sk');
    expect(await (await post({ step: 'read', png: 'iVBORw0KGgo' })).json()).toEqual({ expressions: ['1+1'] });
    expect((await post({ step: 'read', png: 'R0lGODlh' })).status).toBe(400);
    expect((await post({ step: 'solve', expressions: [' ', 3] })).status).toBe(400);
    answer.f = fakeFetch('{"results": [{"input": "1+1", "result": "2"}]}').f;
    expect(await (await post({ step: 'solve', expressions: ['1+1'] })).json()).toEqual({ results: [{ input: '1+1', result: '2' }] });
  });

  it('cannot change the server settings', async () => {
    saveSettings(dir, { model: 'm1' });
    const r = await post({ step: 'settings', model: 'evil', baseUrl: 'https://evil.test/v1', apiKey: 'x' });
    expect(r.status).toBe(403);
    expect((await r.json()).error).toMatch(/admin page/);
    expect(readSettings(dir)).toMatchObject({ model: 'm1', baseUrl: 'https://openrouter.ai/api/v1' });
    expect(userKey(dir, 'owner')).toBe('');
    expect((await post({ step: 'settings', model: 'evil' }, other)).status).toBe(403);
  });

  it('sets, shows the end of, and clears the key of the device\'s user only', async () => {
    const shown = await (await get()).json();
    expect(shown).toMatchObject({ keySet: false, keyEnd: '', model: 'google/gemini-3.5-flash-lite', baseUrl: 'https://openrouter.ai/api/v1' });
    expect(shown.canEdit).toBeUndefined();
    const set = await (await post({ step: 'key', key: 'sk-or-secret-9876' })).json();
    expect(set).toMatchObject({ keySet: true, keyEnd: '9876' });
    expect(JSON.stringify(set)).not.toContain('secret');
    expect(JSON.stringify(await (await get()).json())).not.toContain('secret');
    expect(userKey(dir, 'owner')).toBe('sk-or-secret-9876');
    expect((await post({ step: 'key' })).status).toBe(400);
    // user B's device: does not see A's key, cannot use it, and its own key does not touch A's
    expect(await (await get(other)).json()).toMatchObject({ keySet: false, keyEnd: '' });
    const r = await post({ step: 'read', png: 'iVBORw0KGgo' }, other);
    expect(r.status).toBe(503);
    expect(await (await post({ step: 'key', key: 'sk-b-1111' }, other)).json()).toMatchObject({ keySet: true, keyEnd: '1111' });
    expect(userKey(dir, 'owner')).toBe('sk-or-secret-9876');
    // each user's solving uses their own key
    const seen = fakeFetch('{"expressions": ["x"]}');
    answer.f = seen.f;
    await post({ step: 'read', png: 'iVBORw0KGgo' }, other);
    await post({ step: 'read', png: 'iVBORw0KGgo' });
    expect(seen.calls.map(c => c.init.headers.Authorization)).toEqual(['Bearer sk-b-1111', 'Bearer sk-or-secret-9876']);
    // clearing
    expect(await (await post({ step: 'key', key: '' })).json()).toMatchObject({ keySet: false });
    expect(userKey(dir, 'owner')).toBe('');
    expect(userKey(dir, 'u1')).toBe('sk-b-1111');
  });

  it('uses an old single key for the owner\'s devices only', async () => {
    writeFileSync(join(dir, 'math.json'), JSON.stringify({ model: 'm', apiKey: 'sk-old-key-4321' }));
    expect(await (await get()).json()).toMatchObject({ keySet: true, keyEnd: '4321' });
    expect(await (await get(other)).json()).toMatchObject({ keySet: false });
    expect((await post({ step: 'read', png: 'iVBORw0KGgo' }, other)).status).toBe(503);
    expect((await post({ step: 'read', png: 'iVBORw0KGgo' })).status).toBe(200);
  });
});

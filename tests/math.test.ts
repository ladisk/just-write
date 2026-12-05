// Maths solver on the server: reply parsing, settings, the OpenAI-compatible requests and api/math.
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createKey } from '../server/keys.ts';
import { decodeJson, escapeLatexBackslashes, handleMath, publicSettings, readSettings, recognize, saveSettings, solve } from '../server/math.ts';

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

describe('settings', () => {
  it('default to OpenRouter without a key; save with mode 600; keep the key when none is given', () => {
    expect(readSettings(dir)).toMatchObject({ baseUrl: 'https://openrouter.ai/api/v1', apiKey: '' });
    saveSettings(dir, { apiKey: 'sk-or-secret-1234', model: 'm1', setReasoningEffort: true });
    expect(statSync(join(dir, 'math.json')).mode & 0o777).toBe(0o600);
    saveSettings(dir, { model: 'm2' });
    expect(readSettings(dir)).toMatchObject({ apiKey: 'sk-or-secret-1234', model: 'm2', setReasoningEffort: true });
    expect(() => saveSettings(dir, { baseUrl: 'file:///etc' })).toThrow();
  });

  it('never show the key to the admin page, only its end', () => {
    const p = publicSettings(saveSettings(dir, { apiKey: 'sk-or-secret-1234' }));
    expect(JSON.stringify(p)).not.toContain('secret');
    expect(p).toMatchObject({ keySet: true, keyEnd: '1234' });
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
  let server: Server, base: string, key: string;
  const answer = { f: fakeFetch('{"expressions": ["1+1"]}').f };
  beforeEach(async () => {
    key = createKey(dir, 'ipad');
    server = createServer((req, res) => { handleMath(req, res, dir, answer.f); });
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/math`;
  });
  afterEach(() => new Promise<void>(r => server.close(() => r())));
  const post = (body: unknown, k = key) => fetch(base, { method: 'POST', headers: { Authorization: 'Bearer ' + k, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  it('needs a device key, and an API key on the server', async () => {
    expect((await post({ step: 'read', png: 'iVBORw0KGgo' }, 'wrong')).status).toBe(401);
    const r = await post({ step: 'read', png: 'iVBORw0KGgo' });
    expect(r.status).toBe(503);
    expect((await r.json()).error).toMatch(/admin page/);
  });

  it('reads a PNG and solves expressions; refuses anything else', async () => {
    saveSettings(dir, { apiKey: 'sk' });
    expect(await (await post({ step: 'read', png: 'iVBORw0KGgo' })).json()).toEqual({ expressions: ['1+1'] });
    expect((await post({ step: 'read', png: 'R0lGODlh' })).status).toBe(400);
    expect((await post({ step: 'solve', expressions: [' ', 3] })).status).toBe(400);
    answer.f = fakeFetch('{"results": [{"input": "1+1", "result": "2"}]}').f;
    expect(await (await post({ step: 'solve', expressions: ['1+1'] })).json()).toEqual({ results: [{ input: '1+1', result: '2' }] });
    expect(readFileSync(join(dir, 'math.json'), 'utf8')).toContain('"apiKey": "sk"');
  });

  it('shows the settings without the key, and lets only the owner\'s devices change them', async () => {
    const get = (k = key) => fetch(base, { headers: { Authorization: 'Bearer ' + k } });
    saveSettings(dir, { apiKey: 'sk-or-secret-9876' });
    const shown = await (await get()).json();
    expect(shown).toMatchObject({ keySet: true, keyEnd: '9876', canEdit: true, model: 'google/gemini-3.5-flash-lite' });
    expect(JSON.stringify(shown)).not.toContain('secret');
    // an empty key keeps the saved one; other fields change
    const r = await (await post({ step: 'settings', model: 'm2', apiKey: ' ', setReasoningEffort: true })).json();
    expect(r).toMatchObject({ model: 'm2', keyEnd: '9876', setReasoningEffort: true });
    expect(readSettings(dir).apiKey).toBe('sk-or-secret-9876');
    expect((await post({ step: 'settings', baseUrl: 'ftp://x' })).status).toBe(400);
    // a device of another user sees them but cannot change them
    const other = createKey(dir, 'guest', { user: 'u1' });
    expect((await (await get(other)).json()).canEdit).toBe(false);
    expect((await post({ step: 'settings', apiKey: 'stolen' }, other)).status).toBe(403);
    expect(readSettings(dir).apiKey).toBe('sk-or-secret-9876');
  });
});

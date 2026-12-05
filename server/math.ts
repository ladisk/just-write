// Maths solver: reads handwritten maths from an image as LaTeX, then solves the checked expressions,
// through any service with an OpenAI-compatible chat completions API (OpenRouter by default).
// The model works the results out itself: nothing is computed in a sandbox, so they should be checked.
//
// POST api/math with the device key as Bearer and a JSON body:
//   {step: "read", png: "<base64>"}        -> {expressions: ["<LaTeX>", ...]}
//   {step: "solve", expressions: [...]}    -> {results: [{input, result, note}]}
//   {step: "key", key: "<API key>"}        -> sets the API key of the device's user ("" clears it);
//                                             answers as GET does
//   any failure                            -> {error: "<message for the user>"} with a 4xx/5xx status
// GET api/math -> {baseUrl, model, solveModel, setReasoningEffort, keySet, keyEnd}: the server settings
// (read only) and whether the device's user has a key, with its last 4 characters.
//
// DATA_DIR/math.json (file mode 600) holds the server settings (service URL, models, reasoning effort),
// changed only on the admin page (admin.ts, reached only inside the tailnet), and one API key per user
// (`keys`, by user id). Any device of a user can set, replace or clear that user's key; a key is never
// sent to a device. Solving uses the key of the device's user. An old single `apiKey` is the owner's.
// The prompts are the ones of the Saber fork (ladisk/saber), so both read alike.

import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { findKey } from './keys.ts';
import { readJsonBody } from './pairing.ts';
import { OWNER } from './users.ts';

/** The settings of the server, the same for all users. */
export interface MathSettings {
  /** The API's base URL, e.g. https://openrouter.ai/api/v1. */
  baseUrl: string;
  /** The model that reads the handwriting. */
  model: string;
  /** The model that solves the checked expressions; empty = `model`. */
  solveModel: string;
  /** Send `reasoning_effort` (low when reading, medium when solving); some services reject it. */
  setReasoningEffort: boolean;
}
/** What a request to the service needs: the server settings and the API key of the user. */
export type Solver = MathSettings & { apiKey: string };

export const DEFAULTS: MathSettings = {
  baseUrl: 'https://openrouter.ai/api/v1', model: 'google/gemini-3.5-flash-lite', solveModel: '', setReasoningEffort: false,
};

/** Largest request body: a selection image of at most 1568 px a side is well below this. */
const MAX_BODY = 8 * 1024 * 1024;
const MAX_EXPRESSIONS = 40, MAX_EXPRESSION = 2000;
const TIMEOUT_MS = 3 * 60_000;

const file = (dataDir: string) => join(dataDir, 'math.json');
const clean = (v: unknown, max = 200) => typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max) : undefined;

/** The whole file: the server settings and the keys by user id (an old `apiKey` as the owner's). */
function readFile(dataDir: string): { settings: MathSettings; keys: Record<string, string> } {
  let o: any = null;
  try { if (existsSync(file(dataDir))) o = JSON.parse(readFileSync(file(dataDir), 'utf8')); } catch { /* defaults */ }
  if (!o || typeof o !== 'object') return { settings: { ...DEFAULTS }, keys: {} };
  const str = (v: unknown, d: string) => typeof v === 'string' ? v.trim() : d;
  const keys: Record<string, string> = {};
  if (o.keys && typeof o.keys === 'object') for (const [u, k] of Object.entries(o.keys)) if (typeof k === 'string' && k) keys[u] = k;
  if (typeof o.apiKey === 'string' && o.apiKey.trim() && !keys[OWNER]) keys[OWNER] = o.apiKey.trim();
  return {
    settings: {
      baseUrl: str(o.baseUrl, DEFAULTS.baseUrl) || DEFAULTS.baseUrl, model: str(o.model, DEFAULTS.model) || DEFAULTS.model,
      solveModel: str(o.solveModel, ''), setReasoningEffort: o.setReasoningEffort === true,
    },
    keys,
  };
}

function writeFile(dataDir: string, settings: MathSettings, keys: Record<string, string>) {
  writeFileSync(file(dataDir) + '.tmp', JSON.stringify({ ...settings, keys }, null, 2) + '\n', { mode: 0o600 });
  renameSync(file(dataDir) + '.tmp', file(dataDir));
}

export const readSettings = (dataDir: string): MathSettings => readFile(dataDir).settings;

/** Saves the server settings (the admin page only); fields that are absent keep their value. */
export function saveSettings(dataDir: string, s: Partial<MathSettings>): MathSettings {
  const { settings: old, keys } = readFile(dataDir);
  const baseUrl = clean(s.baseUrl);
  if (baseUrl && !/^https:\/\/[^\s/]+[^\s]*$/.test(baseUrl)) throw new Error('The service URL must start with https://');
  const next: MathSettings = {
    baseUrl: baseUrl || old.baseUrl,
    model: clean(s.model) || old.model,
    solveModel: clean(s.solveModel) ?? old.solveModel,
    setReasoningEffort: typeof s.setReasoningEffort === 'boolean' ? s.setReasoningEffort : old.setReasoningEffort,
  };
  writeFile(dataDir, next, keys);
  return next;
}

/** The API key of a user, '' if none. */
export const userKey = (dataDir: string, user: string): string => readFile(dataDir).keys[user] ?? '';

/** Sets the API key of a user; an empty one clears it. */
export function setUserKey(dataDir: string, user: string, key: unknown) {
  const { settings, keys } = readFile(dataDir);
  const k = clean(key, 400) ?? '';
  if (k) keys[user] = k; else delete keys[user];
  writeFile(dataDir, settings, keys);
}

/** A key as it may be shown: whether it is set and its last 4 characters. */
export const keyInfo = (key: string) => ({ keySet: !!key, keyEnd: key ? key.slice(-4) : '' });

/** Whether each user has a key, for the admin page (never the keys themselves). */
export function keyInfos(dataDir: string): Record<string, { keySet: boolean; keyEnd: string }> {
  return Object.fromEntries(Object.entries(readFile(dataDir).keys).map(([u, k]) => [u, keyInfo(k)]));
}

export class MathError extends Error {
  status: number;
  constructor(message: string, status = 502) { super(message); this.status = status; }
}

const RECOGNIZE_SYSTEM = String.raw`You transcribe handwritten mathematics from an engineering notes app into LaTeX.
- Return one entry per separate expression, equation or line, in reading order.
- Keep every number, symbol and unit exactly as written. Do not solve, simplify or correct anything.
- Write units upright with a thin space, e.g. 9.81\,\mathrm{m/s^2} or 3\,\mathrm{kN}. Do not use siunitx (\SI, \si, \qty).
- Use only LaTeX that KaTeX can render. Do not wrap entries in $ or \[ \].
- If nothing mathematical is readable, return an empty list.
Reply with only this JSON object, writing every backslash twice as JSON requires (e.g. "9.81\\,\\mathrm{N}"):
{"expressions": ["<LaTeX>", ...]}`;

const SOLVE_SYSTEM = String.raw`You solve handwritten mathematics for an engineering notes app. The input is a numbered list of LaTeX expressions that the user has checked.
- Treat the list as one worksheet in order: a later expression may use quantities defined earlier (e.g. m = 2\,\mathrm{kg}, then F = m \cdot 9.81\,\mathrm{m/s^2}).
- Work carefully: convert units to SI first, do the arithmetic step by step, and check each result before giving it.
- An expression without unknowns is evaluated. An equation (or several equations sharing unknowns) is solved for its unknowns. A definition such as a = 3 just records a value; repeat it as the result.
- Give results with units in a sensible SI unit (e.g. N, kN, m/s, MPa), numbers to 4 significant digits unless the result is exact.
- Results are LaTeX that KaTeX can render: units upright with a thin space (12.5\,\mathrm{m/s}), no siunitx, no $ delimiters. For an evaluated expression give the value only; for a solved equation give the unknowns, e.g. x = 2,\; y = -1.
- If an expression is ambiguous, make the most likely reading and say so in note; if it cannot be solved, say why in note and leave result empty.
You may work through the calculation first. End your reply with only this JSON object and nothing after it, writing every backslash twice as JSON requires (e.g. "\\frac{1}{2}"):
{"results": [{"input": "<the LaTeX input>", "result": "<LaTeX result>", "note": "<short remark or empty>"}]}`;

/**
 * Doubles each lone backslash in `json`, so LaTeX that a model left unescaped still decodes.
 * `\n`, `\t`, `\f`, `\b` and `\r` count as lone: in maths they start commands such as `\nu` or
 * `\frac`, and decoding them as escapes would silently break the LaTeX.
 */
export const escapeLatexBackslashes = (json: string) =>
  json.replace(/\\(?:[\\"/]|u[0-9a-fA-F]{4})|\\/g, m => m.length === 1 ? '\\\\' : m);

/**
 * The last JSON object in `text` that has `key`, ignoring anything around it such as working or a
 * Markdown code fence. Unescaped LaTeX backslashes are tolerated.
 */
export function decodeJson(text: string, key: string): Record<string, unknown> {
  const end = text.lastIndexOf('}');
  for (let start = end < 0 ? -1 : text.lastIndexOf('{', end); start >= 0; start = start === 0 ? -1 : text.lastIndexOf('{', start - 1)) {
    try {
      const o = JSON.parse(escapeLatexBackslashes(text.slice(start, end + 1)));
      if (o && typeof o === 'object' && !Array.isArray(o) && key in o) return o;
    } catch { /* try an earlier brace */ }
  }
  throw new MathError('Could not understand the reply.');
}

type Fetch = typeof fetch;
type Message = { role: string; content: unknown };

/** Sends `messages` to `model` and returns the text of the reply. */
async function complete(s: Solver, model: string, effort: 'low' | 'medium', messages: Message[], f: Fetch): Promise<string> {
  const url = s.baseUrl.replace(/\/+$/, '') + '/chat/completions';
  let r: Response;
  try {
    r = await f(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + s.apiKey },
      body: JSON.stringify({ model, messages, ...(s.setReasoningEffort && { reasoning_effort: effort }) }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    if ((e as Error).name === 'TimeoutError') throw new MathError('The service took too long to reply.', 504);
    throw new MathError(`Could not reach ${s.baseUrl}: ${(e as Error).message}`);
  }
  let json: any;
  try { json = await r.json(); } catch { throw new MathError(`Unexpected reply from the service (HTTP ${r.status}).`); }
  const error = json && typeof json === 'object' ? json.error : null;
  if (!r.ok || !json || typeof json !== 'object' || error) {
    const message = error && typeof error === 'object' ? error.message : error;
    console.warn(`maths solver: HTTP ${r.status}: ${message}`);
    throw new MathError(({
      401: 'The API key was not accepted.',
      402: 'Not enough credit on this API key.',
      404: `Model "${model}" was not found: ${message}`,
      429: 'Too many requests. Try again in a minute.',
    } as Record<number, string>)[r.status] ?? `Service error (HTTP ${r.status}): ${message}`);
  }
  const choice = Array.isArray(json.choices) ? json.choices[0] : null;
  if (!choice || typeof choice !== 'object') throw new MathError('The reply was empty.');
  if (choice.finish_reason === 'length') throw new MathError('The reply was cut off.');
  if (choice.finish_reason === 'content_filter') throw new MathError('The model declined this request.');
  const content = choice.message?.content;
  if (typeof content !== 'string' || !content.trim()) throw new MathError('The reply was empty.');
  return content;
}

/** Transcribes the handwriting in a PNG (base64) to LaTeX, one entry per expression. */
export async function recognize(s: Solver, pngBase64: string, f: Fetch = fetch): Promise<string[]> {
  const reply = await complete(s, s.model, 'low', [
    { role: 'system', content: RECOGNIZE_SYSTEM },
    { role: 'user', content: [
      { type: 'text', text: 'Transcribe the handwritten mathematics to LaTeX.' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,' + pngBase64 } },
    ] },
  ], f);
  const list = decodeJson(reply, 'expressions').expressions;
  if (!Array.isArray(list)) throw new MathError('The reply had no expressions.');
  return list.filter((e): e is string => typeof e === 'string' && !!e.trim()).map(e => e.trim());
}

export interface Solved { input: string; result: string; note?: string }

/** Solves the checked expressions, given as LaTeX. */
export async function solve(s: Solver, expressions: string[], f: Fetch = fetch): Promise<Solved[]> {
  const reply = await complete(s, s.solveModel || s.model, 'medium', [
    { role: 'system', content: SOLVE_SYSTEM },
    { role: 'user', content: expressions.map((e, i) => `${i + 1}. ${e}`).join('\n') },
  ], f);
  const list = decodeJson(reply, 'results').results;
  if (!Array.isArray(list)) throw new MathError('The reply had no results.');
  return list.filter(r => r && typeof r === 'object').map((r: any) => {
    const note = typeof r.note === 'string' && r.note.trim() ? r.note.trim() : undefined;
    return { input: typeof r.input === 'string' ? r.input : '', result: typeof r.result === 'string' ? r.result : '', ...(note && { note }) };
  });
}

const PNG_B64 = /^iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/;

const reply = (res: ServerResponse, code: number, body: unknown) =>
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(body));

/** GET and POST api/math (see the top of this file). */
export async function handleMath(req: IncomingMessage, res: ServerResponse, dataDir: string, f: Fetch = fetch) {
  if (req.method !== 'POST' && req.method !== 'GET') { req.resume(); return reply(res, 405, { error: 'method not allowed' }); }
  const auth = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
  const entry = auth ? findKey(dataDir, auth[1]) : null;
  if (!entry) { req.resume(); return reply(res, 401, { error: 'bad key' }); }
  const user = entry.user ?? OWNER;
  const shown = () => ({ ...readSettings(dataDir), ...keyInfo(userKey(dataDir, user)) });
  if (req.method === 'GET') return reply(res, 200, shown());
  const body = await readJsonBody(req, MAX_BODY);
  if (body?.step === 'key') {
    if (typeof body.key !== 'string') return reply(res, 400, { error: 'bad request' });
    setUserKey(dataDir, user, body.key);
    return reply(res, 200, shown());
  }
  if (body?.step === 'settings') return reply(res, 403, { error: 'The service and the models are changed on the admin page.' });
  const apiKey = userKey(dataDir, user);
  if (!apiKey) return reply(res, 503, { error: 'You have no API key for the maths solver yet. Set your key in Settings > Maths solver.' });
  const s: Solver = { ...readSettings(dataDir), apiKey };
  try {
    if (body?.step === 'read' && typeof body.png === 'string' && PNG_B64.test(body.png))
      return reply(res, 200, { expressions: await recognize(s, body.png, f) });
    if (body?.step === 'solve' && Array.isArray(body.expressions)) {
      const list = body.expressions.filter((e: unknown): e is string => typeof e === 'string' && !!e.trim())
        .map((e: string) => e.trim().slice(0, MAX_EXPRESSION)).slice(0, MAX_EXPRESSIONS);
      if (list.length) return reply(res, 200, { results: await solve(s, list, f) });
    }
    return reply(res, 400, { error: 'bad request' });
  } catch (e) {
    if (e instanceof MathError) return reply(res, e.status, { error: e.message });
    console.error('maths solver failed:', e);
    return reply(res, 500, { error: 'The maths solver failed.' });
  }
}

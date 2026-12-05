// The admin page: devices, pairing codes, users, shares and the maths solver. It is served only by its own
// listener on 127.0.0.1:ADMIN_PORT (main.ts), never by the public one; expose it inside the tailnet with
// `tailscale serve`. Tailscale identity headers, when present, only show who is looking; they are not
// a guard. Every route is under /admin/. Changes need the X-JW-Admin header and a JSON body, so a page
// on another site cannot make them (a browser asks first, and this server never allows it).

import { randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { NAME_RE } from '../shared/ops.ts';
import type { Hub } from './hub.ts';
import { readKeys, revokeKey, setLabel } from './keys.ts';
import { keyInfos, readSettings, saveSettings, setUserKey } from './math.ts';
import { CODE_MS, newCode, readJsonBody } from './pairing.ts';
import { qrSvg } from './qr.ts';
import type { Storage } from './storage.ts';
import { OWNER } from './users.ts';

export interface AdminCtx { dataDir: string; store: Storage; hub: Hub; publicUrl: string }

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const when = (ms: number | null | undefined) => ms ? new Date(ms).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : 'never';

const json = (res: ServerResponse, code: number, body: unknown) =>
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(body));

/** Who is looking, from the Tailscale identity headers (shown only, not trusted). */
function viewer(req: IncomingMessage) {
  const login = req.headers['tailscale-user-login'], name = req.headers['tailscale-user-name'];
  return typeof login === 'string' && login ? { login, name: typeof name === 'string' ? name : '' } : null;
}

export function adminState(c: AdminCtx) {
  const users = c.hub.users;
  const keys = readKeys(c.dataDir);
  const title = (id: string) => c.store.meta(id)?.title ?? id;
  return {
    users: users.list().map(u => ({ ...u, devices: keys.filter(k => (k.user ?? OWNER) === u.id).length })),
    devices: keys.map(k => ({ id: k.name, label: k.label ?? k.name, user: k.user ?? OWNER, userName: users.name(k.user ?? OWNER),
      created: k.created, lastSeen: c.hub.lastSeen(k.name) })),
    shares: users.shares().map(s => ({ ...s, ownerName: users.name(s.owner), userName: users.name(s.user),
      title: s.kind === 'note' ? title(s.target) : s.target })),
  };
}

function page(c: AdminCtx, req: IncomingMessage, nonce: string): string {
  const st = adminState(c), me = viewer(req), multi = st.users.length > 1;
  const ms = readSettings(c.dataDir), mk = keyInfos(c.dataDir);
  const userOpts = st.users.map(u => `<option value="${esc(u.id)}">${esc(u.name)}</option>`).join('');
  const devRows = st.devices.map(d => `<tr data-id="${esc(d.id)}"><td>${esc(d.label)}<div class="sub">${esc(d.id)}</div></td>` +
    (multi ? `<td>${esc(d.userName)}</td>` : '') + `<td>${esc(when(d.lastSeen))}</td><td>${esc(d.created.slice(0, 10))}</td>` +
    `<td class="act"><button data-act="rename-device">Rename</button> <button class="danger" data-act="revoke">Revoke</button></td></tr>`).join('');
  const userRows = st.users.map(u => `<tr data-id="${esc(u.id)}"><td>${esc(u.name)}</td><td>${u.devices}</td>` +
    `<td class="act"><button data-act="rename-user">Rename</button></td></tr>`).join('');
  const keyRows = st.users.map(u => { const k = mk[u.id]; return `<tr data-id="${esc(u.id)}"><td>${esc(u.name)}</td>` +
    `<td data-testid="key-${esc(u.id)}">${k?.keySet ? `set, ends in ${esc(k.keyEnd)}` : 'not set'}</td>` +
    `<td class="act"><input type="password" autocomplete="off" aria-label="API key of ${esc(u.name)}" placeholder="new key"> ` +
    `<button data-act="set-key">Set</button> <button class="danger" data-act="clear-key"${k?.keySet ? '' : ' disabled'}>Clear</button></td></tr>`; }).join('');
  const shareRows = st.shares.map(s => `<tr data-owner="${esc(s.owner)}" data-kind="${esc(s.kind)}" data-target="${esc(s.target)}" data-user="${esc(s.user)}">` +
    `<td>${s.kind === 'folder' ? 'Folder ' : ''}${esc(s.title)}</td><td>${esc(s.ownerName)}</td><td>${esc(s.userName)}</td><td>${s.mode === 'write' ? 'Write' : 'Read'}</td>` +
    `<td class="act"><button class="danger" data-act="unshare">Remove</button></td></tr>`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>just-write admin</title><style nonce="${nonce}">
:root { --line: #d6d9de; --muted: #69707c; --accent: #1a56db; font: 15px -apple-system, system-ui, 'Segoe UI', sans-serif; color: #1d2026; }
body { margin: 0; background: #eef0f3; }
header { display: flex; align-items: center; gap: 12px; padding: 12px 20px; background: #f4f5f7; border-bottom: 1px solid var(--line); }
header h1 { font-size: 19px; margin: 0; } header .me { margin-left: auto; color: var(--muted); font-size: 14px; }
main { max-width: 860px; margin: 0 auto; padding: 16px; }
section { background: #fff; border-radius: 12px; box-shadow: 0 1px 2px #0001; padding: 16px 20px; margin-bottom: 16px; }
h2 { font-size: 17px; margin: 0 0 12px; display: flex; align-items: center; gap: 12px; } h2 .grow { flex: 1; }
table { width: 100%; border-collapse: collapse; } th, td { text-align: left; padding: 8px 6px; border-top: 1px solid var(--line); vertical-align: middle; }
th { font-weight: 600; color: var(--muted); font-size: 13px; border-top: 0; } td.act { text-align: right; white-space: nowrap; }
.sub { color: var(--muted); font-size: 12px; } .empty { color: var(--muted); }
button, select { font: inherit; min-height: 36px; padding: 0 12px; border-radius: 8px; border: 1px solid var(--line); background: #fff; cursor: pointer; }
button.primary { background: var(--accent); color: #fff; border-color: var(--accent); font-weight: 600; }
button.danger { color: #d92d20; }
#pairbox { display: flex; gap: 24px; align-items: center; margin-top: 12px; flex-wrap: wrap; }
#pairbox[hidden] { display: none; }
#code { font: 600 34px ui-monospace, monospace; letter-spacing: 3px; }
#left { color: var(--muted); } #url { font-size: 12px; color: var(--muted); word-break: break-all; max-width: 420px; }
.form { display: grid; gap: 10px; margin-top: 12px; } .form label { display: grid; gap: 4px; font-size: 13px; color: var(--muted); }
.form input:not([type=checkbox]) { font: inherit; color: #1d2026; min-height: 36px; padding: 0 10px; border-radius: 8px; border: 1px solid var(--line); }
.form label.check { display: flex; align-items: center; gap: 8px; }
h2.gap { margin-top: 20px; } td.act input { font: inherit; min-height: 34px; width: 150px; padding: 0 8px; border-radius: 8px; border: 1px solid var(--line); }
</style></head><body>
<header><h1>just-write admin</h1><span class="me" data-testid="viewer">${me ? `Signed in to Tailscale as ${esc(me.name || me.login)} (${esc(me.login)})` : 'Not seen through Tailscale'}</span></header>
<main>
<section><h2>Pair a device<span class="grow"></span>${multi ? `<select id="pairuser" aria-label="User">${userOpts}</select>` : ''}<button class="primary" id="pair">New pairing code</button></h2>
<div class="sub">On the new device, open the app and type the code, or scan the QR code. A code works once, for 10 minutes.</div>
<div id="pairbox" hidden><div id="qr"></div><div><div id="code" data-testid="pair-code"></div><div id="left"></div><div id="url"></div></div></div></section>
<section><h2>Devices</h2>${st.devices.length ? `<table><tr><th>Name</th>${multi ? '<th>User</th>' : ''}<th>Last seen</th><th>Created</th><th></th></tr>${devRows}</table>` : '<p class="empty">No devices yet.</p>'}</section>
<section><h2>Users<span class="grow"></span><button id="adduser">Add user</button></h2><table><tr><th>Name</th><th>Devices</th><th></th></tr>${userRows}</table>
<div class="sub">${multi ? 'Each user sees only their own notes and the notes shared with them.' : 'One user: the app shows no user names and no sharing. Add a user to share notes.'}</div></section>
<section><h2>Maths solver</h2>
<div class="sub">"Solve maths" on a selection sends the handwriting as an image to this service, which reads it as LaTeX and then solves it.
Any service with an OpenAI-compatible API works. The service and the models are the same for everyone and are changed only here.</div>
<form id="math" class="form">
<label>Service URL<input name="baseUrl" value="${esc(ms.baseUrl)}" required></label>
<label>Model for reading<input name="model" value="${esc(ms.model)}" required></label>
<label>Model for solving<input name="solveModel" value="${esc(ms.solveModel)}" placeholder="same as for reading"></label>
<label class="check"><input name="setReasoningEffort" type="checkbox"${ms.setReasoningEffort ? ' checked' : ''}> Set reasoning effort (low for reading, medium for solving; faster with some models)</label>
<div><button class="primary" type="submit">Save</button> <span id="mathsaved" class="sub"></span></div>
</form>
<h2 class="gap">API keys</h2>
<div class="sub">Each user's own key (for OpenRouter: openrouter.ai/keys), used for the solving of all their devices. A user can also set it in the app under Settings &gt; Maths solver. Keys stay on this server; only the last 4 characters are shown.</div>
<table id="mathkeys"><tr><th>User</th><th>API key</th><th></th></tr>${keyRows}</table></section>
${multi ? `<section><h2>Shares</h2>${st.shares.length ? `<table><tr><th>Note or folder</th><th>Owner</th><th>Shared with</th><th>Access</th><th></th></tr>${shareRows}</table>` : '<p class="empty">Nothing is shared. Share a note or a folder from the notes list in the app.</p>'}</section>` : ''}
</main>
<script nonce="${nonce}">
const api = (method, path, body) => fetch('api/' + path, { method, headers: { 'Content-Type': 'application/json', 'X-JW-Admin': '1' },
  body: body ? JSON.stringify(body) : undefined }).then(async r => { if (!r.ok) { alert((await r.json().catch(() => ({}))).error || 'Failed'); throw r; } return r.json(); });
const reload = () => location.reload();
document.getElementById('math').addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.target, body = { baseUrl: f.baseUrl.value, model: f.model.value, solveModel: f.solveModel.value, setReasoningEffort: f.setReasoningEffort.checked };
  await api('POST', 'math', body);
  document.getElementById('mathsaved').textContent = 'Saved';
});
document.addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return;
  const tr = b.closest('tr'), id = tr && tr.dataset.id;
  if (b.id === 'adduser') { const n = prompt('Name of the new user'); if (n) api('POST', 'users', { name: n }).then(reload); }
  else if (b.dataset.act === 'rename-user') { const n = prompt('New name', tr.cells[0].textContent); if (n) api('POST', 'users/' + id, { name: n }).then(reload); }
  else if (b.dataset.act === 'rename-device') { const n = prompt('New name', tr.cells[0].firstChild.textContent); if (n) api('POST', 'devices/' + id, { label: n }).then(reload); }
  else if (b.dataset.act === 'revoke') { if (confirm('Revoke ' + tr.cells[0].firstChild.textContent + '? Its key stops working at once.')) api('DELETE', 'devices/' + id).then(reload); }
  else if (b.dataset.act === 'set-key') { const k = tr.querySelector('input').value; if (k.trim()) api('POST', 'math/keys/' + id, { key: k }).then(reload); }
  else if (b.dataset.act === 'clear-key') { if (confirm('Clear the API key of ' + tr.cells[0].textContent + '?')) api('POST', 'math/keys/' + id, { key: '' }).then(reload); }
  else if (b.dataset.act === 'unshare') { const d = tr.dataset; api('DELETE', 'shares', { owner: d.owner, kind: d.kind, target: d.target, user: d.user }).then(reload); }
  else if (b.id === 'pair') {
    const sel = document.getElementById('pairuser');
    const r = await api('POST', 'pair', { user: sel ? sel.value : 'owner' });
    document.getElementById('pairbox').hidden = false;
    document.getElementById('code').textContent = r.code;
    document.getElementById('qr').innerHTML = r.svg;
    document.getElementById('url').textContent = r.url;
    clearInterval(window.tick);
    const left = document.getElementById('left'), show = () => {
      const s = Math.max(0, Math.round((r.expires - Date.now()) / 1000));
      left.textContent = s ? 'Valid for ' + Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0') : 'Expired';
      if (!s) { clearInterval(window.tick); document.getElementById('qr').style.opacity = .2; }
    };
    show(); window.tick = setInterval(show, 1000);
  }
});
</script></body></html>`;
}

/** Handles a request on the admin listener. */
export async function handleAdmin(req: IncomingMessage, res: ServerResponse, c: AdminCtx) {
  const path = (req.url ?? '/').split('?')[0];
  if (path === '/' || path === '/admin') { res.writeHead(302, { Location: '/admin/' }).end(); return; }
  if (path === '/admin/' && req.method === 'GET') {
    const nonce = randomBytes(16).toString('base64');
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; img-src data:; connect-src 'self'; frame-ancestors 'none'`,
    }).end(page(c, req, nonce));
    return;
  }
  const m = /^\/admin\/api\/(.+)$/.exec(path);
  if (!m) return json(res, 404, { error: 'not found' });
  const route = m[1];
  if (route === 'state' && req.method === 'GET') return json(res, 200, { me: viewer(req), ...adminState(c) });
  // changes: the custom header and a JSON body make a browser on another site ask first (CORS), and it is never allowed
  if (req.headers['x-jw-admin'] !== '1' || !/^application\/json\b/.test(req.headers['content-type'] ?? '')) return json(res, 403, { error: 'forbidden' });
  const body = (await readJsonBody(req)) ?? {};
  const users = c.hub.users;
  let r: RegExpExecArray | null;
  if (route === 'users' && req.method === 'POST') {
    try { return json(res, 200, users.add(body.name)); } catch (e) { return json(res, 400, { error: (e as Error).message }); }
  }
  if ((r = /^users\/([^/]+)$/.exec(route)) && req.method === 'POST')
    return users.rename(r[1], body.name) ? json(res, 200, { ok: true }) : json(res, 400, { error: 'name: 1 to 40 characters' });
  if ((r = /^devices\/([^/]+)$/.exec(route)) && NAME_RE.test(r[1])) {
    if (req.method === 'POST') {
      const label = typeof body.label === 'string' ? body.label.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 40) : '';
      return label && setLabel(c.dataDir, r[1], label) ? json(res, 200, { ok: true }) : json(res, 400, { error: 'no such device, or no name' });
    }
    if (req.method === 'DELETE') {
      if (!revokeKey(c.dataDir, r[1])) return json(res, 404, { error: 'no such device' });
      c.hub.kick(r[1]);
      return json(res, 200, { ok: true });
    }
  }
  if (route === 'pair' && req.method === 'POST') {
    const user = typeof body.user === 'string' && users.get(body.user) ? body.user : OWNER;
    const { code, expires } = newCode(c.dataDir, user);
    const url = c.publicUrl + '#pair=' + code;
    return json(res, 200, { code, expires, ms: CODE_MS, url, svg: qrSvg(url), user });
  }
  if (route === 'math' && req.method === 'POST') {
    try { return json(res, 200, saveSettings(c.dataDir, body)); }
    catch (e) { return json(res, 400, { error: (e as Error).message }); }
  }
  if ((r = /^math\/keys\/([^/]+)$/.exec(route)) && req.method === 'POST') {
    if (!users.get(r[1])) return json(res, 404, { error: 'no such user' });
    if (typeof body.key !== 'string') return json(res, 400, { error: 'key: a string, empty to clear' });
    setUserKey(c.dataDir, r[1], body.key);
    return json(res, 200, keyInfos(c.dataDir)[r[1]] ?? { keySet: false, keyEnd: '' });
  }
  if (route === 'shares' && req.method === 'DELETE') {
    const ok = c.hub.changeShares(() => users.removeShare(body.owner, body.kind, body.target, body.user));
    return ok ? json(res, 200, { ok: true }) : json(res, 404, { error: 'no such share' });
  }
  json(res, 404, { error: 'not found' });
}

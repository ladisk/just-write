// Settings > Maths solver: the API key of "Solve maths" (server/math.ts) for this device's user, kept on
// the server and used by all their devices. The key is never shown, only whether it is set and its last
// 4 characters; typing one replaces it. The service and the models are shown read only: they are the
// same for everyone and changed on the admin page. Loaded on first use; it does not load MathJax.

import { getKey } from './sync.ts';
import { h, modal } from './ui.ts';

interface Shown { baseUrl: string; model: string; solveModel: string; setReasoningEffort: boolean; keySet: boolean; keyEnd: string }

async function call(init?: RequestInit): Promise<Shown> {
  let r: Response;
  try {
    r = await fetch(new URL('api/math', location.href).href, {
      ...init, headers: { Authorization: 'Bearer ' + (getKey() ?? ''), 'Content-Type': 'application/json' },
    });
  } catch { throw new Error('The server cannot be reached. Try again when online.'); }
  const json = await r.json().catch(() => null);
  if (!r.ok) throw new Error(json?.error || `The server answered with HTTP ${r.status}.`);
  return json;
}

const keyHint = (s: Shown) => s.keySet ? `Set, ends in ${s.keyEnd}. Type a new key to replace it.` : 'Not set.';

export async function openMathSettings() {
  await modal(close => {
    const body = h('div', { class: 'mathset', 'data-testid': 'math-settings' }, h('p', {}, 'Loading…'));
    const buttons = h('div', { class: 'modal-buttons' }, h('button', { type: 'button', onclick: () => close(null) }, 'Cancel'));
    (async () => {
      let s: Shown;
      try { s = await call(); } catch (e) { body.replaceChildren(h('p', { class: 'math-err' }, (e as Error).message)); return; }
      const row = (label: string, value: string) => h('div', { class: 'ro' }, h('span', {}, label), h('span', { class: 'val' }, value));
      const apiKey = h('input', { type: 'password', autocomplete: 'off', placeholder: s.keySet ? '••••' + s.keyEnd : 'API key' }) as HTMLInputElement;
      const keyInfo = h('span', { class: 'hint', 'data-testid': 'key-info' }, keyHint(s));
      const msg = h('p', { class: 'math-err' });
      body.replaceChildren(
        h('p', { class: 'hint' }, '"Solve maths" sends the selected handwriting as an image to the service below, with your API key.'),
        h('label', { class: 'field' }, h('span', {}, 'Your API key'), apiKey, keyInfo,
          h('span', { class: 'hint' }, 'Kept on the server for all your devices, never shown again. For OpenRouter: openrouter.ai/keys')),
        h('div', { class: 'ro-head' }, 'Service'),
        row('Service URL', s.baseUrl),
        row('Model for reading', s.model),
        row('Model for solving', s.solveModel || 'same as for reading'),
        row('Reasoning effort', s.setReasoningEffort ? 'set' : 'not set'),
        h('p', { class: 'hint' }, 'Changed on the admin page.'),
        msg);
      const send = async (key: string, b: HTMLElement) => {
        b.setAttribute('disabled', ''); msg.textContent = '';
        try { await call({ method: 'POST', body: JSON.stringify({ step: 'key', key }) }); close(null); }
        catch (e) { msg.textContent = (e as Error).message; b.removeAttribute('disabled'); }
      };
      const save = h('button', { class: 'primary', type: 'button', onclick: () => {
        if (!apiKey.value.trim()) { msg.textContent = 'Type the key first.'; return; }
        send(apiKey.value, save);
      } }, 'Save key');
      const clear = h('button', { type: 'button', onclick: () => send('', clear) }, 'Clear key');
      buttons.replaceChildren(h('button', { type: 'button', onclick: () => close(null) }, 'Cancel'), ...(s.keySet ? [clear] : []), save);
    })();
    return [h('h2', {}, 'Maths solver'), body, buttons];
  });
}

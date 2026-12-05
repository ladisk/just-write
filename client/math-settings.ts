// Settings > Maths solver: the service, models and API key of "Solve maths" (server/math.ts). They are
// kept on the server, shared by all devices; only the owner's devices may change them. The key is
// never shown, only whether it is set and its last 4 characters; typing one replaces it.
// Loaded on first use; it does not load MathJax.

import { getKey } from './sync.ts';
import { h, modal } from './ui.ts';

interface Shown { baseUrl: string; model: string; solveModel: string; setReasoningEffort: boolean; keySet: boolean; keyEnd: string; canEdit: boolean }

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
      const field = (label: string, input: HTMLInputElement, hint?: string) =>
        h('label', { class: 'field' }, h('span', {}, label), input, ...(hint ? [h('span', { class: 'hint' }, hint)] : []));
      const text = (value: string, placeholder = '') => h('input', { type: 'text', value, placeholder, autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false', disabled: !s.canEdit }) as HTMLInputElement;
      const baseUrl = text(s.baseUrl), model = text(s.model), solveModel = text(s.solveModel, 'same as for reading');
      const apiKey = h('input', { type: 'password', autocomplete: 'off', placeholder: s.keySet ? '••••' + s.keyEnd : 'API key', disabled: !s.canEdit }) as HTMLInputElement;
      const effort = h('input', { type: 'checkbox', disabled: !s.canEdit }) as HTMLInputElement;
      effort.checked = s.setReasoningEffort;
      const keyInfo = h('span', { class: 'hint' }, keyHint(s));
      const msg = h('p', { class: 'math-err' });
      body.replaceChildren(
        h('p', { class: 'hint' }, '"Solve maths" sends the selected handwriting as an image to this service. These settings are on the server, the same for all your devices.'),
        field('Service URL', baseUrl, 'Any OpenAI-compatible API. OpenRouter: https://openrouter.ai/api/v1'),
        field('Model for reading', model),
        field('Model for solving', solveModel),
        h('label', { class: 'field' }, h('span', {}, 'API key'), apiKey, keyInfo),
        h('label', { class: 'check' }, effort, 'Set reasoning effort (faster with some models)'),
        ...(s.canEdit ? [] : [h('p', { class: 'hint' }, 'Only the owner\'s devices can change these.')]),
        msg);
      if (!s.canEdit) { buttons.replaceChildren(h('button', { class: 'primary', type: 'button', onclick: () => close(null) }, 'Close')); return; }
      const save = h('button', { class: 'primary', type: 'button', onclick: async () => {
        save.setAttribute('disabled', ''); msg.textContent = '';
        try {
          await call({ method: 'POST', body: JSON.stringify({
            step: 'settings', baseUrl: baseUrl.value, model: model.value, solveModel: solveModel.value,
            setReasoningEffort: effort.checked, ...(apiKey.value.trim() && { apiKey: apiKey.value }),
          }) });
          close(null);
        } catch (e) { msg.textContent = (e as Error).message; save.removeAttribute('disabled'); }
      } }, 'Save');
      buttons.replaceChildren(h('button', { type: 'button', onclick: () => close(null) }, 'Cancel'), save);
    })();
    return [h('h2', {}, 'Maths solver'), body, buttons];
  });
}

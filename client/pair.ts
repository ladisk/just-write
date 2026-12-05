// "Pair this device": shown when the device has no key, when its key was refused, or when the URL
// carries a code (#pair=XXXX-XXXX, from the QR code on the admin page). The code and a device name
// go to POST api/pair, which answers with the device key. A setup link (…#key=…) pasted in the code
// field works too. Loaded only when needed.

import { setKey } from './sync.ts';
import { h } from './ui.ts';

/** A name for this device from the browser, such as "iPad Safari" or "iPad app" (home screen). */
export function deviceName(): string {
  const ua = navigator.userAgent;
  const os = /iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) ? 'iPad' : /iPhone/.test(ua) ? 'iPhone'
    : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac/.test(ua) ? 'Mac' : /Linux|X11/.test(ua) ? 'Linux' : 'Device';
  const app = matchMedia('(display-mode: standalone)').matches || (navigator as any).standalone;
  const br = app ? 'app' : /Edg\//.test(ua) ? 'Edge' : /Firefox\/|FxiOS/.test(ua) ? 'Firefox' : /Chrome\/|CriOS/.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
  return br ? `${os} ${br}` : os;
}

/** A browser tab on an iPhone or iPad, not the app on the home screen (which has its own storage). */
export function iosBrowserTab(ua = navigator.userAgent, touch = navigator.maxTouchPoints, standalone = isStandalone()): boolean {
  const ios = /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && touch > 1);
  return ios && !standalone;
}
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || !!(navigator as any).standalone;

const field = 'width:100%;font-size:18px;padding:10px 12px;box-sizing:border-box;border:1px solid var(--line);background:var(--surface);color:var(--text);border-radius:10px;margin:4px 0 12px;-webkit-user-select:text;user-select:text';

export function pairScreen(root: HTMLElement, opts: { code?: string | null; msg?: string } = {}) {
  const code = h('input', { type: 'text', value: opts.code ?? '', placeholder: 'XXXX-XXXX', autocapitalize: 'characters', autocorrect: 'off',
    spellcheck: 'false', autocomplete: 'off', 'aria-label': 'Pairing code', 'data-testid': 'pair-code',
    style: field + ';font:600 24px ui-monospace,monospace;letter-spacing:2px;text-transform:uppercase' }) as HTMLInputElement;
  const name = h('input', { type: 'text', value: deviceName(), maxlength: 40, 'aria-label': 'Device name', 'data-testid': 'pair-name', style: field }) as HTMLInputElement;
  const status = h('p', { class: 'hint', role: 'status', 'data-testid': 'pair-status' });
  const go = h('button', { type: 'submit', class: 'primary', style: 'min-height:48px;padding:0 24px;font-size:17px;border:0;border-radius:10px;background:var(--accent);color:var(--accent-fg);font-weight:600' }, 'Pair') as HTMLButtonElement;
  const form = h('form', {}, h('label', { class: 'hint' }, 'Pairing code'), code, h('label', { class: 'hint' }, 'Name of this device'), name, go, status);
  form.addEventListener('submit', async e => {
    e.preventDefault();
    // a setup link pasted here (older way): use its key
    const link = /key=([A-Za-z0-9_-]+)/.exec(code.value) || /^([A-Za-z0-9_-]{20,})$/.exec(code.value.trim());
    if (link) { setKey(link[1]); location.hash = ''; location.reload(); return; }
    go.disabled = true;
    status.textContent = 'Pairing…';
    try {
      const res = await fetch(new URL('api/pair', location.href.split('#')[0]), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: code.value, name: name.value }),
      });
      const r = await res.json().catch(() => ({}));
      if (!res.ok || !r.deviceKey) { status.textContent = r.error ?? 'Pairing failed.'; go.disabled = false; return; }
      setKey(r.deviceKey);
      localStorage.setItem('jw-user', JSON.stringify({ ...r.user, n: 1 }));
      location.hash = '';
      location.reload();
    } catch {
      status.textContent = 'No connection to the server. Try again when online.';
      go.disabled = false;
    }
  });
  root.replaceChildren(h('div', { class: 'setup', 'data-testid': 'pair' },
    h('h1', {}, 'Pair this device'),
    h('p', {}, opts.msg ?? 'Type the pairing code from the admin page, or scan its QR code with this device.'),
    ...(iosBrowserTab() ? [h('p', { 'data-testid': 'pair-ios-hint', style: 'font-weight:600' }, 'Using the app on the home screen? Do not pair here: open that app and type the code there. A code works once.')] : []),
    form,
    h('p', { class: 'hint' }, 'On the iPad, the app on the home screen has its own storage: pair it there too. A setup link can be pasted in the code field.')));
  (opts.code ? name : code).focus();
}

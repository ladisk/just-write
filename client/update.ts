// App version and updates. The service worker (sw.js) installs a new version in the background and
// takes over at once (skipWaiting, clients.claim). Then a reload shows the new version: the user
// taps "Reload" after "Check for update", or a small chip that appears when a new version took
// over while the app was open. Nothing reloads by itself, so writing is never cut off.

declare const __APP_VERSION__: string, __BUILD_TIME__: string;
export const VERSION = __APP_VERSION__;
const built = new Date(__BUILD_TIME__);
export const versionText = () => `Version ${VERSION}, built ${isNaN(+built) ? '?' : new Intl.DateTimeFormat(undefined,
  { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(built)}`;

const sw = () => 'serviceWorker' in navigator ? navigator.serviceWorker : undefined;
let reg: ServiceWorkerRegistration | undefined;
/** A new version took over this page (the first install does not count). */
let updated = false;
let waiters: (() => void)[] = [];

export function initUpdates() {
  const c = sw();
  if (!import.meta.env.PROD || !c) return;
  let had = !!c.controller;
  c.register('./sw.js').then(r => { reg = r; }).catch(err => console.warn('service worker:', err));
  c.addEventListener('controllerchange', () => {
    if (!had) { had = true; return; }   // first install: the same version as this page
    updated = true;
    for (const f of waiters.splice(0)) f();
    chipWhenIdle();
  });
  // look for a new version whenever the app comes back to the front
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg?.update().catch(() => {}); });
}

/** Asks the server for a new version; 'ready' once the new version has taken over this page. */
export async function checkForUpdate(): Promise<'ready' | 'none' | 'offline'> {
  if (updated) return 'ready';
  const r = reg ?? await sw()?.getRegistration();
  if (!r) return 'none';
  try { await r.update(); } catch { return 'offline'; }
  if (!r.installing && !r.waiting) return updated ? 'ready' : 'none';
  await new Promise<void>(res => { waiters.push(res); setTimeout(res, 30_000); });
  return updated ? 'ready' : 'none';
}

/** Reloads once the new version has taken over (at once if it has). */
export function reloadWhenReady() {
  if (updated) location.reload(); else waiters.push(() => location.reload());
}

/** The version and a "Check for update" button, for the More menu and the notes list. */
export function versionRow() {
  const label = document.createElement('span');
  label.className = 'version'; label.dataset.testid = 'version'; label.textContent = versionText();
  const b = document.createElement('button');
  b.className = 'check-update';
  b.textContent = updated ? 'Update ready: Reload' : 'Check for update';
  let state: 'idle' | 'busy' | 'ready' = updated ? 'ready' : 'idle';
  b.addEventListener('click', async e => {
    e.stopPropagation();   // keeps the menu open
    if (state === 'ready') { reloadWhenReady(); return; }
    if (state === 'busy') return;
    state = 'busy'; b.textContent = 'Checking…';
    const r = await checkForUpdate();
    state = r === 'ready' ? 'ready' : 'idle';
    b.textContent = r === 'ready' ? 'Update ready: Reload' : r === 'offline' ? 'Offline, try again' : 'Up to date';
  });
  const row = document.createElement('div');
  row.className = 'version-row';
  row.append(label, b);
  return row;
}

// ---------- the "new version" chip ----------

/** Shows the chip once no pointer has been pressed for a second (never in the middle of a stroke). */
function chipWhenIdle() {
  let timer = 0;
  const wait = () => { clearTimeout(timer); timer = window.setTimeout(show, 1000); };
  const press = (e: PointerEvent) => { if (e.type === 'pointerdown' || e.buttons) wait(); };
  // listeners only from now until the chip shows: nothing is added to the pen path before
  const evs = ['pointerdown', 'pointermove', 'pointerup'] as const;
  for (const t of evs) addEventListener(t, press, true);
  function show() {
    for (const t of evs) removeEventListener(t, press, true);
    if (document.querySelector('.update-chip')) return;
    const chip = document.createElement('button');
    chip.className = 'update-chip'; chip.dataset.testid = 'update-chip';
    chip.textContent = 'New version, tap to reload';
    chip.addEventListener('click', () => location.reload());
    document.body.append(chip);
  }
  wait();
}

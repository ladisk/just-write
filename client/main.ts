// App start: device setup from #key=..., then the notes list (#) or a note (#n=<id>).

import './style.css';
import { renderList } from './list.ts';
import { getNote } from './db.ts';
import { getKey, setKey, Sync, type Status } from './sync.ts';
import { h, setDot } from './ui.ts';
import { initUpdates } from './update.ts';
import type { NoteMeta } from '../shared/ops.ts';

const root = document.getElementById('app')!;

// Pinch and double-tap zoom of the page itself would fight the ink view's own gestures.
for (const t of ['gesturestart', 'gesturechange', 'dblclick'])
  document.addEventListener(t, e => e.preventDefault(), { passive: false });
// Stops Safari from scrolling the page. Not on controls: a Pencil tap always moves a little,
// and a cancelled touchmove there would also cancel the tap on the button. Floating windows (pins,
// the palette) set touch-action: none and handle their own drags.
document.addEventListener('touchmove', e => {
  if (!(e.target as Element).closest?.('.scroll, .bar, .menu, button, input, select, .modal-back, .floating')) e.preventDefault();
}, { passive: false });

// The note view (ink, note state, toolbar) is its own chunk: loaded at once when the app opens
// on a note, otherwise prefetched once the list is idle, so opening a note does not wait for it.
let noteView: Promise<typeof import('./note.ts')> | null = null;
const loadNote = () => noteView ??= import('./note.ts');
if (new URLSearchParams(location.hash.slice(1)).get('n')) loadNote();
function prefetchNote() {
  const go = () => { loadNote().catch(() => { noteView = null; }); };
  if ('requestIdleCallback' in window) requestIdleCallback(go, { timeout: 3000 }); else setTimeout(go, 1500);
}

const hash = new URLSearchParams(location.hash.slice(1));
if (hash.get('key')) {
  setKey(hash.get('key')!);
  history.replaceState(null, '', location.pathname + location.search);   // the key must not stay in the URL or history
}

initUpdates();

type View = { ops?: (note: string, ops: any[]) => void; live?: (note: string, m: any) => void;
  status?: (s: Status) => void; meta?: (m: NoteMeta) => void; refresh?: () => void; gone?: (ids: string[]) => void; destroy?: () => void };
let view: View = {};
let renderSeq = 0;

function notSetUp(msg: string) {
  root.replaceChildren(h('div', { class: 'setup' },
    h('h1', {}, 'just-write'), h('p', {}, msg),
    h('p', { class: 'hint' }, 'Open the setup link on this device, or paste it here.'),
    pasteField()));
}

// An app started from the iPad home screen has its own storage, separate from
// Safari's, so the key from a link opened in Safari is not there: paste it.
function pasteField() {
  const input = h('input', { type: 'text', placeholder: 'Setup link', autocapitalize: 'off', autocorrect: 'off',
    style: 'width:100%;font-size:16px;padding:10px;box-sizing:border-box' }) as HTMLInputElement;
  const use = () => {
    const m = /key=([A-Za-z0-9_-]+)/.exec(input.value) || /^([A-Za-z0-9_-]{20,})$/.exec(input.value.trim());
    if (!m) { input.value = ''; input.placeholder = 'Not a setup link'; return; }
    setKey(m[1]);
    location.hash = '';
    location.reload();
  };
  input.addEventListener('change', use);
  return h('div', {}, input,
    h('button', { style: 'margin-top:10px;padding:10px 16px;font-size:16px', onclick: use }, 'Set up'));
}

if (!getKey()) notSetUp('This device is not set up.');
else start();

function start() {
  const sync = new Sync({
    folders() { view.refresh?.(); },
    gone(ids) { view.refresh?.(); view.gone?.(ids); },
    notes(metas) {
      view.refresh?.();
      for (const m of metas) view.meta?.(m);
    },
    ops: (note, ops) => view.ops?.(note, ops),
    live: (note, m) => view.live?.(note, m),
    status(s) {
      view.status?.(s); setDot(document.querySelector('.bar .dot'), s);
      // online again: send images inserted offline (assets.ts is loaded only for this)
      if (s !== 'offline') import('./assets.ts').then(m => m.flushUploads()).catch(() => {});
    },
    badKey() { view.destroy?.(); view = {}; notSetUp('The key of this device was not accepted. Open a new setup link.'); },
  });

  async function route() {
    const seq = ++renderSeq;
    view.destroy?.(); view = {};
    root.replaceChildren();
    document.body.classList.remove('in-note');
    const params = new URLSearchParams(location.hash.slice(1)), note = params.get('n');
    const toFolder = (f: string) => { location.hash = f ? new URLSearchParams({ f }).toString() : ''; };
    if (note) {
      document.body.classList.add('in-note');
      const { renderNote } = await loadNote();
      if (seq !== renderSeq) return;
      const v = await renderNote(root, sync, note, async () => toFolder((await getNote(note))?.folder ?? ''));
      if (seq !== renderSeq) { v.destroy(); return; }
      view = v;
    } else {
      const v = params.get('v');
      view = renderList(root, sync, { folder: params.get('f') ?? '', view: v === 'recent' || v === 'trash' ? v : 'folder' },
        id => { location.hash = 'n=' + id; }, toFolder, to => { location.hash = to ? 'v=' + to : ''; });
      setDot(document.querySelector('.bar .dot'), sync.currentStatus);
      requestAnimationFrame(prefetchNote);   // after the first paint of the list
    }
  }
  addEventListener('hashchange', route);
  route();
  sync.connect();
}

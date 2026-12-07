// App start: device setup from #key=..., or pairing (#pair=<code>, or no key yet), then the notes
// list (#) or a note (#n=<id>).

import './style.css';
import { applyLook } from './look.ts';
import { renderList } from './list.ts';
import { getNote } from './db.ts';
import { getKey, setKey, setReadOnly, Sync, type Status } from './sync.ts';
import { h, menuJustClosed, setDot } from './ui.ts';
import { initUpdates } from './update.ts';
import type { NoteMeta } from '../shared/ops.ts';

applyLook();   // colours and bar shape of this device, before the first paint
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
const pairCode = hash.get('pair');
if (pairCode) history.replaceState(null, '', location.pathname + location.search);

initUpdates();

type View = { ops?: (note: string, ops: any[]) => void; live?: (note: string, m: any) => void;
  status?: (s: Status) => void; meta?: (m: NoteMeta) => void; refresh?: () => void; gone?: (ids: string[]) => void; follow?: () => void; destroy?: () => void };
let view: View = {};
let renderSeq = 0;

/** The pairing screen (its own chunk): no key yet, a refused key, or a code in the URL. */
const pair = (msg?: string) => import('./pair.ts').then(m => m.pairScreen(root, { code: pairCode, msg }));

if (!getKey() || pairCode) pair();
else start();

function start() {
  const sync = new Sync({
    folders() { view.refresh?.(); },
    gone(ids) { view.refresh?.(); view.gone?.(ids); },
    notes(metas) {
      view.refresh?.();
      for (const m of metas) { view.meta?.(m); if (m.id === openId && m.access !== openAccess) route(); }   // its share changed
    },
    ops: (note, ops) => view.ops?.(note, ops),
    live: (note, m) => view.live?.(note, m),
    go: note => followNote(note),   // another screen of this user shows this note
    status(s) {
      view.status?.(s); setDot(document.querySelector('.bar .dot'), s);
      // online again: send images inserted offline (assets.ts is loaded only for this)
      if (s !== 'offline') import('./assets.ts').then(m => m.flushUploads()).catch(() => {});
    },
    badKey() { view.destroy?.(); view = {}; pair('The key of this device was not accepted. Pair it again.'); },
  });

  let openId: string | null = null, openAccess: string | undefined;
  async function route() {
    const seq = ++renderSeq;
    view.destroy?.(); view = {};
    root.replaceChildren();
    document.body.classList.remove('in-note');
    const params = new URLSearchParams(location.hash.slice(1)), note = openId = params.get('n');
    setReadOnly(false);
    const toFolder = (f: string) => { location.hash = f ? new URLSearchParams({ f }).toString() : ''; };
    if (note) {
      document.body.classList.add('in-note');
      const { renderNote } = await loadNote();
      const ro = (openAccess = (await getNote(note))?.access) === 'read';
      if (seq !== renderSeq) return;
      setReadOnly(ro);
      const v = await renderNote(root, sync, note, async () => { const m = await getNote(note); if (m?.access) location.hash = 'v=shared'; else toFolder(m?.folder ?? ''); });
      if (seq !== renderSeq) { v.destroy(); return; }
      view = v;
      // a note shared read-only: no op can be made (nextId), and the toolbar says so
      if (ro) root.querySelector('.toolbar .grow')?.after(h('b', { 'data-testid': 'read-only', style: 'padding:4px 10px;border-radius:9px;background:#fde68a;color:#3a2a00' }, 'Read only'));
    } else {
      const v = params.get('v');
      view = renderList(root, sync, { folder: params.get('f') ?? '', view: v === 'recent' || v === 'trash' || v === 'shared' ? v : 'folder' },
        id => { location.hash = 'n=' + id; }, toFolder, to => { location.hash = to ? 'v=' + to : ''; });
      setDot(document.querySelector('.bar .dot'), sync.currentStatus);
      requestAnimationFrame(prefetchNote);   // after the first paint of the list
    }
  }
  // Open a note and follow the screen that moved last in it; in that note already, Follow goes on.
  const followNote = (note: string) => {
    localStorage.setItem('jw-follow', 'on');
    if (note === openId) view.follow?.();
    else location.hash = 'n=' + note;
  };
  // The status dot: a menu of the user's other screens (screens.ts loads on the first tap).
  document.addEventListener('click', e => {
    const b = (e.target as Element).closest?.('.dotbtn');
    if (!b || menuJustClosed()) return;   // a tap that closes a menu only closes it
    import('./screens.ts').then(m => m.screensMenu(b, sync, openId, followNote));   // opens at once, fills in when the server answers
  });
  addEventListener('hashchange', route);
  route();
  sync.connect();
}

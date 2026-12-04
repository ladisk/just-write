// App start: device setup from #key=..., then the notes list (#) or a note (#n=<id>).

import './style.css';
import { renderList } from './list.ts';
import { renderNote } from './note.ts';
import { getKey, setKey, Sync, type Status } from './sync.ts';
import { h, setDot } from './ui.ts';

const root = document.getElementById('app')!;

// Pinch and double-tap zoom of the page itself would fight the ink view's own gestures.
for (const t of ['gesturestart', 'gesturechange', 'dblclick'])
  document.addEventListener(t, e => e.preventDefault(), { passive: false });
document.addEventListener('touchmove', e => { if (!(e.target as Element).closest?.('.scroll')) e.preventDefault(); }, { passive: false });

const hash = new URLSearchParams(location.hash.slice(1));
if (hash.get('key')) {
  setKey(hash.get('key')!);
  history.replaceState(null, '', location.pathname + location.search);   // the key must not stay in the URL or history
}

if (import.meta.env.PROD && 'serviceWorker' in navigator)
  navigator.serviceWorker.register('./sw.js').catch(err => console.warn('service worker:', err));

type View = { ops?: (note: string, ops: any[]) => void; live?: (note: string, m: any) => void;
  status?: (s: Status) => void; meta?: (id: string, title: string) => void; refresh?: () => void; destroy?: () => void };
let view: View = {};
let renderSeq = 0;

function notSetUp(msg: string) {
  root.replaceChildren(h('div', { class: 'setup' },
    h('h1', {}, 'just-write'), h('p', {}, msg),
    h('p', { class: 'hint' }, 'Make a key on the server with "npm run key -- <device name>" and open the link it prints on this device.')));
}

if (!getKey()) notSetUp('This device is not set up.');
else start();

function start() {
  const sync = new Sync({
    notes(metas) {
      view.refresh?.();
      for (const m of metas) view.meta?.(m.id, m.title);
    },
    ops: (note, ops) => view.ops?.(note, ops),
    live: (note, m) => view.live?.(note, m),
    status(s) { view.status?.(s); setDot(document.querySelector('.bar .dot'), s); },
    badKey() { view.destroy?.(); view = {}; notSetUp('The key of this device was not accepted. Open a new setup link.'); },
  });

  async function route() {
    const seq = ++renderSeq;
    view.destroy?.(); view = {};
    root.replaceChildren();
    document.body.classList.remove('in-note');
    const note = new URLSearchParams(location.hash.slice(1)).get('n');
    if (note) {
      document.body.classList.add('in-note');
      const v = await renderNote(root, sync, note, () => { location.hash = ''; });
      if (seq !== renderSeq) { v.destroy(); return; }
      view = v;
    } else {
      view = renderList(root, sync, id => { location.hash = 'n=' + id; });
      setDot(document.querySelector('.bar .dot'), sync.currentStatus);
    }
  }
  addEventListener('hashchange', route);
  route();
  sync.connect();
}

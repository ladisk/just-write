// Sharing, shown only when there is more than one user: the Share dialog of a note or a folder (pick
// a user and Read or Write, change or remove a share) and the "Shared with me" view, grouped by
// owner. The server keeps the shares and checks every access. Loaded on first use.

import type { NoteMeta } from '../shared/ops.ts';
import type { Sync } from './sync.ts';
import { alertBox, h, modal } from './ui.ts';

type Mode = 'read' | 'write';
interface SharesMsg { users: { id: string; name: string }[]; shares: { user: string; mode: Mode }[]; ok?: boolean }

const CSS = `.share-row { display: flex; align-items: center; gap: 8px; min-height: 48px; border-top: 1px solid var(--line); }
.share-row .who { flex: 1; font-size: 17px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.share-row select, .share-row button { font: inherit; min-height: 40px; border-radius: 10px; border: 1px solid var(--line); background: var(--surface); color: var(--text); padding: 0 10px; }
.share-row select { flex: 1; min-width: 0; }
.seg { display: inline-flex; } .seg button { border-radius: 0; } .seg button:first-child { border-radius: 10px 0 0 10px; }
.seg button:last-child { border-radius: 0 10px 10px 0; border-left: 0; } .seg button[aria-pressed="true"] { background: var(--tint); color: var(--accent); font-weight: 600; }
.share-row button.primary { background: var(--accent); color: var(--accent-fg); border-color: var(--accent); }`;
let styled = false;

/** Read or Write, as two buttons. */
function seg(mode: Mode, set: (m: Mode) => void, label: string) {
  const b = (m: Mode, text: string) => h('button', { type: 'button', 'aria-pressed': String(mode === m), 'aria-label': `${label}: ${text}`,
    onclick: () => { if (m !== mode) { mode = m; for (const x of el.children) x.setAttribute('aria-pressed', String(x === (m === 'read' ? r : w))); set(m); } } }, text);
  const r = b('read', 'Read'), w = b('write', 'Write'), el = h('span', { class: 'seg' }, r, w);
  return el;
}

export async function shareDialog(sync: Sync, kind: string, target: string, title: string) {
  if (!styled) { document.head.append(h('style', {}, CSS)); styled = true; }
  const first: SharesMsg | null = await sync.ask({ t: 'shares', kind, target }, 'shares');
  if (!first) return alertBox('Sharing needs a connection to the server.');
  if (first.ok === false) return alertBox('Only the owner can share this.');
  modal(close => {
    const body = h('div', { 'data-testid': 'shares' });
    const send = async (act: 'set' | 'del', user: string, mode?: Mode) => {
      const r: SharesMsg | null = await sync.ask({ t: 'share', act, kind, target, user, mode }, 'shares');
      if (r) render(r); else alertBox('Sharing needs a connection to the server.');
    };
    const render = (r: SharesMsg) => {
      const name = (id: string) => r.users.find(u => u.id === id)?.name ?? id;
      const free = r.users.filter(u => !r.shares.some(s => s.user === u.id));
      let mode: Mode = 'read';
      const pick = h('select', { 'aria-label': 'User' }, ...free.map(u => h('option', { value: u.id }, u.name))) as HTMLSelectElement;
      const kids: HTMLElement[] = r.shares.map(s => h('div', { class: 'share-row' }, h('span', { class: 'who' }, name(s.user)),
        seg(s.mode, m => send('set', s.user, m), name(s.user)),
        h('button', { type: 'button', 'aria-label': 'Remove share with ' + name(s.user), onclick: () => send('del', s.user) }, 'Remove')));
      if (!r.shares.length) kids.push(h('p', { class: 'hint' }, 'Not shared yet.'));
      if (free.length) kids.push(h('div', { class: 'share-row' }, pick, seg(mode, m => { mode = m; }, 'New share'),
        h('button', { type: 'button', class: 'primary', onclick: () => send('set', pick.value, mode) }, 'Share')));
      body.replaceChildren(...kids);
    };
    render(first);
    return [h('h2', {}, `Share ${kind === 'folder' ? 'folder ' : ''}“${title}”`),
      h('p', { class: 'hint' }, kind === 'folder' ? 'All notes in this folder and below it, also notes added later. ' : '',
        'Read: they can open it. Write: they can draw in it too.'),
      body,
      h('div', { class: 'modal-buttons' }, h('button', { class: 'primary', onclick: () => close(null) }, 'Done'))];
  });
}

/** The "Shared with me" rows: a heading per owner, then that owner's notes, each marked read only or can write. */
export function sharedRows(notes: NoteMeta[], row: (n: NoteMeta) => HTMLElement): HTMLElement[] {
  const by = new Map<string, NoteMeta[]>();
  for (const n of notes) { const k = n.ownerName ?? n.owner ?? ''; by.set(k, [...by.get(k) ?? [], n]); }
  const out: HTMLElement[] = [];
  for (const [owner, list] of [...by].sort((a, b) => a[0].localeCompare(b[0]))) {
    out.push(h('li', { class: 'crumbs', 'data-testid': 'shared-owner' }, h('span', { class: 'crumb here' }, 'From ' + owner)));
    for (const n of list) {
      const li = row(n);
      li.querySelector('.date')?.append(n.access === 'read' ? ' · read only' : ' · can write');
      out.push(li);
    }
  }
  if (!out.length) out.push(h('li', { class: 'empty' }, 'Nothing is shared with you.'));
  return out;
}

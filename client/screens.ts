// The menu of the status dot: the sync state, and the user's other connected screens, each with a
// button to open its note here and one to show this note there. Loaded on the first tap on the dot.

import type { Sync } from './sync.ts';
import { alertBox, h, popMenu } from './ui.ts';

const STATE = { synced: 'Synced', pending: 'Waiting to send', offline: 'Offline' };
const WHY: Record<string, string> = {
  note: "The other screen can't open this note yet: it hasn't reached the server. Try again in a moment.",
  device: 'That screen is no longer connected.',
};

/** Opens at once with the sync state; the other screens fill in when the server answers (not if the menu was closed). */
export function screensMenu(anchor: Element, sync: Sync, here: string | null, open: (note: string) => void) {
  const state = sync.currentStatus;
  const line = (t: string) => h('div', { class: 'menu-head' }, t);
  const body = h('div', { class: 'screens-body' }, line(state === 'offline' ? 'Other screens show while connected.' : 'Looking for other screens…'));
  const menu = popMenu(anchor, [h('div', { class: 'menu-head', 'data-testid': 'screens-state' }, STATE[state]), h('hr'), body], { cls: 'screens' });
  if (state === 'offline') return;
  const show = async (device: string, note: string) => {
    const r = await sync.show(device, note);
    if (!r?.ok) alertBox(r ? WHY[r.reason ?? ''] ?? 'The other screen could not open this note.' : 'No answer from the server.');
  };
  sync.ask({ t: 'devices' }, 'devices', 3000).then(r => {
    if (!menu.isConnected) return;   // closed meanwhile
    const list: { device: string; note: string | null; title?: string }[] = r?.list ?? [];
    body.replaceChildren(...(!r ? [line('No answer from the server.')] : !list.length ? [line('No other screen is connected.')]
      : list.map(d => h('div', { class: 'screen' },
        h('div', { class: 'name' }, d.device),
        h('div', { class: 'what' }, d.note ? d.title || 'Untitled' : 'Notes list'),
        h('div', { class: 'row' },
          h('button', { disabled: !d.note, onclick: () => d.note && open(d.note) }, 'Open here'),
          ...(here ? [h('button', { onclick: () => show(d.device, here) }, 'Show this note there')] : []))))));
  });
}

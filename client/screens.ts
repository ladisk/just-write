// The menu of the status dot: the sync state, and the user's other connected screens, each with a
// button to open its note here and one to show this note there. Loaded on the first tap on the dot.

import type { Sync } from './sync.ts';
import { h, popMenu } from './ui.ts';

const STATE = { synced: 'Synced', pending: 'Waiting to send', offline: 'Offline' };

export async function screensMenu(anchor: Element, sync: Sync, here: string | null, open: (note: string) => void) {
  const state = sync.currentStatus;
  const r = state === 'offline' ? null : await sync.ask({ t: 'devices' }, 'devices');
  const list: { device: string; note: string | null; title?: string }[] = r?.list ?? [];
  const note = (t: string) => h('div', { class: 'menu-head' }, t);
  const rows = !r ? [note('Other screens show while connected.')]
    : !list.length ? [note('No other screen is connected.')]
    : list.map(d => h('div', { class: 'screen' },
      h('div', { class: 'menu-head' }, h('b', {}, d.device), ' · ', d.note ? d.title || 'Untitled' : 'Notes list'),
      h('div', { class: 'row' },
        h('button', { disabled: !d.note, onclick: () => d.note && open(d.note) }, 'Open here'),
        ...(here ? [h('button', { onclick: () => sync.show(d.device, here) }, 'Show this note there')] : []))));
  popMenu(anchor, [h('div', { class: 'menu-head', 'data-testid': 'screens-state' }, STATE[state]), h('hr'), ...rows], { cls: 'screens' });
}

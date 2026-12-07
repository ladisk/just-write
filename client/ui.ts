// Tiny DOM helpers and dialogs for the menus (never used for ink).

type Attrs = Record<string, string | number | boolean | EventListener | undefined>;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...kids: (Node | string)[]) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  el.append(...kids);
  return el;
}

export function modal(build: (close: (v: unknown) => void) => Node[]): Promise<unknown> {
  return new Promise(res => {
    const back = h('div', { class: 'modal-back' });
    // Esc cancels; caught first (window, capture) so a menu under the dialog stays open
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); close(null); } };
    const close = (v: unknown) => { back.remove(); removeEventListener('keydown', esc, true); res(v); };
    addEventListener('keydown', esc, true);
    back.addEventListener('pointerdown', e => { if (e.target === back) close(null); });
    back.append(h('div', { class: 'modal' }, ...build(close)));
    document.body.append(back);
    back.querySelector<HTMLInputElement>('input')?.select();
  });
}

/** Asks for a line of text; null if cancelled. */
export function ask(title: string, value: string, extra?: { label: string; apply: (v: string) => string }): Promise<string | null> {
  return modal(close => {
    const input = h('input', { type: 'text', value, 'aria-label': title, enterkeyhint: 'done' });
    const more = extra && h('button', { type: 'button', class: 'left', onclick: () => {
      input.value = extra.apply(input.value); input.focus(); input.setSelectionRange(input.value.length, input.value.length);
    } }, extra.label);
    const form = h('form', {}, h('h2', {}, title), input,
      h('div', { class: 'modal-buttons' }, ...(more ? [more] : []),
        h('button', { type: 'button', onclick: () => close(null) }, 'Cancel'),
        h('button', { type: 'submit', class: 'primary' }, 'OK')));
    form.addEventListener('submit', e => { e.preventDefault(); close(input.value.trim() || null); });
    return [form];
  }) as Promise<string | null>;
}

/** Asks to pick one of several choices; null if cancelled. */
export function choose(title: string, choices: { label: string; value: string }[]): Promise<string | null> {
  return modal(close => [h('h2', {}, title), h('div', { class: 'choices' },
    ...choices.map(c => h('button', { onclick: () => close(c.value) }, c.label))),
    h('div', { class: 'modal-buttons' }, h('button', { onclick: () => close(null) }, 'Cancel'))]) as Promise<string | null>;
}

export function alertBox(text: string): Promise<void> {
  return modal(close => [h('h2', {}, text), h('div', { class: 'modal-buttons' },
    h('button', { class: 'primary', onclick: () => close(null) }, 'OK'))]).then(() => {});
}

let closedBy: { anchor: Element; t: number } | null = null;
/** True if the last menu was closed just now by a tap on `anchor` (so that tap does not open it again). */
export function menuClosedBy(anchor: Element) { return !!closedBy && closedBy.anchor === anchor && performance.now() - closedBy.t < 800; }
let closedAt = -Infinity;
/** True if a tap just closed a menu (that tap does nothing else on buttons that check this). */
export const menuJustClosed = () => performance.now() - closedAt < 800;

/**
 * A small menu under a button; closes on the next tap outside. Items are buttons, so a Pencil tap
 * works. A tap on a button inside closes it too, unless `stay` (a popover with controls).
 */
export function popMenu(anchor: Element, items: (HTMLElement | null)[], opts: { stay?: boolean; cls?: string } = {}) {
  document.querySelector('.menu')?.remove();
  const r = anchor.getBoundingClientRect();
  const m = h('div', { class: 'menu bar' + (opts.cls ? ' ' + opts.cls : '') }, ...items.filter((x): x is HTMLElement => !!x));
  m.style.top = r.bottom + 6 + 'px';
  const close = () => { m.remove(); document.removeEventListener('pointerdown', off, true); document.removeEventListener('keydown', esc); };
  const esc = (e: KeyboardEvent) => { if (e.key !== 'Escape') return; if (m.isConnected) { e.preventDefault(); close(); } else document.removeEventListener('keydown', esc); };
  const off = (e: Event) => {
    if (!m.isConnected) { document.removeEventListener('pointerdown', off, true); return; }
    if (m.contains(e.target as Node)) return;
    closedBy = anchor.contains(e.target as Node) ? { anchor, t: performance.now() } : null;
    closedAt = performance.now();
    close();
  };
  // a button closes the menu; a switch (role="switch") keeps it open
  if (!opts.stay) m.addEventListener('click', e => { const b = (e.target as Element).closest('button'); if (b && b.getAttribute('role') !== 'switch') close(); });
  setTimeout(() => document.addEventListener('pointerdown', off, true));
  document.addEventListener('keydown', esc);   // Esc closes the menu
  document.body.append(m);
  m.style.left = Math.max(6, Math.min(r.left, innerWidth - m.offsetWidth - 6)) + 'px';
  // near the bottom of the screen (a row of the notes list) the menu opens upwards
  const below = innerHeight - r.bottom - 16, above = r.top - 16;
  if (below < 320 && above > below) { m.style.top = 'auto'; m.style.bottom = innerHeight - r.top + 6 + 'px'; }
  m.style.maxHeight = Math.max(160, below < 320 && above > below ? above : below) + 'px';
  return m;
}

/** Asks yes or no with one checkbox; null if cancelled, else the checkbox state. */
export function optionBox(text: string, option: string, on: boolean, yes: string): Promise<boolean | null> {
  return modal(close => {
    const box = h('input', { type: 'checkbox', checked: on, 'aria-label': option }) as HTMLInputElement;
    return [h('h2', {}, text), h('label', { class: 'check' }, box, option), h('div', { class: 'modal-buttons' },
      h('button', { onclick: () => close(null) }, 'Cancel'),
      h('button', { class: 'primary', onclick: () => close(box.checked) }, yes))];
  }) as Promise<boolean | null>;
}

/** A message with one action button; `act` runs inside the tap on the button. */
export function actionBox(text: string, label: string, act: () => void) {
  modal(close => [h('h2', {}, text), h('div', { class: 'modal-buttons' },
    h('button', { onclick: () => close(null) }, 'Cancel'),
    h('button', { class: 'primary', onclick: () => { close(null); act(); } }, label))]);
}

export function confirmBox(text: string, yes: string): Promise<boolean> {
  return modal(close => [h('h2', {}, text), h('div', { class: 'modal-buttons' },
    h('button', { onclick: () => close(false) }, 'Cancel'),
    h('button', { class: 'danger', onclick: () => close(true) }, yes))]).then(v => v === true);
}

/** The status dot, in a button: a tap opens the menu of the user's other screens (screens.ts, from main.ts). */
export function statusDot() {
  return h('button', { class: 'dotbtn', 'data-testid': 'screens', 'aria-label': 'Screens', title: 'Screens' },
    h('span', { class: 'dot offline', title: 'offline', 'data-testid': 'status' }));
}
export function setDot(el: Element | null, s: string) {
  if (!el) return;
  el.className = 'dot ' + s;
  el.setAttribute('title', s === 'synced' ? 'synced' : s === 'pending' ? 'changes not sent yet' : 'offline');
}

// Line icons, 24 px grid, drawn with currentColor.
const ICONS: Record<string, string> = {
  back: '<path d="M15 5l-7 7 7 7"/>',
  pencil: '<path d="M4 20l4-1 11-11-3-3L5 16z"/><path d="M14 7l3 3"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 010 12h-3"/>',
  redo: '<path d="M15 14l5-5-5-5"/><path d="M20 9H10a6 6 0 000 12h3"/>',
  eraser: '<path d="M8 20h12"/><path d="M4 15l9-9 6 6-8 8H8z"/><path d="M9 10l6 6"/>',
  hl: '<path d="M5 20h14" stroke-width="5" stroke="#facc15" opacity=".9"/><path d="M8 15l7-11 4 3-7 11z"/>',
  follow: '<rect x="3" y="5" width="18" height="12" rx="1.5"/><path d="M8 21h8M12 17v4"/>',
  lasso: '<path d="M12 4c5 0 8 2.2 8 5s-3.6 5-8 5-8-2.2-8-5 3-5 8-5z" stroke-dasharray="3 2.4"/><path d="M7 13c-1 2 0 3.5 2 3.5s2 2.5 0 4"/>',
  line: '<path d="M5 19L19 5"/>',
  arrow: '<path d="M5 19L19 5M11 5h8v8"/>',
  rect: '<rect x="4" y="6" width="16" height="12" rx="1"/>',
  ellipse: '<ellipse cx="12" cy="12" rx="8.5" ry="6.5"/>',
  laser: '<circle cx="17" cy="7" r="3" fill="#ff2a2a" stroke="#ff2a2a"/><path d="M4 20c3-1 5-4 7-7" stroke="#ff2a2a" opacity=".5"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 00-1-1H5a1 1 0 00-1 1v10a1 1 0 001 1h3"/>',
  paste: '<rect x="5" y="5" width="14" height="16" rx="2"/><path d="M9 5V3h6v2M9 11h6M9 15h4"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  more: '<circle cx="5" cy="12" r="1.3" fill="currentColor"/><circle cx="12" cy="12" r="1.3" fill="currentColor"/><circle cx="19" cy="12" r="1.3" fill="currentColor"/>',
  folder: '<path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z"/>',
  move: '<path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z"/><path d="M10 13h6M13 10l3 3-3 3"/>',
  up: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  cut: '<circle cx="6" cy="18" r="2.6"/><circle cx="18" cy="18" r="2.6"/><path d="M8 16.3L17 4M16 16.3L7 4"/>',
  dup: '<rect x="9" y="9" width="11" height="11" rx="2"/><rect x="4" y="4" width="11" height="11" rx="2"/><path d="M14.5 12v5M12 14.5h5"/>',
  mirrorh: '<path d="M12 3v18" stroke-dasharray="2 2"/><path d="M9 7L3 17h6zM15 7l6 10h-6z"/>',
  mirrorv: '<path d="M3 12h18" stroke-dasharray="2 2"/><path d="M7 9L17 3v6zM7 15l10 6v-6z"/>',
  style: '<circle cx="12" cy="12" r="8.5"/><circle cx="8.5" cy="10" r="1.3" fill="currentColor"/><circle cx="12" cy="7.5" r="1.3" fill="currentColor"/><circle cx="15.5" cy="10" r="1.3" fill="currentColor"/><path d="M12 20.5a2.5 2.5 0 010-5h2"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  page: '<rect x="5" y="3" width="14" height="18" rx="1.5"/><path d="M8.5 8h7M8.5 12h7M8.5 16h4"/>',
  pgins: '<rect x="5" y="3" width="14" height="18" rx="1.5"/><path d="M12 9v6M9 12h6"/>',
  lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 018 0v3"/>',
  updown: '<path d="M12 4v16M8 8l4-4 4 4M8 16l4 4 4-4"/>',
  reset: '<path d="M4 12a8 8 0 108-8H8"/><path d="M10 1L7 4l3 3"/><rect x="9" y="9" width="6" height="6" rx="1"/>',
  fit: '<path d="M3 12h18M7 8l-4 4 4 4M17 8l4 4-4 4"/>',
  lined: '<rect x="4" y="3" width="16" height="18" rx="1.5"/><path d="M4 8h16M4 12h16M4 16h16"/>',
  search: '<circle cx="10.5" cy="10.5" r="6"/><path d="M15 15l5 5"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3 2"/>',
  board: '<rect x="3" y="4" width="18" height="13" rx="1.5"/><path d="M8 21l4-4 4 4M7 9c2-2 3 2 5 0s3 2 5 0"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7"/>',
  share: '<circle cx="9" cy="8" r="3"/><path d="M3 20a6 6 0 0112 0M16 5a3 3 0 010 6M18 14a5 5 0 014 6"/>',
  sort: '<path d="M7 4v16M3.5 16.5L7 20l3.5-3.5M13 6h8M13 11h6M13 16h4"/>',
  pdf: '<path d="M6 3h9l4 4v14H6z"/><path d="M14 3v5h5"/><path d="M12 11v6M9 14.5l3 3 3-3"/>',
  pin: '<path d="M9 3h6l-1 6 3 3H7l3-3z"/><path d="M12 12v9"/>',
  expand: '<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/>',
  shrink: '<path d="M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5"/>',
  'tools-hide': '<rect x="3" y="4" width="18" height="7" rx="2"/><path d="M8 20l4-4 4 4"/>',
  'tools-show': '<rect x="3" y="4" width="18" height="7" rx="2" stroke-dasharray="3 3"/><path d="M8 16l4 4 4-4"/>',
  math: '<path d="M2.5 13H5l3 7 4.5-16H21"/><path d="M14.5 10l5 6M19.5 10l-5 6"/>',
  minus: '<path d="M5 12h14"/>',
  palette: '<circle cx="12" cy="12" r="3"/><circle cx="12" cy="4.5" r="1.8"/><circle cx="19" cy="9.5" r="1.8"/><circle cx="16.5" cy="18" r="1.8"/><circle cx="7.5" cy="18" r="1.8"/><circle cx="5" cy="9.5" r="1.8"/>',
  target: '<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>',
  image: '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="M21 16l-5-5-8 8"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 .9-1 1.6v.6"/><path d="M12 17.2v.1"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M10.3 3.5h3.4l.5 2.3 1.7 1 2.2-.8 1.7 3-1.7 1.5v2l1.7 1.5-1.7 3-2.2-.8-1.7 1-.5 2.3h-3.4l-.5-2.3-1.7-1-2.2.8-1.7-3 1.7-1.5v-2L4.2 9.9l1.7-3 2.2.8 1.7-1z"/>',
  hand: '<path d="M8 13V5.5a1.5 1.5 0 0 1 3 0V11"/><path d="M11 10.5V4a1.5 1.5 0 0 1 3 0v6.5"/><path d="M14 10.5V5.5a1.5 1.5 0 0 1 3 0V14a7 7 0 0 1-7 7h-.5a6 6 0 0 1-4.6-2.2L3.3 16a1.6 1.6 0 0 1 2.4-2.1L8 16"/>',
};
export function icon(name: string) {
  const s = h('span', { class: 'ico', 'aria-hidden': 'true' });
  s.innerHTML = `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>`;
  return s;
}

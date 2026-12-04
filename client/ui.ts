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

function modal(build: (close: (v: unknown) => void) => Node[]): Promise<unknown> {
  return new Promise(res => {
    const back = h('div', { class: 'modal-back' });
    const close = (v: unknown) => { back.remove(); res(v); };
    back.addEventListener('pointerdown', e => { if (e.target === back) close(null); });
    back.append(h('div', { class: 'modal' }, ...build(close)));
    document.body.append(back);
    back.querySelector<HTMLInputElement>('input')?.select();
  });
}

/** Asks for a line of text; null if cancelled. */
export function ask(title: string, value: string): Promise<string | null> {
  return modal(close => {
    const input = h('input', { type: 'text', value, 'aria-label': title, enterkeyhint: 'done' });
    const form = h('form', {}, h('h2', {}, title), input,
      h('div', { class: 'modal-buttons' },
        h('button', { type: 'button', onclick: () => close(null) }, 'Cancel'),
        h('button', { type: 'submit', class: 'primary' }, 'OK')));
    form.addEventListener('submit', e => { e.preventDefault(); close(input.value.trim() || null); });
    return [form];
  }) as Promise<string | null>;
}

export function confirmBox(text: string, yes: string): Promise<boolean> {
  return modal(close => [h('h2', {}, text), h('div', { class: 'modal-buttons' },
    h('button', { onclick: () => close(false) }, 'Cancel'),
    h('button', { class: 'danger', onclick: () => close(true) }, yes))]).then(v => v === true);
}

export function statusDot() {
  return h('span', { class: 'dot offline', title: 'offline', 'data-testid': 'status' });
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
};
export function icon(name: string) {
  const s = h('span', { class: 'ico', 'aria-hidden': 'true' });
  s.innerHTML = `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>`;
  return s;
}

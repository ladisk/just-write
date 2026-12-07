// Button names on touch screens, which have no hover tooltips: holding a button of the toolbar,
// the floating palette, the side bar, the selection bar or the notes list for about half a second shows its name in a small
// solid label beside it, and the release does not press the button. Buttons whose long press
// already does something (the shape button opens its menu) carry data-own-press and are left out.

import { h } from './ui.ts';

export const PRESS_MS = 500;
const SEL = '.toolbar button, .menu .rb, .palette button, .sidebar button, .selbar button, .spanel .sp-head button, .listtools button, ul.notes .icon, header.bar button[aria-label]';

/** The name of a button as shown: its label, and its tooltip when that says more. */
function nameOf(b: HTMLElement): [string, string] {
  const name = (b.getAttribute('aria-label') ?? b.title ?? '').replace(/^Palette: /, '');
  let more = b.title && b.title !== name ? b.title : '';
  if (more.startsWith(name)) more = more.slice(name.length).trim();   // "Lasso (L)" under "Lasso": just "(L)"
  return [name, more];
}

export function initPressNames() {
  let timer = 0, label: HTMLElement | null = null, hideTimer = 0, swallow = 0;
  let start: { x: number; y: number; id: number } | null = null;
  const hide = () => { clearTimeout(hideTimer); label?.remove(); label = null; };

  function show(b: HTMLElement) {
    const [name, more] = nameOf(b);
    if (!name) return;
    hide();
    label = h('div', { class: 'press-name', role: 'tooltip', 'data-testid': 'press-name' }, h('b', {}, name), more ? h('span', {}, more) : '');
    document.body.append(label);
    const r = b.getBoundingClientRect(), w = label.offsetWidth, lh = label.offsetHeight;
    const below = r.bottom + 8 + lh < innerHeight;
    label.style.left = Math.max(6, Math.min(r.left + r.width / 2 - w / 2, innerWidth - w - 6)) + 'px';
    label.style.top = (below ? r.bottom + 8 : r.top - 8 - lh) + 'px';
    swallow = Infinity;   // the release is not a press
  }
  const down = (e: PointerEvent) => {
    hide(); clearTimeout(timer); start = null;
    const b = (e.target as Element).closest?.(SEL) as HTMLButtonElement | null;
    if (!b || b.disabled || b.hasAttribute('data-own-press')) return;
    start = { x: e.clientX, y: e.clientY, id: e.pointerId };
    timer = window.setTimeout(() => show(b), PRESS_MS);
  };
  const move = (e: PointerEvent) => {
    if (start && e.pointerId === start.id && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) { clearTimeout(timer); start = null; }
  };
  const up = (e: PointerEvent) => {
    if (!start || e.pointerId !== start.id) return;
    clearTimeout(timer); start = null;
    if (label) { swallow = performance.now() + 500; hideTimer = window.setTimeout(hide, 1500); }
  };
  const click = (e: MouseEvent) => {
    if (performance.now() < swallow) { e.stopPropagation(); e.preventDefault(); swallow = 0; }
  };
  const menu = (e: Event) => { if ((e.target as Element).closest?.(SEL)) e.preventDefault(); };
  document.addEventListener('pointerdown', down, true);
  document.addEventListener('pointermove', move, true);
  document.addEventListener('pointerup', up, true);
  document.addEventListener('pointercancel', up, true);
  document.addEventListener('click', click, true);
  document.addEventListener('contextmenu', menu, true);
  return {
    /** Whether a long press just showed a name (for buttons that act on pointerup, not click). */
    pressed: () => swallow > performance.now(),
    destroy() {
      hide(); clearTimeout(timer);
      document.removeEventListener('pointerdown', down, true);
      document.removeEventListener('pointermove', move, true);
      document.removeEventListener('pointerup', up, true);
      document.removeEventListener('pointercancel', up, true);
      document.removeEventListener('click', click, true);
      document.removeEventListener('contextmenu', menu, true);
    },
  };
}

// Side bar (the second palette style): one column of the chosen tools on the screen edge away from
// the writing hand, so the free thumb taps a tool while the pen stays on the page. One tap picks;
// nothing to open. The same items and actions as the floating palette (note.ts paletteChoices).
// The column scrolls when it is too long (touch-action: pan-y on the list, no touchmove handler).
// A grip, or a long drag anywhere on the bar, moves it up or down; the place is kept per device and
// per screen orientation. A tab collapses it to a thin handle at the edge. A solid panel: no opacity
// or blending over the ink; taps on it never draw. Loaded only while the palette is on, side style.

import { colorMenu } from './palette-colors.ts';
import type { PaletteHost } from './palette.ts';
import { h, icon, menuClosedBy } from './ui.ts';

const KEY = 'jw-sidebar', PAD = 6, MARGIN = 6;
const orient = () => innerWidth > innerHeight ? 'landscape' : 'portrait';

const CSS = `
.sidebar { position: fixed; z-index: 4; display: flex; flex-direction: column; align-items: center; gap: 4px; box-sizing: border-box;
  padding: ${PAD}px; background: var(--bar); border: 1px solid var(--line); box-shadow: 0 3px 10px #0003; color: var(--text); touch-action: none; }
.sidebar[data-side="left"] { left: 0; border-left: 0; border-radius: 0 14px 14px 0; }
.sidebar[data-side="right"] { right: 0; border-right: 0; border-radius: 14px 0 0 14px; }
.sidebar button { width: 44px; height: 44px; flex: none; padding: 0; border: 1px solid var(--line); border-radius: 10px; background: var(--surface);
  display: flex; align-items: center; justify-content: center; color: inherit; }
.sidebar svg { width: 24px; height: 24px; }
.sidebar .sb-list { display: flex; flex-direction: column; gap: 4px; min-height: 0; flex: 1 1 auto; overflow-y: auto; overscroll-behavior: contain;
  scrollbar-width: none; touch-action: pan-y; }
.sidebar .sb-list.fits { touch-action: none; }
.sidebar .sb-list::-webkit-scrollbar { display: none; }
.sidebar .it.on { background: var(--tint); box-shadow: inset 0 0 0 2px var(--accent); }
.sidebar .sb-grip, .sidebar .sb-hide { height: 24px; border: 0; background: none; cursor: grab; color: var(--muted); }
.sidebar .sb-grip svg, .sidebar .sb-hide svg { width: 20px; height: 20px; }
.sidebar .sb-show { display: none; width: 22px; height: 64px; padding: 0; border-radius: 0; }
.sidebar[data-side="left"] .sb-hide svg, .sidebar[data-side="right"] .sb-show svg { transform: none; }
.sidebar[data-side="right"] .sb-hide svg, .sidebar[data-side="left"] .sb-show svg { transform: scaleX(-1); }
.sidebar.collapsed { padding: 0; gap: 0; background: none; border: 0; box-shadow: none; }
.sidebar.collapsed > :not(.sb-show) { display: none; }
.sidebar.collapsed .sb-show { display: flex; box-shadow: 0 3px 10px #0003; }
.sidebar[data-side="left"].collapsed .sb-show { border-radius: 0 10px 10px 0; border-left: 0; }
.sidebar[data-side="right"].collapsed .sb-show { border-radius: 10px 0 0 10px; border-right: 0; }
@media (max-width: 599px) { .sidebar { padding: 4px; } .sidebar .it { width: 40px; height: 40px; } .sidebar .sb-grip, .sidebar .sb-hide { width: 40px; } }
`;

export function initSideBar(host: PaletteHost) {
  if (!document.getElementById('sidebar-css')) document.head.append(h('style', { id: 'sidebar-css' }, CSS));
  const grip = h('button', { class: 'sb-grip', 'aria-label': 'Move side bar', title: 'Drag to move the side bar' }, icon('more'));
  const list = h('div', { class: 'sb-list' });
  const hide = h('button', { class: 'sb-hide', 'aria-label': 'Hide side bar', title: 'Hide the side bar' }, icon('back'));
  const show = h('button', { class: 'sb-show', 'aria-label': 'Show side bar', title: 'Show the side bar' }, icon('back'));
  const el = h('div', { class: 'sidebar', 'data-testid': 'sidebar' }, grip, list, hide, show);
  document.body.append(el);

  let y: number | null = null, collapsed = false, dragged = false;
  const store = (): any => { try { return JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {}; } catch { return {}; } };
  function load() {
    const all = store(), p = all[orient()];
    y = p && typeof p.y === 'number' ? p.y : null;
    collapsed = all.collapsed === true;
  }
  function save() {
    const all = store();
    all[orient()] = { y: Math.round(y!) }; all.collapsed = collapsed;
    localStorage.setItem(KEY, JSON.stringify(all));
  }

  /** Puts the bar on its edge, below the toolbar, inside the screen; the list scrolls when it is too long. */
  function place() {
    const side = host.settings().side, top = host.topInset + MARGIN;
    el.dataset.side = side;
    el.classList.toggle('collapsed', collapsed);
    el.style.maxHeight = Math.max(80, innerHeight - top - MARGIN) + 'px';
    const hgt = el.offsetHeight, lo = top, hi = Math.max(lo, innerHeight - MARGIN - hgt);
    const at = Math.min(Math.max(y ?? (lo + hi) / 2, lo), hi);
    el.style.top = at + 'px';
    if (y !== null) y = at;
    list.classList.toggle('fits', list.scrollHeight <= list.clientHeight + 1);
  }

  function build() {
    const keep = list.scrollTop;
    list.replaceChildren(...host.items().map(it => {
      const b = h('button', { class: 'it' + (it.active ? ' on' : ''), 'aria-label': 'Palette: ' + it.label, title: it.label, 'data-pal': it.id,
        ...(it.toggle && { 'aria-pressed': String(it.active) }) }, it.icon);
      b.addEventListener('click', () => {
        if (it.id !== 'color') { it.pick(); return; }
        if (menuClosedBy(b) || !host.color) return;
        colorMenu(host.color, b, host.topInset, (w, ht) => {
          const r = b.getBoundingClientRect(), bar = el.getBoundingClientRect();
          const l = host.settings().side === 'left' ? bar.right + 4 : bar.left - 4 - w;
          return [Math.max(6, Math.min(l, innerWidth - 6 - w)), Math.max(host.topInset, Math.min(r.top + r.height / 2 - ht / 2, innerHeight - 6 - ht))];
        });
      });
      return b;
    }));
    place();
    list.scrollTop = keep;
  }

  function setCollapsed(v: boolean) { collapsed = v; place(); save(); }
  hide.addEventListener('click', () => setCollapsed(true));
  show.addEventListener('click', () => { if (!dragged) setCollapsed(false); });
  // a drag that moved the bar is not a tap on the button under it
  el.addEventListener('click', e => { if (dragged) { e.stopPropagation(); e.preventDefault(); dragged = false; } }, true);

  // taps never reach the page; a drag past 8 px moves the bar (the grip, the gaps, the buttons while the column fits)
  el.addEventListener('pointerdown', e => {
    e.stopPropagation();
    dragged = false;
    const id = e.pointerId, sy = e.clientY, oy = el.getBoundingClientRect().top;
    const mv = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      if (!dragged && Math.abs(ev.clientY - sy) > 8) { dragged = true; try { el.setPointerCapture(id); } catch { /* gone */ } }
      if (dragged) { y = oy + ev.clientY - sy; place(); }
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      el.removeEventListener('pointermove', mv); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up);
      if (dragged) { save(); setTimeout(() => { dragged = false; }); }
    };
    el.addEventListener('pointermove', mv); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
  });

  const onResize = () => { load(); place(); };
  addEventListener('resize', onResize);
  load();
  build();

  return {
    /** The tool or the settings changed. */
    refresh() { build(); },
    strokeEnd() { /* nothing to close */ },
    destroy() { removeEventListener('resize', onResize); el.remove(); },
    /** For tests. */
    debug: () => ({ side: host.settings().side, y: y ?? el.getBoundingClientRect().top, collapsed, scrolls: list.scrollHeight > list.clientHeight + 1 }),
  };
}

export type SideBar = ReturnType<typeof initSideBar>;

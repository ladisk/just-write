// The colour chooser of the palettes (floating ring and side bar): recent colours, the pen editor's
// swatches, and a way to the full sliders. Loaded with a palette, shared by both.

import { shown } from './look.ts';
import * as pens from './pens.ts';
import { h, popMenu } from './ui.ts';

export interface ColorHost { get(): string; set(c: string): void; more(anchor: Element): void }

/** Opens the chooser at `anchor`; `where(w, h)` gives its left and top once its size is known. */
export async function colorMenu(c: ColorHost, anchor: HTMLElement, topInset: number, where: (w: number, h: number) => [number, number]) {
  const { PALETTE } = await import('./style-editor.ts');
  const cur = c.get().toLowerCase();
  const sw = (col: string) => {
    const b = h('button', { class: 'sw' + (col.toLowerCase() === cur ? ' on' : ''), style: `--c:${shown(col)}`, 'aria-label': 'Colour ' + pens.colorName(col), 'data-color': col });
    b.addEventListener('click', () => { m.remove(); c.set(col); });
    return b;
  };
  const recent = pens.recent();
  const m = popMenu(anchor, [
    ...(recent.length ? [h('div', { class: 'ed-label' }, 'Recent'), h('div', { class: 'swatches' }, ...recent.map(sw))] : []),
    h('div', { class: 'ed-label' }, 'Colours'), h('div', { class: 'swatches' }, ...PALETTE.map(sw)),
    h('button', { class: 'ed-more', 'aria-label': 'More colours', onclick: () => { m.remove(); c.more(anchor); } }, 'More colours…'),
  ], { stay: true, cls: 'editor palcolors' });
  const [l, t] = where(m.offsetWidth, m.offsetHeight);
  m.style.left = l + 'px'; m.style.top = Math.max(topInset, t) + 'px'; m.style.bottom = 'auto'; m.style.maxHeight = innerHeight - 12 + 'px';
}

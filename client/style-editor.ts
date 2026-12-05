// Editor for a pen preset or for the style of a lasso selection: colour (recent colours, a
// palette, a hue and brightness picker), width and line type. Loaded with a dynamic import when
// first opened, so it is not in the startup bundle. It sits in a `.menu.bar` popover, where
// touchmove is not cancelled (Pencil taps and sliders work).

import { GAP_MAX, GAP_MIN, type Dash, type Tool } from '../shared/ops.ts';
import { shown } from './look.ts';
import { W_MAX, W_MIN, addRecent, recent, sample } from './pens.ts';
import { h, popMenu } from './ui.ts';

export const PALETTE = [
  '#111111', '#4b5563', '#9ca3af', '#d1d5db', '#1a56db', '#d92d20', '#16a34a', '#ea580c',
  '#7c3aed', '#db2777', '#0d9488', '#92400e', '#facc15', '#0ea5e9', '#65a30d', '#be123c',
  '#93c5fd', '#fca5a5', '#86efac', '#fdba74', '#c4b5fd', '#f9a8d4', '#99f6e4', '#fde68a',
];
const LINES: { dash?: Dash; name: string }[] = [
  { name: 'Solid' }, { dash: 'dash', name: 'Dashed' }, { dash: 'dot', name: 'Dotted' }, { dash: 'dashdot', name: 'Centerline' },
];

export interface Style { tool: Tool; color: string; w: number; dash?: Dash; gap?: number }
export type Field = 'color' | 'w' | 'dash' | 'gap' | 'tool';

export interface EditorOpts {
  title: string;
  value: Style;
  /** Shows the pen / highlighter switch (for presets). */
  kind?: boolean;
  /** Colours offered after the recent ones (the pens' colours). */
  quick?: string[];
  /** `final` is false while a slider moves (a selection waits for the release). */
  onChange(v: Style, field: Field, final: boolean): void;
  onDelete?: () => void;
}

function hsl(hue: number, light: number) {
  const s = 0.85, l = light / 100, a = s * Math.min(l, 1 - l);
  const f = (n: number) => { const k = (n + hue / 30) % 12; return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
  return '#' + [f(0), f(8), f(4)].map(v => Math.round(v * 255).toString(16).padStart(2, '0')).join('');
}
/** Hue (0..359) and lightness (0..100) of a #rrggbb colour, so the sliders start at the pen's colour. */
function hueLight(c: string): [number, number] {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16) / 255);
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn, l = (mx + mn) / 2 * 100;
  if (!d) return [-1, l];   // grey: no hue of its own
  const hh = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [Math.round((hh * 60 + 360) % 360), l];
}

export function openEditor(anchor: Element, o: EditorOpts) {
  const v: Style = { ...o.value };
  const set = (field: Field, final: boolean) => { o.onChange({ ...v }, field, final); paint(); };

  const preview = h('div', { class: 'preview' });
  const swatches: HTMLElement[] = [];
  const swatch = (c: string) => {
    const b = h('button', { class: 'sw', style: `--c:${shown(c)}`, 'aria-label': 'Colour ' + c, 'data-color': c });
    b.addEventListener('click', () => { v.color = c; addRecent(c); fromColor(); set('color', true); });
    swatches.push(b);
    return b;
  };
  const used = [...new Set([...recent(), ...(o.quick ?? [])])].slice(0, 8);

  const hue = h('input', { type: 'range', min: 0, max: 359, value: 210, 'aria-label': 'Hue', class: 'hue' }) as HTMLInputElement;
  const light = h('input', { type: 'range', min: 10, max: 90, value: 45, 'aria-label': 'Brightness', class: 'light' }) as HTMLInputElement;
  // the sliders follow the current colour; the brightness bar shows that hue from dark to light
  const fromColor = () => {
    const [hh, l] = hueLight(v.color);
    if (hh >= 0) hue.value = String(hh);
    light.value = String(Math.min(90, Math.max(10, Math.round(l))));
  };
  const paintLight = () => { light.style.background = `linear-gradient(90deg, ${hsl(+hue.value, 10)}, ${hsl(+hue.value, 50)}, ${hsl(+hue.value, 90)})`; };
  fromColor();
  const custom = (final: boolean) => {
    v.color = hsl(+hue.value, +light.value);
    if (final) addRecent(v.color);
    set('color', final);
  };
  for (const r of [hue, light]) {
    r.addEventListener('input', () => custom(false));
    r.addEventListener('change', () => custom(true));
  }

  const width = h('input', { type: 'range', min: W_MIN, max: W_MAX, step: 0.1, value: v.w, 'aria-label': 'Width' }) as HTMLInputElement;
  const wLabel = h('span', { class: 'wval' });
  width.addEventListener('input', () => { v.w = +width.value; set('w', false); });
  width.addEventListener('change', () => { v.w = +width.value; set('w', true); });

  const gap = h('input', { type: 'range', min: GAP_MIN, max: GAP_MAX, step: 0.1, value: v.gap ?? 1, 'aria-label': 'Spacing' }) as HTMLInputElement;
  const gapLabel = h('span', { class: 'wval' });
  const gapRow = h('div', {}, h('div', { class: 'ed-label' }, 'Spacing ', gapLabel), gap);
  gap.addEventListener('input', () => { v.gap = +gap.value; set('gap', false); });
  gap.addEventListener('change', () => { v.gap = +gap.value; set('gap', true); });

  const lineBtns = LINES.map(l => {
    const b = h('button', { class: 'line', 'aria-label': l.name, title: l.name });
    b.append(sample({ tool: 'pen', color: '#1d2026', w: 1.6, dash: l.dash }, 40));
    b.addEventListener('click', () => { if (l.dash) v.dash = l.dash; else delete v.dash; set('dash', true); });
    return b;
  });

  const kindBtns = o.kind ? (['pen', 'hl'] as Tool[]).map(t => {
    const b = h('button', { class: 'kind', 'aria-label': t === 'pen' ? 'Pen' : 'Highlighter' }, t === 'pen' ? 'Pen' : 'Highlighter');
    b.addEventListener('click', () => {
      if (v.tool === t) return;
      v.tool = t;
      // a sensible width for the new kind
      if (t === 'hl' && v.w < 4) v.w = 12;
      if (t === 'pen' && v.w > 6) v.w = 1.6;
      width.value = String(v.w);
      set('tool', true);
    });
    return b;
  }) : [];

  function paint() {
    preview.replaceChildren(sample(v, 220));
    paintLight();
    for (const b of swatches) b.classList.toggle('on', b.dataset.color === v.color);
    for (const [i, b] of lineBtns.entries()) b.classList.toggle('on', LINES[i].dash === v.dash);
    for (const b of kindBtns) b.classList.toggle('on', (b.textContent === 'Pen') === (v.tool === 'pen'));
    wLabel.textContent = v.w.toFixed(1) + ' pt';
    gapRow.hidden = !v.dash;
    gapLabel.textContent = (v.gap ?? 1).toFixed(1) + 'x';
  }

  const items: HTMLElement[] = [
    h('div', { class: 'ed-head' }, h('b', {}, o.title), ...kindBtns),
    preview,
    ...(used.length ? [h('div', { class: 'ed-label' }, 'Recent'), h('div', { class: 'swatches' }, ...used.map(swatch))] : []),
    h('div', { class: 'ed-label' }, 'Colours'),
    h('div', { class: 'swatches' }, ...PALETTE.map(swatch)),
    h('div', { class: 'ed-label' }, 'Own colour'),
    hue, light,
    h('div', { class: 'ed-label' }, 'Width ', wLabel),
    width,
    h('div', { class: 'ed-label' }, 'Line'),
    h('div', { class: 'lines' }, ...lineBtns),
    gapRow,
  ];
  if (o.onDelete) {
    const del = h('button', { class: 'ed-del', 'aria-label': 'Delete pen' }, 'Delete pen');
    del.addEventListener('click', () => { m.remove(); o.onDelete!(); });
    items.push(del);
  }
  paint();
  const m = popMenu(anchor, items, { stay: true, cls: 'editor' });
  return m;
}

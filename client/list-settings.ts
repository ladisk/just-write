// The Settings panel of this device: a panel on the right (full screen on a phone) with screens you go
// into and back from: finger drawing, pens, palette, gestures, defaults for every note, look, logo, one-shot
// tools, follow, maths solver, help, version. It uses the same localStorage keys as before (device.ts,
// gestures.ts, pens.ts, look.ts). A note reads them live, so a change shows at once. The maths solver
// key is per user and kept on the server (math-settings.ts). Opened by the gear on the notes list and by
// "Settings..." in the More menu of a note, which passes `hooks` so its screen follows at once.
// Nothing covers the page: no backdrop, only the panel's own area takes pointer input.
// Loaded on first use, with its own CSS.

import './settings-panel.css';
import * as dev from './device.ts';
import * as gst from './gestures.ts';
import { logoImage, logoOn, pickLogo, removeLogo, setLogoOn } from './logo.ts';
import * as look from './look.ts';
import { choiceRow, toggle, type PaletteCtx } from './menus.ts';
import type { PaletteSettings } from './palette.ts';
import * as pens from './pens.ts';
import { me } from './sync.ts';
import { alertBox, h, icon } from './ui.ts';
import { versionRow } from './update.ts';

const LOOKS: look.ColourChoice[] = ['warm', 'calm', 'dark', 'auto'];
const LOOK_NAMES = ['Warm paper', 'Calm', 'Dark', 'Auto'];

/** What a note passes so that its own state follows the settings (the list passes nothing). */
export interface SettingsHooks {
  palette: PaletteCtx;
  finger(): boolean;
  setFinger(on: boolean): void;
  setDim(on: boolean): void;
  /** The pen presets in storage changed: the toolbar reloads them. */
  pensChanged(): void;
  help(): void;
}

/** One screen of the panel; `back` is the title of the screen before it. */
interface Screen { title: string; back: string; draw(): (HTMLElement | null)[] }

let closeOpen: (() => void) | undefined;

const note = (text: string, attrs: Record<string, string> = {}) => h('div', { class: 'sp-note', ...attrs }, text);
const head = (text: string) => h('div', { class: 'sp-hd' }, text);
const group = (...rows: (HTMLElement | null)[]) => h('div', { class: 'sp-grp' }, ...rows.filter((x): x is HTMLElement => !!x));
/** A row that opens a screen (or does something): name, current value, chevron. */
const row = (label: string, o: { ic?: string; value?: string; go?: boolean; check?: boolean; attrs?: Record<string, string>; fn: () => void; lead?: Node }) =>
  h('button', { class: 'sp-row' + (o.check ? ' on' : ''), 'aria-label': label, ...(o.check !== undefined ? { 'aria-pressed': String(o.check) } : {}), ...o.attrs, onclick: o.fn },
    ...(o.ic ? [h('span', { class: 'sp-ico' }, icon(o.ic))] : []), ...(o.lead ? [o.lead] : []),
    h('span', { class: 'sp-l' }, label), ...(o.value ? [h('span', { class: 'sp-v' }, o.value)] : []),
    ...(o.go ? [h('span', { class: 'sp-ch', 'aria-hidden': 'true' }, '›')] : []),
    ...(o.check !== undefined ? [h('span', { class: 'sp-ck', 'aria-hidden': 'true' }, '✓')] : []));

export function openSettings(_anchor: Element, hooks?: SettingsHooks) {
  closeOpen?.();   // one panel at a time
  let pal = dev.paletteSettings();
  const choices = () => {
    const ps = pens.load();
    return dev.paletteBase(ps, dev.lastShape(), (ps.find(p => p.id === pens.loadActive()) ?? ps[0]).color);
  };
  const palette: PaletteCtx = hooks?.palette ?? {
    palette: () => pal, paletteChoices: choices,
    setPalette(change) { pal = { ...pal, ...change }; dev.savePalette(pal); },
    paletteIds: () => dev.paletteIds(pal, choices().map(c => c.id)),
  };
  const finger = () => hooks ? hooks.finger() : dev.fingerDraws();
  const setFinger = (on: boolean) => hooks ? hooks.setFinger(on) : dev.setFinger(on);
  const setDim = (on: boolean) => hooks ? hooks.setDim(on) : dev.setDim(on);
  const user = me();
  const changed = () => hooks?.pensChanged();

  const stack: { s: Screen; top: number }[] = [];
  const bodyEl = h('div', { class: 'sp-body' });
  const backBtn = h('button', { class: 'sp-back', onclick: () => pop() });
  const titleEl = h('span', { class: 'sp-title', role: 'heading', 'aria-level': '1' });
  const panel = h('div', { class: 'spanel', role: 'dialog', 'aria-label': 'Settings', 'data-testid': 'settings-panel' },
    h('div', { class: 'sp-head' }, backBtn, titleEl,
      h('button', { class: 'sp-done', 'aria-label': 'Done', onclick: () => close() }, 'Done')),
    bodyEl);

  const draw = () => {
    const s = stack[stack.length - 1].s;
    titleEl.textContent = s.title;
    backBtn.textContent = s.back ? '‹ ' + s.back : '';
    backBtn.setAttribute('aria-label', s.back ? 'Back to ' + s.back : '');
    backBtn.toggleAttribute('hidden', !s.back);
    bodyEl.replaceChildren(...s.draw().filter((x): x is HTMLElement => !!x));
  };
  const go = (s: Screen) => { stack[stack.length - 1].top = bodyEl.scrollTop; stack.push({ s, top: 0 }); draw(); bodyEl.scrollTop = 0; };
  const pop = () => { if (stack.length > 1) { stack.pop(); draw(); bodyEl.scrollTop = stack[stack.length - 1].top; } };

  // ---------- screens ----------

  const sw = (label: string, on: boolean, fn: () => void, attrs?: Record<string, string>) => {
    const b = toggle(label, on, fn);
    for (const [k, v] of Object.entries(attrs ?? {})) b.setAttribute(k, v);
    return b;
  };
  const defaultsSum = () => {
    const d = dev.viewDefaults();
    return [d.fit && 'Fit width', d.zoom && 'Zoom locked', d.pan && 'Up/down only', dev.newPageNums() && 'Page numbers'].filter(Boolean).join(', ') || 'None';
  };

  const pensScreen: Screen = {
    title: 'Pens', back: 'Settings',
    draw() {
      const edit = async (p: pens.Preset, anchor: Element) => {
        const ed = await import('./style-editor.ts');
        ed.openEditor(anchor, {
          title: 'Pen', value: p, kind: true,
          onChange(v) { pens.save(pens.load().map(x => x.id === p.id ? pens.fromStyle(p.id, v) : x)); changed(); },
          onDelete: pens.load().length > 1 ? () => { pens.save(pens.load().filter(x => x.id !== p.id)); changed(); draw(); } : undefined,
        });
      };
      const add = row('Add pen', { ic: 'plus', fn: () => {
        const list = pens.load(), p = pens.copyOf(list.find(x => x.id === pens.loadActive()) ?? list[0]);
        pens.save([...list, p]);
        changed(); draw();
        edit(p, bodyEl.querySelector(`[data-preset="${p.id}"]`) ?? add);
      } });
      return [
        group(...pens.load().map(p => {
          const r: HTMLElement = row(pens.label(p), { lead: pens.penIcon(p), value: `${p.w} pt`, go: true, attrs: { 'data-preset': p.id }, fn: () => { edit(p, r); } });
          return r;
        }), add),
        note('Tap a pen to change its colour, width and line type.'),
      ];
    },
  };

  const paletteScreen: Screen = {
    title: 'Palette', back: 'Settings',
    draw() {
      const st = palette.palette(), ids = palette.paletteIds(), side = st.style === 'side';
      const set = (change: Partial<PaletteSettings>) => { palette.setPalette(change); draw(); };
      const pick = (id: string) => {
        const all = palette.paletteChoices().map(x => x.id);
        const next = ids.includes(id) ? ids.filter(x => x !== id) : all.filter(x => x === id || ids.includes(x));
        if (next.length) set({ tools: next });
      };
      return [
        group(toggle(side ? 'Side bar' : 'Floating palette', st.on, () => set({ on: !st.on }))),
        head('Style'),
        choiceRow(['Floating', 'Side bar'], side ? 1 : 0, i => set({ style: i === 0 ? 'float' : 'side' }), { 'data-testid': 'pal-style' }),
        ...(side ? [
          head('Side'),
          choiceRow(['Left', 'Right'], st.side === 'left' ? 0 : 1, i => set({ side: i === 0 ? 'left' : 'right' }), { 'data-testid': 'pal-side' }),
          note('Tap a tool on the bar. Drag the grip to move it; the tab hides it. Left is for right-handed writers.'),
        ] : [
          note('Double tap the page to bring it there.'),
          group(toggle('Keep open after picking', st.keep, () => set({ keep: !st.keep }))),
        ]),
        head('Tools in the palette'),
        h('div', { class: 'paltools' }, ...palette.paletteChoices().map(it =>
          h('button', { class: ids.includes(it.id) ? 'on' : '', 'aria-pressed': String(ids.includes(it.id)), 'aria-label': 'In palette: ' + it.label,
            title: it.label, onclick: () => pick(it.id) }, it.icon, it.label))),
      ];
    },
  };

  const actionScreen = (g: gst.Gesture, name: string): Screen => ({
    title: name, back: 'Gestures',
    draw() {
      const cur = gst.gestures()[g];
      return [group(...gst.ACTIONS.filter(([a]) => gst.offers(g, a)).map(([a]) =>
        row(gst.actionName(g, a), { check: a === cur, fn: () => {
          gst.setGesture(g, a);
          if (gst.isSwipe(g) && a !== 'none' && !dev.viewDefaults().pan) dev.setViewDefault('pan', true);
          pop();
        } })))];
    },
  });
  const gestureRow = (g: gst.Gesture, name: string) =>
    row(name, { value: gst.actionName(g, gst.gestures()[g]), go: true, attrs: { 'data-gesture': g }, fn: () => go(actionScreen(g, name)) });
  const gesturesScreen: Screen = {
    title: 'Gestures', back: 'Settings',
    draw() {
      const of = (pick: (g: gst.Gesture) => boolean) => gst.GESTURES.filter(([g]) => pick(g)).map(([g, n]) => gestureRow(g, n));
      return [
        head('Taps'), group(...of(g => g === 'dtap' || g === 'tap2' || g === 'tap3')),
        head('Pen'), group(...of(g => g === 'pen2')),
        note('The Apple Pencil\'s double tap and squeeze do not reach web pages.'),
        head('Swipes'), group(...of(gst.isSwipe)),
        note('A one-finger swipe sideways, when "Scroll up and down only" is on. Picking an action turns that default on.', { 'data-testid': 'swipe-hint' }),
      ];
    },
  };

  const defaultsScreen: Screen = {
    title: 'Defaults for notes', back: 'Settings',
    draw() {
      const def = (label: string, k: keyof dev.ViewDefaults) => toggle(label, dev.viewDefaults()[k], () => dev.setViewDefault(k, !dev.viewDefaults()[k]));
      return [group(def('Open at fit width', 'fit'), def('Lock zoom', 'zoom'), def('Scroll up and down only', 'pan')),
        note('For every note. A switch in a note\'s More > View gives that note its own value.'),
        group(toggle('Page numbers in new notes', dev.newPageNums(), () => dev.setNewPageNums(!dev.newPageNums()))),
        note('For notes made on this device from now on. Page style in a note\'s More menu switches them for that note.')];
    },
  };

  const lookScreen: Screen = {
    title: 'Look', back: 'Settings',
    draw() {
      return [
        head('Colours'),
        choiceRow(LOOK_NAMES, LOOKS.indexOf(look.colourChoice()), i => { look.setLookChoice({ colours: LOOKS[i] }); draw(); }, { 'data-testid': 'look-colours' }),
        note('Auto: Warm paper by day, Dark by night, as the device is set.'),
        head('Bar'),
        choiceRow(['Full width', 'Floating'], look.barShape() === 'full' ? 0 : 1, i => { look.setLookChoice({ bar: i === 0 ? 'full' : 'float' }); draw(); }, { 'data-testid': 'look-bar' }),
        note('Floating needs a wide screen; on a phone the bar is always full width.'),
      ];
    },
  };

  const logoScreen: Screen = {
    title: 'Logo', back: 'Settings',
    draw() {
      const img = logoImage();
      const pick = () => {
        const input = h('input', { type: 'file', accept: 'image/png,image/svg+xml', style: 'display:none' });
        input.addEventListener('change', async () => {
          const f = input.files?.[0];
          input.remove();
          if (!f) return;
          try { await pickLogo(f); } catch (e) { console.warn('logo:', e); alertBox('The logo could not be read or kept.'); }
          if (stack[stack.length - 1].s === logoScreen) draw();
        });
        panel.append(input);
        input.click();
      };
      return [
        img ? h('img', { class: 'logo-now', src: img, alt: 'The logo' }) : null,
        group(
          img ? toggle('Show the logo', logoOn(), () => setLogoOn(!logoOn())) : null,
          row(img ? 'Change image' : 'Pick image', { ic: 'image', fn: pick }),
          img ? row('Remove logo', { ic: 'trash', fn: () => { removeLogo(); draw(); } }) : null),
        note('PNG or SVG. Shown in the bottom right corner while a note is open, on this device only. It is not part of the note or the PDF.'),
      ];
    },
  };

  const toolsScreen: Screen = {
    title: 'Tools', back: 'Settings',
    draw() {
      return [
        head('After one shape'),
        choiceRow(['Back to the pen', 'Stay on the shape'], dev.oneShot().shape ? 0 : 1, i => { dev.setOneShot({ shape: i === 0 }); draw(); }, { 'data-testid': 'oneshot-shape' }),
        head('After one eraser stroke'),
        choiceRow(['Back to the pen', 'Stay on the eraser'], dev.oneShot().eraser ? 0 : 1, i => { dev.setOneShot({ eraser: i === 0 }); draw(); }, { 'data-testid': 'oneshot-eraser' }),
        head('Laser trail'),
        choiceRow(dev.LASER_TIMES.map(ms => ms / 1000 + ' s'), dev.LASER_TIMES.indexOf(dev.laserMs()), i => { dev.setLaserMs(dev.LASER_TIMES[i]); draw(); }, { 'data-testid': 'laser-time' }),
        note('How long the laser pointer trail shows before it fades, here and on the screens that follow this one.'),
      ];
    },
  };

  const followScreen: Screen = {
    title: 'Follow', back: 'Settings',
    draw() {
      return [group(toggle('Dim outside the followed view', dev.dimOn(), () => setDim(!dev.dimOn()))),
        note('When this screen follows another, the parts the other screen does not show are dimmed.')];
    },
  };

  const rootScreen: Screen = {
    title: 'Settings', back: '',
    draw() {
      const ps = palette.palette(), g = gst.gestures(), d = dev.oneShot();
      const go1 = (label: string, ic: string, value: string, s: Screen, attrs?: Record<string, string>) => row(label, { ic, value, go: true, attrs, fn: () => go(s) });
      return [
        group(toggle('Draw with finger', finger(), () => setFinger(!finger()))),
        group(toggle('Smooth handwriting', dev.smoothOn(), () => dev.setSmooth(!dev.smoothOn()))),
        group(
          go1('Pens', 'pencil', `${pens.load().length} pens`, pensScreen, { 'data-testid': 'pens-menu' }),
          go1('Palette', 'palette', !ps.on ? 'Off' : ps.style === 'side' ? 'Side bar' : 'Floating', paletteScreen, { 'data-testid': 'palette-menu' }),
          go1('Gestures', 'hand', 'Double tap: ' + gst.actionName('dtap', g.dtap).toLowerCase(), gesturesScreen, { 'data-testid': 'gestures-menu' }),
          go1('Defaults for notes', 'page', defaultsSum(), defaultsScreen, { 'data-testid': 'defaults-menu' }),
          go1('Look', 'style', LOOK_NAMES[LOOKS.indexOf(look.colourChoice())] + ', ' + (look.barShape() === 'full' ? 'full width' : 'floating'), lookScreen, { 'data-testid': 'look-menu' }),
          go1('Logo', 'image', logoOn() ? 'On' : 'Off', logoScreen, { 'data-testid': 'logo-menu' }),
          go1('Tools', 'lasso', 'After a shape: ' + (d.shape ? 'back to the pen' : 'stay'), toolsScreen, { 'data-testid': 'tools-menu' }),
          go1('Follow', 'follow', dev.dimOn() ? 'Dim outside the view' : 'No dimming', followScreen, { 'data-testid': 'follow-menu' })),
        group(
          row('Maths solver', { ic: 'math', go: true, attrs: { 'data-testid': 'math-menu' }, fn: () => { import('./math-settings.ts').then(x => x.openMathSettings()); } }),
          row('Help', { ic: 'help', go: true, attrs: { 'data-testid': 'help-menu' }, fn: () => { close(); hooks ? hooks.help() : import('./help.ts').then(x => x.openHelp()); } }),
          user.admin ? row('Admin page', { ic: 'share', value: '↗', attrs: { 'data-testid': 'admin-menu' }, fn: () => { window.open(user.admin, '_blank', 'noopener'); } }) : null),
        note('Settings of this device.'),
        ...(user.n > 1 ? [note('Signed in as ' + user.name, { 'data-testid': 'signed-in' })] : []),
        versionRow(),
      ];
    },
  };

  // ---------- open and close ----------

  const esc = (e: KeyboardEvent) => {
    // a popover or dialog above the panel takes the key first
    if (e.key === 'Escape' && !document.querySelector('.menu, .modal-back, .help')) { e.preventDefault(); close(); }
  };
  const route = () => close();   // a note opens or closes: its hooks are not this panel's
  function close() {
    panel.remove(); document.querySelector('.menu.editor')?.remove();
    document.removeEventListener('keydown', esc); removeEventListener('hashchange', route);
    if (closeOpen === close) closeOpen = undefined;
  }
  closeOpen = close;
  document.addEventListener('keydown', esc);   // on document, before a popover's own Esc handler (which removes it)
  addEventListener('hashchange', route);
  stack.push({ s: rootScreen, top: 0 });
  draw();
  document.body.append(panel);
}

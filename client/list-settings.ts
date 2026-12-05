// The Settings menu of this device: finger drawing, dim, floating palette, pen presets, defaults for
// every note, gestures, look, one-shot tools, help, version, through the same localStorage keys
// (device.ts, gestures.ts, pens.ts). A note reads them live, so a change shows at once. The maths solver
// key is per user and kept on the server (math-settings.ts). Opened by the gear on the notes list and by
// "Settings..." in the More menu of a note, which passes `hooks` so its screen follows at once.
// Loaded on first use.

import * as dev from './device.ts';
import * as gst from './gestures.ts';
import * as look from './look.ts';
import { btn, choiceRow, paletteMenu, sub, toggle, type PaletteCtx } from './menus.ts';
import * as pens from './pens.ts';
import { me } from './sync.ts';
import { h, popMenu } from './ui.ts';
import { versionRow } from './update.ts';

const LOOKS: look.ColourChoice[] = ['warm', 'calm', 'dark', 'auto'];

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

/** The pen presets: tap one to edit it (the editor of the note), or add one. */
function pensMenu(anchor: Element, changed: () => void) {
  const edit = async (p: pens.Preset) => {
    const ed = await import('./style-editor.ts');
    ed.openEditor(anchor, {
      title: 'Pen', value: p, kind: true,
      onChange(v) { pens.save(pens.load().map(x => x.id === p.id ? pens.fromStyle(p.id, v) : x)); changed(); },
      onDelete: pens.load().length > 1 ? () => { pens.save(pens.load().filter(x => x.id !== p.id)); changed(); show(); } : undefined,
    });
  };
  const items = () => [
    h('div', { class: 'menu-head' }, 'Pens'),
    ...pens.load().map(p => h('button', { 'aria-label': pens.label(p), 'data-preset': p.id, onclick: () => { edit(p); } },
      pens.penIcon(p), `${pens.label(p)}, ${p.w} pt`)),
    btn('Add pen', () => {
      const list = pens.load(), p = pens.copyOf(list.find(x => x.id === pens.loadActive()) ?? list[0]);
      pens.save([...list, p]);
      changed();
      edit(p);
    }, {}, 'plus'),
  ];
  const show = () => popMenu(anchor, items(), { stay: true, cls: 'pensmenu' });
  show();
}

/** The actions to pick for one gesture; a swipe action turns "Scroll up and down only" on as the default. */
function gestureMenu(anchor: Element, g: gst.Gesture, name: string, back: () => void) {
  const cur = gst.gestures()[g];
  popMenu(anchor, [
    h('div', { class: 'menu-head' }, name),
    ...gst.ACTIONS.filter(([a]) => gst.offers(g, a)).map(([a]) =>
      h('button', { class: a === cur ? 'on' : '', 'aria-pressed': String(a === cur), 'aria-label': gst.actionName(g, a), onclick: () => {
        gst.setGesture(g, a);
        if (gst.isSwipe(g) && a !== 'none' && !dev.viewDefaults().pan) dev.setViewDefault('pan', true);
        back();
      } }, gst.actionName(g, a))),
  ], { stay: true, cls: 'gesturemenu' });
}

export function openSettings(anchor: Element, hooks?: SettingsHooks) {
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
  const redraw = () => m.replaceChildren(...items());
  const def = (label: string, k: keyof dev.ViewDefaults) =>
    toggle(label, dev.viewDefaults()[k], () => { dev.setViewDefault(k, !dev.viewDefaults()[k]); redraw(); });
  const items = () => [
    h('div', { class: 'menu-head' }, 'Settings of this device'),
    ...(user.n > 1 ? [h('div', { class: 'menu-head', 'data-testid': 'signed-in' }, 'Signed in as ' + user.name)] : []),
    btn('Pens…', () => pensMenu(anchor, () => hooks?.pensChanged()), { 'data-testid': 'pens-menu' }, 'pencil'),
    toggle('Draw with finger', finger(), () => { setFinger(!finger()); m.replaceChildren(...items()); }),
    btn('Palette…', () => paletteMenu(anchor, palette), { 'data-testid': 'palette-menu' }, 'palette'),
    toggle('Dim outside the followed view', dev.dimOn(), () => { setDim(!dev.dimOn()); m.replaceChildren(...items()); }),
    h('hr'),
    h('div', { class: 'menu-head group' }, 'Defaults'),
    def('Open at fit width', 'fit'), def('Lock zoom', 'zoom'), def('Scroll up and down only', 'pan'),
    h('div', { class: 'menu-head' }, 'For every note. A switch in a note\'s More > View gives that note its own value.'),
    h('div', { class: 'menu-head group' }, 'Gestures'),
    ...gst.GESTURES.map(([g, name]) => sub(name, gst.actionName(g, gst.gestures()[g]),
      () => gestureMenu(anchor, g, name, () => openSettings(anchor, hooks)), { 'data-gesture': g })),
    ...(gst.GESTURES.some(([g]) => gst.isSwipe(g) && gst.gestures()[g] !== 'none')
      ? [h('div', { class: 'menu-head', 'data-testid': 'swipe-hint' }, 'Works when Scroll up and down only is on. Picking a swipe action turns that default on.')] : []),
    h('div', { class: 'menu-head group' }, 'Look'),
    h('div', { class: 'menu-head' }, 'Colours'),
    choiceRow(['Warm paper', 'Calm', 'Dark', 'Auto'], LOOKS.indexOf(look.colourChoice()), i => { look.setLookChoice({ colours: LOOKS[i] }); redraw(); }, { 'data-testid': 'look-colours' }),
    h('div', { class: 'menu-head' }, 'Auto: Warm paper by day, Dark by night, as the device is set.'),
    h('div', { class: 'menu-head' }, 'Bar'),
    choiceRow(['Full width', 'Floating'], look.barShape() === 'full' ? 0 : 1, i => { look.setLookChoice({ bar: i === 0 ? 'full' : 'float' }); redraw(); }, { 'data-testid': 'look-bar' }),
    h('div', { class: 'menu-head' }, 'Floating needs a wide screen; on a phone the bar is always full width.'),
    h('div', { class: 'menu-head group' }, 'Tools'),
    h('div', { class: 'menu-head' }, 'After one shape'),
    choiceRow(['Back to the pen', 'Stay on the shape'], dev.oneShot().shape ? 0 : 1, i => { dev.setOneShot({ shape: i === 0 }); redraw(); }, { 'data-testid': 'oneshot-shape' }),
    h('div', { class: 'menu-head' }, 'After one eraser stroke'),
    choiceRow(['Back to the pen', 'Stay on the eraser'], dev.oneShot().eraser ? 0 : 1, i => { dev.setOneShot({ eraser: i === 0 }); redraw(); }, { 'data-testid': 'oneshot-eraser' }),
    h('hr'),
    btn('Maths solver…', () => { m.remove(); import('./math-settings.ts').then(x => x.openMathSettings()); }, { 'data-testid': 'math-menu' }, 'math'),
    btn('Help', () => { m.remove(); hooks ? hooks.help() : import('./help.ts').then(x => x.openHelp()); }, { 'data-testid': 'help-menu' }, 'help'),
    ...(user.admin ? [btn('Admin page', () => { m.remove(); window.open(user.admin, '_blank', 'noopener'); }, { 'data-testid': 'admin-menu' }, 'share')] : []),
    h('hr'),
    versionRow(),
  ];
  const m = popMenu(anchor, items(), { stay: true, cls: 'settings' });
}

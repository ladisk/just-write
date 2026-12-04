// The Settings menu of this device: finger drawing, dim, floating palette, pen presets, help, version,
// through the same localStorage keys (device.ts, pens.ts). Opened by the gear on the notes list and by
// "Settings..." in the More menu of a note, which passes `hooks` so its screen follows at once.
// Loaded on first use.

import * as dev from './device.ts';
import { btn, paletteMenu, toggle, type PaletteCtx } from './menus.ts';
import * as pens from './pens.ts';
import { me } from './sync.ts';
import { h, popMenu } from './ui.ts';
import { versionRow } from './update.ts';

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
  const items = () => [
    h('div', { class: 'menu-head' }, 'Settings of this device'),
    ...(user.n > 1 ? [h('div', { class: 'menu-head', 'data-testid': 'signed-in' }, 'Signed in as ' + user.name)] : []),
    btn('Pens…', () => pensMenu(anchor, () => hooks?.pensChanged()), { 'data-testid': 'pens-menu' }, 'pencil'),
    toggle('Draw with finger', finger(), () => { setFinger(!finger()); m.replaceChildren(...items()); }),
    btn('Palette…', () => paletteMenu(anchor, palette), { 'data-testid': 'palette-menu' }, 'palette'),
    toggle('Dim outside the followed view', dev.dimOn(), () => { setDim(!dev.dimOn()); m.replaceChildren(...items()); }),
    btn('Help', () => { m.remove(); hooks ? hooks.help() : import('./help.ts').then(x => x.openHelp()); }, { 'data-testid': 'help-menu' }, 'help'),
    ...(user.admin ? [btn('Admin page', () => { m.remove(); window.open(user.admin, '_blank', 'noopener'); }, { 'data-testid': 'admin-menu' }, 'share')] : []),
    h('hr'),
    versionRow(),
  ];
  const m = popMenu(anchor, items(), { stay: true, cls: 'settings' });
}

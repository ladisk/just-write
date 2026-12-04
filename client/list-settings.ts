// The Settings menu of the notes list: the same per-device settings as the More menu of a note
// (finger drawing, dim, floating palette, pen presets, help, version), through the same
// localStorage keys (device.ts, pens.ts). Loaded on first tap on the gear.

import * as dev from './device.ts';
import { btn, paletteMenu, toggle, type PaletteCtx } from './menus.ts';
import * as pens from './pens.ts';
import { h, popMenu } from './ui.ts';
import { versionRow } from './update.ts';

/** The pen presets: tap one to edit it (the editor of the note), or add one. */
function pensMenu(anchor: Element) {
  const edit = async (p: pens.Preset) => {
    const ed = await import('./style-editor.ts');
    ed.openEditor(anchor, {
      title: 'Pen', value: p, kind: true,
      onChange(v) { pens.save(pens.load().map(x => x.id === p.id ? pens.fromStyle(p.id, v) : x)); },
      onDelete: pens.load().length > 1 ? () => { pens.save(pens.load().filter(x => x.id !== p.id)); show(); } : undefined,
    });
  };
  const items = () => [
    h('div', { class: 'menu-head' }, 'Pens'),
    ...pens.load().map(p => h('button', { 'aria-label': pens.label(p), 'data-preset': p.id, onclick: () => { edit(p); } },
      pens.penIcon(p), `${pens.label(p)}, ${p.w} pt`)),
    btn('Add pen', () => {
      const list = pens.load(), p = pens.copyOf(list.find(x => x.id === pens.loadActive()) ?? list[0]);
      pens.save([...list, p]);
      edit(p);
    }, {}, 'plus'),
  ];
  const show = () => popMenu(anchor, items(), { stay: true, cls: 'pensmenu' });
  show();
}

export function openSettings(anchor: Element) {
  let pal = dev.paletteSettings();
  const choices = () => {
    const ps = pens.load();
    return dev.paletteBase(ps, dev.lastShape(), (ps.find(p => p.id === pens.loadActive()) ?? ps[0]).color);
  };
  const palette: PaletteCtx = {
    palette: () => pal, paletteChoices: choices,
    setPalette(change) { pal = { ...pal, ...change }; dev.savePalette(pal); },
    paletteIds: () => dev.paletteIds(pal, choices().map(c => c.id)),
  };
  const items = () => [
    h('div', { class: 'menu-head' }, 'Settings of this device'),
    btn('Pens…', () => pensMenu(anchor), { 'data-testid': 'pens-menu' }, 'pencil'),
    toggle('Draw with finger', dev.fingerDraws(), () => { dev.setFinger(!dev.fingerDraws()); m.replaceChildren(...items()); }),
    btn('Palette…', () => paletteMenu(anchor, palette), { 'data-testid': 'palette-menu' }, 'palette'),
    toggle('Dim outside the followed view', dev.dimOn(), () => { dev.setDim(!dev.dimOn()); m.replaceChildren(...items()); }),
    btn('Help', () => { m.remove(); import('./help.ts').then(x => x.openHelp()); }, { 'data-testid': 'help-menu' }, 'help'),
    h('hr'),
    versionRow(),
  ];
  const m = popMenu(anchor, items(), { stay: true, cls: 'settings' });
}

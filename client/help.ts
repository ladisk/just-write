// The help page (More > Help): every toolbar button with its name and what it does, and the
// gestures, in plain words. A solid page over the note, loaded on first use.

import { h, icon } from './ui.ts';

const TOOLS: [string, string, string][] = [
  ['back', 'Back to notes', 'Closes the note and shows the list of notes. The note is saved all the time.'],
  ['pencil', 'Pens', 'The row of pens and highlighters. Tap one to write with it; tap it again to change its colour, width and line.'],
  ['plus', 'Add pen', 'Adds a pen to the row, a copy of the one in use.'],
  ['eraser', 'Stroke eraser', 'Removes every stroke it touches. Images are removed with the lasso.'],
  ['lasso', 'Lasso', 'Draw a loop around strokes or images to select them; then move, resize, rotate, recolour, copy or delete them.'],
  ['rect', 'Shapes', 'Line, arrow, rectangle or ellipse. Tap to use the last shape; hold, or tap again, to pick another.'],
  ['laser', 'Laser pointer', 'Points at things for the people who follow your screen. It fades and is never saved.'],
  ['undo', 'Undo', 'Takes back the last change.'],
  ['redo', 'Redo', 'Puts back what Undo took back.'],
  ['hand', 'Draw with finger', 'On phones: when pressed, one finger draws and two fingers move the page. On every screen it is also in the More menu.'],
  ['more', 'More', 'Paste, images, pages, background, view, palette, PDF export, this help.'],
  ['follow', 'Follow', 'Shows what the screen that moved last shows, for example the iPad on a projector.'],
];

const GESTURES: [string, string][] = [
  ['Pen (Apple Pencil)', 'Writes with the tool you picked. The flat end, or the side button, erases.'],
  ['One finger', 'Moves the page up, down and sideways. With "Draw with finger" on, one finger draws instead.'],
  ['Two fingers', 'Move the page, and pinch to zoom.'],
  ['Tap with two fingers', 'Undo.'],
  ['Tap with three fingers', 'Redo.'],
  ['Double tap with one finger', 'Fits the page to the screen width; double tap again to go back.'],
  ['Hold a button', 'Shows the name of the button.'],
];

export function openHelp() {
  document.querySelector('.help')?.remove();
  const close = () => { page.remove(); removeEventListener('keydown', key); };
  const key = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
  const page = h('div', { class: 'help scroll', role: 'dialog', 'aria-label': 'Help', 'data-testid': 'help' },
    h('div', { class: 'help-in' },
      h('div', { class: 'help-top' }, h('h2', {}, 'Help'),
        h('button', { class: 'tool', 'aria-label': 'Close help', onclick: close }, icon('close'))),
      h('h3', {}, 'Buttons'),
      h('dl', {}, ...TOOLS.flatMap(([ic, name, text]) => [
        h('dt', {}, icon(ic), name), h('dd', {}, text)])),
      h('h3', {}, 'Gestures'),
      h('dl', {}, ...GESTURES.flatMap(([name, text]) => [h('dt', {}, name), h('dd', {}, text)])),
      h('p', { class: 'help-foot' }, 'Selected items get their own bar: colours, width and line, copy, cut, duplicate, pin, mirror and delete. Hold any of its buttons to see its name.')));
  document.body.append(page);
  addEventListener('keydown', key);
}

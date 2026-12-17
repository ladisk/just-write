// The help page (Settings > Help, in a note under More): every toolbar button with its name and what it does, and the
// gestures, in plain words. A solid page over the note, loaded on first use.

import { h, icon } from './ui.ts';

const TOOLS: [string, string, string][] = [
  ['back', 'Back to notes', 'Closes the note and shows the list of notes. The note is saved all the time. A note opens where you left it on this device (Follow on: where the other screen is).'],
  ['expand', 'Full screen', 'Next to Back. Turns full screen on and off. Shown only where the browser offers full screen (not on an iPhone). On a narrow phone it is in the row at the top of the More menu.'],
  ['tools-hide', 'Hide the tools', 'Next to Back. Hides the tools, for working with the palette or the side bar alone: only Back, Full screen and Show the tools stay, as a small panel, and the page goes up to the top. Tap Show the tools to bring them back. Kept per device.'],
  ['pencil', 'Pens', 'The row of pens and highlighters. Tap one to write with it; tap it again to change its colour, width and line.'],
  ['plus', 'Add pen', 'Adds a pen to the row, a copy of the one in use.'],
  ['eraser', 'Stroke eraser', 'Removes every stroke it touches. Images are removed with the lasso.'],
  ['lasso', 'Lasso', 'Draw a loop around strokes or images to select them; then move, resize, rotate, recolour, copy or delete them.'],
  ['rect', 'Shapes', 'Line, arrow, rectangle or ellipse (an ellipse grows from where you start). Tap to use the last shape; hold, or tap again, to pick another.'],
  ['laser', 'Laser pointer', 'Points at things for the people who follow your screen. It fades and is never saved.'],
  ['undo', 'Undo', 'Takes back the last change.'],
  ['redo', 'Redo', 'Puts back what Undo took back.'],
  ['hand', 'Draw with finger', 'On phones: when pressed, one finger draws and two fingers move the page. On every screen it is also in More > Settings.'],
  ['pencil', 'Smooth handwriting', 'More > Settings. Smooths the pen\'s strokes. Off draws and sends the raw points at once, with less live traffic to other screens; it applies from the next stroke.'],
  ['more', 'More', 'Add (paste, image, pin area, pages), View (fit width, reset, the locks of this note, follow), page style (A4 or infinite, background, page numbers), PDF export, and Settings (the panel: finger, pens, palette, gestures, defaults, look, tools, follow, help, version).'],
  ['palette', 'Floating palette', 'Your tools in a circle. A round button you can drag; tap it to open the circle. Double tap the page to bring it there. More > Settings > Palette chooses what is in it: pens, shapes, laser, undo, redo, image, pin, paste, follow, finger, add page and colour. Hold an item to see its name.'],
  ['palette', 'Side bar', 'Tools in a slim column on the screen edge away from your writing hand, for the thumb of the free hand: one tap picks. Side bar: More > Settings > Palette > Style. Left is for right-handed writers (Side: Left or Right). Drag the grip at the top to move it; the tab at the bottom hides it to a thin handle.'],
  ['math', 'Solve maths', 'On the selection bar. Reads the selected handwriting as maths, lets you check and fix it, solves it with an AI model and puts the result next to it. Check the results: they are worked out by the model, not computed. Each user sets their own API key in Settings > Maths solver; the service and models are set on the admin page.'],
  ['follow', 'Follow', 'Shows what the screen that moved last shows, for example the iPad on a projector. The status dot (top right, also in the notes list) opens a menu of your other screens: Open here shows the note a screen has open and follows it; Show this note there makes that screen open this note and follow this one.'],
];

const LIST: [string, string, string][] = [
  ['gear', 'Settings', 'On the list of notes. Opens the Settings panel on the right (the whole screen on a phone) with the settings of this device: "Draw with finger", then Pens, Palette, Gestures, Defaults for notes, Look, Tools and Follow (tap a row to go in, tap the name at the top left to go back), the maths solver, this help and the version with "Check for update". Done closes it; so does Esc. In a note the same panel is More > Settings. "Admin page" opens the page for devices, users and pairing codes in a new tab; only the owner sees it, and only when the server knows its address.'],
  ['more', 'Note actions', 'The \u22ef button on a note in the list: rename ("Add date" puts the note creation date at the start of the title, e.g. 26-12-07), move to a folder, delete, A4 pages or infinite canvas, background, and PDF export. Export first fetches the latest changes from the server.'],
  ['share', 'Share', 'Only with more than one user. "Share\u2026" in a note\'s \u22ef menu, or the Share button on a folder: pick a user and Read or Write. Notes shared with you are in "Shared with me"; a read-only note shows "Read only" and cannot be changed.'],
];

const GESTURES: [string, string][] = [
  ['Pen (Apple Pencil)', 'Writes with the tool you picked. The flat end erases. The side button of a laptop pen erases while held, or runs its action from Settings > Gestures. Apple Pencil double tap and squeeze do not reach web pages, so they cannot be used.'],
  ['One finger', 'Moves the page up, down and sideways. With "Draw with finger" on, one finger draws instead.'],
  ['Two fingers', 'Move the page, and pinch to zoom.'],
  ['Tap with two fingers', 'Undo (by default).'],
  ['Tap with three fingers', 'Redo (by default).'],
  ['Double tap the page', 'By default brings the floating palette there (when it is on in the Floating style; the side bar ignores it); with the mouse, a double click. Not with a pen, and not while "Draw with finger" is on (then it is two dots; drag the button instead).'],
  ['Swipe left or right', 'One finger sideways. Nothing by default. It works only while "Scroll up and down only" is on, so the page does not move.'],
  ['Settings > Gestures', 'Picks what each tap, swipe and the pen side button does: undo, redo, pen or eraser, last tool, eraser, lasso, laser, arrow, shape, palette, fit width or Follow. A short label at the top names what happened.'],
  ['Settings > Defaults', 'Open at fit width, Lock zoom and Scroll up and down only for every note. A switch in a note\'s More > View gives that note its own value. Page numbers in new notes: notes made on this device start with page numbers (More > Page style switches them per note). Open at fit width is for a note this device has not opened yet; later it opens where you left it.'],
  ['Settings > Look', 'Colours: Warm paper (cream paper, soft desk, dark blue active tool), Calm (white paper, light blue active tool), Dark (dark pages, black ink shows light, other ink a little lighter; the stored colours stay) or Auto (Warm paper by day, Dark by night, as the device is set). Bar: Full width, or Floating, where Back and the tools are two separate panels over the page. On a phone the bar is always full width. Kept per device; PDF export stays white.'],
  ['Settings > Logo', 'Shows a small logo (PNG or SVG) in the bottom right corner while a note is open, for lectures and screen sharing. On this device only; it is not in the note or the PDF, and the pen writes through it.'],
  ['Settings > Tools', 'After one shape, or one eraser stroke, go back to the pen you used before, or stay on the tool. Laser trail: how long the laser pointer stays before it fades (1 to 5 s), also on the screens that follow.'],
  ['Fit width', 'In the More menu, under View. Fits the page to the screen width; tap it again to go back.'],
  ['Hold a button', 'Shows the name of the button.'],
];

const KEYS: [string, string][] = [
  ['Ctrl+Z (Cmd+Z)', 'Undo.'],
  ['Ctrl+Shift+Z, Ctrl+Y', 'Redo.'],
  ['Ctrl+C, Ctrl+X, Ctrl+V', 'Copy, cut and paste the selection. Paste also takes an image from the system clipboard.'],
  ['Ctrl+A', 'Selects everything on the page in view, or on the whole infinite canvas.'],
  ['Delete, Backspace', 'Deletes the selection (strokes and images).'],
  ['Esc', 'Clears the selection (when no menu is open).'],
  ['1 to 9', 'Picks pen 1 to 9 of the row.'],
  ['E, L, S, P, H', 'Eraser, lasso, shape (the last one used), laser pointer, highlighter (the first one in the row).'],
  ['F', 'Turns Follow on or off.'],
  ['0, Ctrl+0', 'Fit width, as in the More menu.'],
  ['Ctrl+=, Ctrl+-', 'Zoom in and out around the middle of the screen.'],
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
      h('h3', {}, 'Notes list'),
      h('dl', {}, ...LIST.flatMap(([ic, name, text]) => [h('dt', {}, icon(ic), name), h('dd', {}, text)])),
      h('h3', {}, 'Gestures'),
      h('dl', {}, ...GESTURES.flatMap(([name, text]) => [h('dt', {}, name), h('dd', {}, text)])),
      h('h3', {}, 'Keyboard shortcuts'),
      h('p', {}, 'In a note, on a laptop. They do nothing while you type in a box or while a dialog is open. The button titles show them too.'),
      h('dl', {}, ...KEYS.flatMap(([name, text]) => [h('dt', {}, name), h('dd', {}, text)])),
      h('p', { class: 'help-foot' }, 'Selected items get their own bar: colours, width and line, copy, cut, duplicate, pin, mirror and delete. Hold any of its buttons to see its name.')));
  document.body.append(page);
  addEventListener('keydown', key);
}

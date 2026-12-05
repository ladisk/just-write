// The look of this device (Settings > Look): colours and the shape of the note's toolbar, kept in
// localStorage like the other per-device settings (device.ts). Its own small module, because the
// app start applies it before the first paint.

export type Colours = 'warm' | 'calm';
export type BarShape = 'full' | 'float';
export const colours = (): Colours => localStorage.getItem('jw-colours') === 'calm' ? 'calm' : 'warm';
export const barShape = (): BarShape => localStorage.getItem('jw-bar') === 'float' ? 'float' : 'full';
/** What the ink canvas draws, per colour set: the desk around the pages, the paper, its lines and dots. The CSS variables of the same sets are in style.css. */
export const PAPER: Record<Colours, { desk: string; paper: string; line: string; dot: string; shadow: string }> = {
  warm: { desk: '#e9e4db', paper: '#fffdf8', line: '#e6dfd2', dot: '#b9ae9a', shadow: '#5a4a3030' },
  calm: { desk: '#e8eaee', paper: '#ffffff', line: '#dfe6f3', dot: '#a9b1bf', shadow: '#00000028' },
};
/** Puts the look of this device on the page as body classes; called at start, before the first paint. */
export function applyLook() {
  const c = document.body.classList, k = colours();
  c.toggle('look-warm', k === 'warm'); c.toggle('look-calm', k === 'calm'); c.toggle('bar-float', barShape() === 'float');
}
/** Saves a change of look and shows it at once (an open note repaints its ink on the event). */
export function setLookChoice(change: { colours?: Colours; bar?: BarShape }) {
  if (change.colours) localStorage.setItem('jw-colours', change.colours);
  if (change.bar) localStorage.setItem('jw-bar', change.bar);
  applyLook();
  dispatchEvent(new Event('jw-look'));
}

// The logo in the bottom right corner of an open note (Settings > Logo), for lectures and screen
// sharing. Per device, in localStorage: `jw-logo` (on/off) and `jw-logo-img` (a small PNG data URL).
// A plain <img> over the canvas that takes no pointer input; never part of the note or its PDF.

const ON = 'jw-logo', IMG = 'jw-logo-img';
/** Kept size in px: sharp at 40 CSS px high on a 3x or 4x screen. */
const MAX_W = 1280, MAX_H = 160;

export const logoImage = () => localStorage.getItem(IMG);
export const logoOn = () => !!logoImage() && localStorage.getItem(ON) === 'on';
export function setLogoOn(on: boolean) { localStorage.setItem(ON, on ? 'on' : 'off'); showLogo(); }
export function removeLogo() { localStorage.removeItem(IMG); localStorage.removeItem(ON); showLogo(); }

/** Puts the logo of this device into the open note's <img class="logo">, or hides it; nothing on the notes list. */
export function showLogo() {
  const el = document.querySelector<HTMLImageElement>('img.logo');
  if (!el) return;
  const on = logoOn();
  if (on) el.src = logoImage()!; else el.removeAttribute('src');
  el.hidden = !on;
}

/** Scales a picked PNG or SVG down to a small PNG, keeps it and switches the logo on. Throws if it cannot be read or kept. */
export async function pickLogo(file: Blob) {
  const url = URL.createObjectURL(file);
  try {
    const im = new Image();
    im.src = url;
    await im.decode();
    const w = im.naturalWidth, h = im.naturalHeight;
    if (!w || !h) throw new Error('the image has no size');
    // an SVG is drawn at the full kept size, a PNG is never scaled up
    const fit = Math.min(MAX_W / w, MAX_H / h), k = file.type === 'image/svg+xml' ? fit : Math.min(1, fit);
    const cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.round(w * k)); cv.height = Math.max(1, Math.round(h * k));
    const g = cv.getContext('2d')!;
    g.imageSmoothingQuality = 'high';
    g.drawImage(im, 0, 0, cv.width, cv.height);
    localStorage.setItem(IMG, cv.toDataURL('image/png'));
  } finally { URL.revokeObjectURL(url); }
  setLogoOn(true);
}

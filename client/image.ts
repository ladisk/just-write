// Image insert: scales a picked or pasted image down on the device before it is stored and
// uploaded (longest side at most 2000 px; JPEG at quality 0.85, PNG only for images with
// transparency). Loaded on first use. The pure functions are tested in tests/image.test.ts.

export const MAX_SIDE = 2000, QUALITY = 0.85;

/** Size after scaling w x h down so the longest side is at most `max` (never up). */
export function fitSize(w: number, h: number, max = MAX_SIDE): [number, number] {
  const k = Math.min(1, max / Math.max(w, h));
  return [Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))];
}

/** PNG only when the image has transparency (a JPEG never has); everything else becomes JPEG. */
export const outputType = (inputType: string, hasAlpha: boolean): 'image/png' | 'image/jpeg' =>
  hasAlpha && inputType !== 'image/jpeg' ? 'image/png' : 'image/jpeg';

/** Whether RGBA pixel data has a pixel that is not fully opaque. */
export function anyAlpha(d: ArrayLike<number>) {
  for (let i = 3; i < d.length; i += 4) if (d[i] < 255) return true;
  return false;
}

/**
 * Size in pt for an image of w x h px placed in a view of vw x vh pt: 2 px per pt (as a sharp
 * screen shows it), at most 60 % of the view and at most `maxW` wide.
 */
export function placeSize(w: number, h: number, vw: number, vh: number, maxW: number): [number, number] {
  const k = Math.min(0.5, 0.6 * vw / w, 0.6 * vh / h, maxW / w);
  return [Math.round(w * k * 100) / 100, Math.round(h * k * 100) / 100];
}

const encode = (cv: HTMLCanvasElement, type: string) =>
  new Promise<Blob>((res, rej) => cv.toBlob(b => b ? res(b) : rej(new Error('could not encode the image')), type, QUALITY));

/** Decodes, scales down and encodes an image file. */
export async function prepareImage(file: Blob): Promise<{ bytes: ArrayBuffer; type: string; w: number; h: number }> {
  const bm = await createImageBitmap(file);
  const [w, h] = fitSize(bm.width, bm.height);
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  const g = cv.getContext('2d')!;
  g.drawImage(bm, 0, 0, w, h);
  bm.close();
  const alpha = file.type !== 'image/jpeg' && anyAlpha(g.getImageData(0, 0, w, h).data);
  const type = outputType(file.type, alpha);
  const blob = await encode(cv, type);
  cv.width = cv.height = 0;   // frees the canvas memory at once (iPad Safari)
  return { bytes: await blob.arrayBuffer(), type, w, h };
}

/** Any image file as PNG bytes (for the PDF export of WebP or GIF files). */
export async function toPng(bytes: ArrayBuffer, type: string): Promise<Uint8Array> {
  const bm = await createImageBitmap(new Blob([bytes], { type }));
  const cv = document.createElement('canvas');
  cv.width = bm.width; cv.height = bm.height;
  cv.getContext('2d')!.drawImage(bm, 0, 0);
  bm.close();
  const out = new Uint8Array(await (await encode(cv, 'image/png')).arrayBuffer());
  cv.width = cv.height = 0;
  return out;
}

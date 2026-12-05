// Ink colours on the dark page (look.ts): only the screen maps them; the stored colour stays.
import { afterEach, describe, expect, it } from 'vitest';
import { darkInk, setDarkInk, shown } from '../client/look.ts';

const lum = (c: string) => {
  const f = (v: number) => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  const [r, g, b] = [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16));
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};
const hue = (c: string) => {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16));
  return Math.atan2(Math.sqrt(3) * (g - b), 2 * r - g - b);
};

describe('dark ink colours', () => {
  afterEach(() => setDarkInk(false));

  it('shows black and near-black as near-white', () => {
    expect(darkInk('#111111')).toBe('#ececec');
    expect(darkInk('#000')).toBe('#ececec');
    expect(darkInk('#1d2026')).toBe('#ececec');
  });
  it('lightens other dark colours just enough, keeping the hue', () => {
    for (const c of ['#1a56db', '#d92d20', '#7c3aed', '#92400e', '#4b5563']) {
      const d = darkInk(c);
      expect(d).not.toBe(c);
      expect(lum(d)).toBeGreaterThanOrEqual(0.22);
      expect(lum(d)).toBeLessThan(0.25);                       // just enough, not washed out
      expect(Math.abs(hue(d) - hue(c))).toBeLessThan(0.03);
    }
  });
  it('leaves bright colours and other notations unchanged', () => {
    for (const c of ['#facc15', '#16a34a', '#86efac', '#ffffff', 'rgb(0,0,0)']) expect(darkInk(c)).toBe(c);
  });
  it('keeps an alpha suffix', () => {
    expect(darkInk('#111111cc')).toBe('#ecececcc');
  });
  it('maps only in the dark look, and caches per colour', () => {
    expect(shown('#111111')).toBe('#111111');
    setDarkInk(true);
    const a = shown('#1a56db');
    expect(a).toBe(darkInk('#1a56db'));
    expect(shown('#1a56db')).toBe(a);
  });
  it('never changes the stored colour', () => {
    setDarkInk(true);
    const stroke = { tool: 'pen', color: '#111111', w: 1, p: [0, 0, 1, 1] };
    shown(stroke.color);
    expect(stroke.color).toBe('#111111');
  });
});

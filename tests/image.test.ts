import { describe, expect, it } from 'vitest';
import { anyAlpha, fitSize, outputType, placeSize } from '../client/image.ts';

describe('image downscale', () => {
  it('scales the longest side to 2000 px, never up', () => {
    expect(fitSize(4032, 3024)).toEqual([2000, 1500]);
    expect(fitSize(3024, 4032)).toEqual([1500, 2000]);
    expect(fitSize(800, 600)).toEqual([800, 600]);
    expect(fitSize(10000, 3)).toEqual([2000, 1]);
  });

  it('keeps PNG only for images with transparency', () => {
    expect(outputType('image/png', true)).toBe('image/png');
    expect(outputType('image/png', false)).toBe('image/jpeg');
    expect(outputType('image/webp', true)).toBe('image/png');
    expect(outputType('image/jpeg', true)).toBe('image/jpeg');
    expect(anyAlpha([0, 0, 0, 255, 1, 1, 1, 255])).toBe(false);
    expect(anyAlpha([0, 0, 0, 255, 1, 1, 1, 254])).toBe(true);
  });

  it('places an image at 2 px per pt, within 60 % of the view and the page width', () => {
    expect(placeSize(400, 200, 595, 800, 476)).toEqual([200, 100]);
    expect(placeSize(2000, 1500, 595, 800, 476)).toEqual([357, 267.75]);   // 60 % of the view width
    expect(placeSize(1000, 4000, 595, 800, 476)).toEqual([120, 480]);       // 60 % of the view height
  });
});

import { expect, test } from 'vitest';
import { shapePoints } from '../client/ink.ts';

const box = (p: number[]) => {
  const xs = p.filter((_, i) => i % 2 === 0), ys = p.filter((_, i) => i % 2 === 1);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)].map(v => Math.round(v));
};

test('an ellipse grows from its centre (the pen-down point) out to the pen', () => {
  expect(box(shapePoints('ellipse', 100, 100, 150, 140))).toEqual([50, 60, 150, 140]);
  expect(box(shapePoints('ellipse', 100, 100, 50, 60))).toEqual([50, 60, 150, 140]);
});

test('nearly round becomes a circle around the pen-down point', () => {
  expect(box(shapePoints('ellipse', 100, 100, 150, 148))).toEqual([51, 51, 149, 149]);
});

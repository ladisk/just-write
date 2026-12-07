import { expect, test } from 'vitest';
import { withDate } from '../client/note-meta.ts';

const d = new Date(2026, 11, 7, 9, 30).getTime();
test('withDate puts the date first and replaces one already there', () => {
  expect(withDate('analitična dinamika', d)).toBe('26-12-07 analitična dinamika');
  expect(withDate('26-10-22 analitična dinamika', d)).toBe('26-12-07 analitična dinamika');
  expect(withDate('Untitled', d)).toBe('26-12-07 ');
  expect(withDate('', d)).toBe('26-12-07 ');
});

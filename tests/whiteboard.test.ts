// Which note ids are whiteboards, and when the pair screen warns about a browser tab on iOS.
import { describe, expect, it } from 'vitest';
import { isWhiteboard } from '../shared/ops.ts';
import { iosBrowserTab } from '../client/pair.ts';

describe('isWhiteboard', () => {
  it('knows the first user\'s board and the other users\' boards', () => {
    expect(isWhiteboard('whiteboard')).toBe(true);
    expect(isWhiteboard('whiteboard-u1a2b3c4d5')).toBe(true);
  });
  it('refuses other notes', () => {
    expect(isWhiteboard('whiteboards')).toBe(false);
    expect(isWhiteboard('my-whiteboard')).toBe(false);
    expect(isWhiteboard('n1')).toBe(false);
  });
});

describe('iosBrowserTab', () => {
  const IPAD = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15';
  const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)';
  it('is true in a tab on an iPad or iPhone', () => {
    expect(iosBrowserTab(IPAD, 5, false)).toBe(true);
    expect(iosBrowserTab(IPHONE, 5, false)).toBe(true);
  });
  it('is false in the home screen app, and on a Mac or Linux', () => {
    expect(iosBrowserTab(IPAD, 5, true)).toBe(false);
    expect(iosBrowserTab(IPAD, 0, false)).toBe(false);
    expect(iosBrowserTab('Mozilla/5.0 (X11; Linux x86_64)', 0, false)).toBe(false);
  });
});

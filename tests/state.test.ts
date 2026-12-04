import { describe, expect, it } from 'vitest';
import { Layout, PAGE_H, makeId, parseId, validOp, type Op } from '../shared/ops.ts';
import { NoteState, pageLayout } from '../shared/state.ts';

const add = (id: string, x = 10): Op => ({ id, t: 'add', stroke: { tool: 'pen', color: '#111111', w: 1.6, p: [x, 20, x + 5, 25] } });
const del = (id: string, ids: string[]): Op => ({ id, t: 'del', ids });
const undel = (id: string, ids: string[]): Op => ({ id, t: 'undel', ids });
const visible = (s: NoteState) => s.visible().map(e => e.id).sort();

describe('NoteState', () => {
  it('adds, deletes and undeletes strokes', () => {
    const s = new NoteState();
    expect(s.apply(add('a:1'))).toEqual([{ id: 'a:1', visible: true }]);
    s.apply(add('a:2'));
    expect(s.apply(del('a:3', ['a:1']))).toEqual([{ id: 'a:1', visible: false }]);
    expect(visible(s)).toEqual(['a:2']);
    expect(s.apply(undel('a:4', ['a:1']))).toEqual([{ id: 'a:1', visible: true }]);
    expect(visible(s)).toEqual(['a:1', 'a:2']);
  });

  it('ignores an op applied twice', () => {
    const s = new NoteState();
    const ops = [add('a:1'), del('a:2', ['a:1']), undel('a:3', ['a:1']), del('a:4', ['a:1'])];
    s.applyAll(ops);
    expect(s.applyAll(ops)).toEqual([]);
    expect(visible(s)).toEqual([]);
    s.applyAll([...ops].reverse());
    expect(visible(s)).toEqual([]);
  });

  it('gives the same result for any order of ops from different devices', () => {
    const ops: Op[] = [
      add('a:1'), add('b:1'), add('a:2'),
      del('b:2', ['a:1']), del('a:3', ['a:1', 'b:1']),   // both delete a:1
      undel('a:4', ['a:1', 'b:1']),                       // a undoes its delete: a:1 stays deleted by b
      del('b:3', ['a:2']), undel('b:4', ['a:2']),
    ];
    const expected = (() => { const s = new NoteState(); s.applyAll(ops); return visible(s); })();
    expect(expected).toEqual(['a:2', 'b:1']);
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let k = 0; k < 200; k++) {
      const shuffled = [...ops].sort(() => rnd() - 0.5);
      const s = new NoteState();
      s.applyAll(shuffled);
      expect(visible(s)).toEqual(expected);
    }
  });

  it('tracks the highest counter per device', () => {
    const s = new NoteState();
    s.applyAll([add('a:3'), add('a:1'), add('b:7'), del('a:9', ['b:7'])]);
    expect(s.have()).toEqual({ a: 9, b: 7 });
  });

  it('draws in arrival order', () => {
    const s = new NoteState();
    s.applyAll([add('b:5'), add('a:1'), add('c:2')]);
    expect(s.visible().map(e => e.id)).toEqual(['b:5', 'a:1', 'c:2']);
  });
});

describe('op ids', () => {
  it('makes and parses ids', () => {
    expect(makeId('ipad', 12)).toBe('ipad:12');
    expect(parseId('ipad:12')).toEqual({ device: 'ipad', n: 12 });
    expect(parseId('my-laptop_2:1')).toEqual({ device: 'my-laptop_2', n: 1 });
  });
  it('rejects malformed ids', () => {
    for (const bad of ['ipad', ':3', 'ipad:', 'ipad:0', 'ipad:-1', 'ipad:1.5', 'ipad:01', 'a/b:1', '../x:1', 5, null])
      expect(parseId(bad)).toBeNull();
  });
  it('validates ops', () => {
    expect(validOp(add('a:1'))).toEqual(add('a:1'));
    expect(validOp({ id: 'a:1', t: 'add', stroke: { tool: 'pen', color: 'red', w: 1, p: [1, 2] } })).toBeNull();
    expect(validOp({ id: 'a:1', t: 'add', stroke: { tool: 'pen', color: '#111111', w: 1, p: [1] } })).toBeNull();
    expect(validOp({ id: 'a:1', t: 'del', ids: [] })).toBeNull();
    expect(validOp({ id: 'a:1', t: 'del', ids: ['b:2'], extra: 1 })).toEqual({ id: 'a:1', t: 'del', ids: ['b:2'] });
    expect(validOp({ id: 'a:1', t: 'move' })).toBeNull();
    expect(validOp({ id: 'a:1', t: 'move', ids: ['b:1'], dx: 1, dy: -2 })).toEqual({ id: 'a:1', t: 'move', ids: ['b:1'], dx: 1, dy: -2 });
    expect(validOp({ id: 'a:1', t: 'move', ids: ['b:1'], dx: NaN, dy: 0 })).toBeNull();
    expect(validOp({ id: 'a:1', t: 'recolor', ids: ['b:1'], color: '#d92d20' })).toMatchObject({ t: 'recolor' });
    expect(validOp({ id: 'a:1', t: 'recolor', ids: ['b:1'], color: 'red' })).toBeNull();
    const sha = 'a'.repeat(64);
    expect(validOp({ id: 'a:1', t: 'img', img: { asset: sha, x: 1, y: 2, w: 3, h: 4 } })).toMatchObject({ t: 'img' });
    expect(validOp({ id: 'a:1', t: 'img', img: { asset: 'x', x: 1, y: 2, w: 3, h: 4 } })).toBeNull();
    expect(validOp({ id: 'a:1', t: 'page', page: 2, h: 500, bg: { asset: sha, n: 0 } })).toEqual({ id: 'a:1', t: 'page', page: 2, h: 500, bg: { asset: sha, n: 0 } });
    expect(validOp({ id: 'a:1', t: 'page', page: 2, bg: null })).toEqual({ id: 'a:1', t: 'page', page: 2, bg: null });
    expect(validOp({ id: 'a:1', t: 'page', page: -1, h: 500 })).toBeNull();
    expect(validOp({ id: 'a:1', t: 'page', page: 1 })).toBeNull();
  });
});

const move = (id: string, ids: string[], dx: number, dy: number): Op => ({ id, t: 'move', ids, dx, dy });
const recolor = (id: string, ids: string[], color: string): Op => ({ id, t: 'recolor', ids, color });
const shuffle = (ops: Op[], seed: number) => {
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  return [...ops].sort(() => rnd() - 0.5);
};
const snapshot = (s: NoteState) => s.visible().map(e => [e.id, e.stroke?.color, e.stroke?.p.join(','), e.img?.x, e.img?.y]).sort();

describe('move, recolor, img, page', () => {
  it('moves strokes; undo is a move back', () => {
    const s = new NoteState();
    s.apply(add('a:1'));
    expect(s.apply(move('a:2', ['a:1'], 5, -3.3))).toEqual([{ id: 'a:1', visible: true }]);
    expect(s.get('a:1')!.stroke!.p).toEqual([15, 16.7, 20, 21.7]);
    s.apply(move('a:3', ['a:1'], -5, 3.3));
    expect(s.get('a:1')!.stroke!.p).toEqual([10, 20, 15, 25]);
  });

  it('recolours; the last op in id order wins, undo is a new recolour', () => {
    const s = new NoteState();
    s.applyAll([add('a:1'), recolor('a:2', ['a:1'], '#d92d20')]);
    expect(s.get('a:1')!.stroke!.color).toBe('#d92d20');
    s.apply(recolor('a:3', ['a:1'], '#111111'));   // undo
    expect(s.get('a:1')!.stroke!.color).toBe('#111111');
    expect(s.apply(recolor('b:2', ['a:1'], '#16a34a'))).toEqual([]);   // older than a:3: loses
    expect(s.get('a:1')!.stroke!.color).toBe('#111111');
  });

  it('gives the same result for any order of moves, recolours, deletes and images', () => {
    const sha = 'b'.repeat(64);
    const ops: Op[] = [
      add('a:1'), add('b:1', 40), { id: 'b:2', t: 'img', img: { asset: sha, x: 0, y: 0, w: 10, h: 10 } },
      move('a:2', ['a:1', 'b:1'], 1.11, 2.22), move('b:3', ['a:1', 'b:2'], -0.07, 0.03), move('a:5', ['a:1'], 0.1, 0.2),
      recolor('a:3', ['a:1'], '#d92d20'), recolor('b:4', ['a:1', 'b:1'], '#16a34a'), recolor('a:6', ['b:1'], '#1a56db'),
      del('a:4', ['b:1']), undel('a:7', ['b:1']),
    ];
    const ref = new NoteState(); ref.applyAll(ops);
    const want = snapshot(ref);
    expect(ref.get('a:1')!.stroke!.color).toBe('#16a34a');   // b:4 is after a:3
    expect(ref.get('b:1')!.stroke!.color).toBe('#1a56db');
    expect(ref.get('a:1')!.stroke!.p).toEqual([11.14, 22.45, 16.14, 27.45]);
    expect(ref.get('b:2')!.img).toMatchObject({ x: -0.07, y: 0.03 });
    for (let k = 1; k < 200; k++) {
      const s = new NoteState(); s.applyAll(shuffle(ops, k));
      expect(snapshot(s)).toEqual(want);
    }
  });

  it('moves and recolours that arrive before the stroke still apply', () => {
    const s = new NoteState();
    s.applyAll([move('b:1', ['a:1'], 10, 0), recolor('b:2', ['a:1'], '#d92d20')]);
    expect(s.apply(add('a:1'))).toEqual([{ id: 'a:1', visible: true }]);
    expect(s.get('a:1')!.stroke).toMatchObject({ color: '#d92d20', p: [20, 20, 25, 25] });
  });

  it('ignores unknown op types', () => {
    const s = new NoteState();
    s.apply(add('a:1'));
    expect(s.apply({ id: 'a:2', t: 'future', ids: ['a:1'] } as any)).toEqual([]);
    expect(visible(s)).toEqual(['a:1']);
    expect(s.have()).toEqual({ a: 2 });
  });

  it('page settings: last op wins, null clears, pages shift the layout', () => {
    const s = new NoteState(), bg = { asset: 'c'.repeat(64), n: 3 };
    expect(s.apply({ id: 'a:2', t: 'page', page: 1, h: 400, bg })).toEqual([{ page: 1 }]);
    s.apply({ id: 'a:1', t: 'page', page: 1, h: 600 });   // older
    expect(s.page(1)).toEqual({ h: 400, bg });
    expect(s.pagesSet()).toBe(2);
    const L = pageLayout(s, -Infinity);
    expect(L.count).toBe(2);
    expect(L.top(1)).toBe(24 + PAGE_H + 24);
    expect(L.top(2)).toBe(24 + PAGE_H + 24 + 400 + 24);
    expect(L.pageAt(L.top(1) + 399)).toBe(1);
    expect(pageLayout(s, L.top(1) + 10).count).toBe(3);   // one empty page after ink
    s.apply({ id: 'a:3', t: 'page', page: 1, h: null, bg: null });
    expect(s.page(1)).toEqual({});
    expect(s.pagesSet()).toBe(0);
  });

  it('layout without own heights matches the first version', () => {
    const L = new Layout(3, () => undefined);
    expect(L.tops).toEqual([24, 24 + 866, 24 + 2 * 866]);
    expect(L.pageAt(24 + 866 - 1)).toBe(0);
    expect(L.pageAt(5000)).toBe(5);
  });
});

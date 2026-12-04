import { describe, expect, it } from 'vitest';
import { Layout, PAGE_H, cleanGap, dashPattern, makeId, parseId, validOp, type Op } from '../shared/ops.ts';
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
    expect(s.apply({ id: 'a:2', t: 'page', page: 1, h: 400, bg })).toEqual([{ page: 1 }, { layout: true }]);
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

const xform = (id: string, ids: string[], m: number[]): Op => ({ id, t: 'xform', ids, m: m as any });
const style = (id: string, ids: string[], f: { w?: number; dash?: any; gap?: number | null }): Op => ({ id, t: 'style', ids, ...f });
const full = (s: NoteState) => s.visible().map(e => [e.id, e.stroke?.w, e.stroke?.dash ?? '', e.stroke?.p.join(','), e.img && JSON.stringify(e.img)]).sort();
const rot90 = [0, 1, -1, 0, 0, 0];

describe('xform, style, dash', () => {
  it('xform maps the points; width stays; undo is the inverse matrix', async () => {
    const { invM } = await import('../shared/ops.ts');
    const s = new NoteState();
    s.apply(add('a:1'));   // [10, 20, 15, 25], w 1.6
    expect(s.apply(xform('a:2', ['a:1'], [2, 0, 0, 2, -10, -20]))).toEqual([{ id: 'a:1', visible: true }]);
    expect(s.get('a:1')!.stroke).toMatchObject({ w: 1.6, p: [10, 20, 20, 30] });
    const m = [0.8660254, 0.5, -0.5, 0.8660254, 3.21, -7.5];
    s.apply(xform('a:3', ['a:1'], m));
    s.apply(xform('a:4', ['a:1'], invM(m as any)));
    expect(s.get('a:1')!.stroke!.p).toEqual([10, 20, 20, 30]);
  });

  it('moves and xforms apply in id order, whatever the arrival order', () => {
    const sha = 'd'.repeat(64);
    const ops: Op[] = [
      add('a:1'), add('b:1', 40), { id: 'b:2', t: 'img', img: { asset: sha, x: 0, y: 0, w: 10, h: 20 } },
      move('a:2', ['a:1', 'b:1'], 1.11, 2.22), xform('b:3', ['a:1', 'b:2'], rot90), move('a:5', ['a:1'], 0.1, 0.2),
      xform('a:6', ['a:1', 'b:1'], [-1, 0, 0, 1, 50, 0]), move('b:7', ['b:1', 'b:2'], -3, 4),
      style('a:3', ['a:1'], { w: 4 }), style('b:4', ['a:1', 'b:1'], { dash: 'dot' }), style('a:8', ['b:1'], { dash: null, w: 2.5 }),
    ];
    const ref = new NoteState(); ref.applyAll(ops);
    const want = full(ref);
    // a:1: move (1.11, 2.22), rot90, move (0.1, 0.2), mirror x -> 50 - x
    const p0 = [10 + 1.11, 20 + 2.22], r = [-p0[1] + 0.1, p0[0] + 0.2];
    expect(ref.get('a:1')!.stroke!.p.slice(0, 2)).toEqual([Math.round((50 - r[0]) * 100) / 100, Math.round(r[1] * 100) / 100]);
    expect(ref.get('a:1')!.stroke).toMatchObject({ w: 4, dash: 'dot' });
    expect(ref.get('b:1')!.stroke).toMatchObject({ w: 2.5 });
    expect(ref.get('b:1')!.stroke!.dash).toBeUndefined();
    expect(ref.get('b:2')!.img).toEqual({ asset: sha, x: -23, y: 4, w: 20, h: 10 });   // rotated bounds, then moved
    for (let k = 1; k < 200; k++) {
      const s = new NoteState(); s.applyAll(shuffle(ops, k));
      expect(full(s)).toEqual(want);
    }
  });

  it('notes with moves only give the same points as before xform existed', () => {
    const s = new NoteState();
    s.applyAll([add('a:1'), move('a:2', ['a:1'], 0.07, 0.01), move('b:1', ['a:1'], 0.1, 0.2), move('a:3', ['a:1'], 0.13, -0.11)]);
    expect(s.get('a:1')!.stroke!.p).toEqual([10.3, 20.1, 15.3, 25.1]);
  });

  it('style: last op in id order wins per field; undo restores old values', () => {
    const s = new NoteState();
    s.applyAll([add('a:1'), style('a:2', ['a:1'], { w: 5, dash: 'dash' })]);
    expect(s.get('a:1')!.stroke).toMatchObject({ w: 5, dash: 'dash' });
    expect(s.apply(style('b:1', ['a:1'], { w: 9 }))).toEqual([]);   // older
    s.apply(style('a:3', ['a:1'], { w: 1.6, dash: null }));          // undo
    expect(s.get('a:1')!.stroke!.w).toBe(1.6);
    expect('dash' in s.get('a:1')!.stroke!).toBe(false);
  });

  it('keeps the dash of a stroke; old strokes have none', () => {
    const s = new NoteState();
    s.apply({ id: 'a:1', t: 'add', stroke: { tool: 'pen', color: '#111111', w: 1, p: [0, 0, 5, 5], dash: 'dashdot' } });
    s.apply(add('a:2'));
    expect(s.get('a:1')!.stroke!.dash).toBe('dashdot');
    expect('dash' in s.get('a:2')!.stroke!).toBe(false);
  });

  it('validates the new fields and ops', () => {
    const st = { tool: 'pen', color: '#111111', w: 1, p: [1, 2] };
    expect(validOp({ id: 'a:1', t: 'add', stroke: { ...st, dash: 'dot' } })).toMatchObject({ stroke: { dash: 'dot' } });
    expect('dash' in (validOp({ id: 'a:1', t: 'add', stroke: { ...st, dash: 'wavy' } }) as any).stroke).toBe(false);
    expect(validOp({ id: 'a:1', t: 'xform', ids: ['b:1'], m: [1, 0, 0, 1, 5, 5] })).toEqual({ id: 'a:1', t: 'xform', ids: ['b:1'], m: [1, 0, 0, 1, 5, 5] });
    expect(validOp({ id: 'a:1', t: 'xform', ids: ['b:1'], m: [1, 0, 0, 0, 5, 5] })).toBeNull();   // flat
    expect(validOp({ id: 'a:1', t: 'xform', ids: ['b:1'], m: [1, 0, 0, 1, 5] })).toBeNull();
    expect(validOp({ id: 'a:1', t: 'xform', ids: ['b:1'], m: [1, 0, 0, 1, NaN, 0] })).toBeNull();
    expect(validOp({ id: 'a:1', t: 'style', ids: ['b:1'], w: 3 })).toEqual({ id: 'a:1', t: 'style', ids: ['b:1'], w: 3 });
    expect(validOp({ id: 'a:1', t: 'style', ids: ['b:1'], dash: null })).toEqual({ id: 'a:1', t: 'style', ids: ['b:1'], dash: null });
    expect(validOp({ id: 'a:1', t: 'style', ids: ['b:1'] })).toBeNull();
    expect(validOp({ id: 'a:1', t: 'style', ids: ['b:1'], w: 0 })).toBeNull();
    expect(validOp({ id: 'a:1', t: 'style', ids: ['b:1'], dash: 'x' })).toBeNull();
  });

  it('dashPattern: gap scales only the gaps; default and 1 are the old pattern', () => {
    expect(dashPattern('dash', 2)).toEqual([12, 9]);
    expect(dashPattern('dash', 2, 1)).toEqual([12, 9]);
    expect(dashPattern('dash', 2, 2)).toEqual([12, 18]);
    expect(dashPattern('dot', 2, 0.5)).toEqual([0.01, 3.5]);
    expect(dashPattern('dashdot', 2, 2)).toEqual([12, 14, 0.01, 14]);
    expect(dashPattern(undefined, 2, 3)).toEqual([]);
  });

  it('gap: clean, validate, style set / undo / order independence', () => {
    expect(cleanGap(9)).toBe(4);
    expect(cleanGap(0.1)).toBe(0.5);
    expect(cleanGap(1.26)).toBe(1.3);
    expect(cleanGap('2')).toBeUndefined();
    const st = { tool: 'pen', color: '#111111', w: 1, p: [1, 2], dash: 'dash' };
    expect(validOp({ id: 'a:1', t: 'add', stroke: { ...st, gap: 2.04 } })).toMatchObject({ stroke: { gap: 2 } });
    expect(validOp({ id: 'a:1', t: 'add', stroke: { ...st, gap: 99 } })).toMatchObject({ stroke: { gap: 4 } });
    expect('gap' in (validOp({ id: 'a:1', t: 'add', stroke: { ...st, gap: 'x' } }) as any).stroke).toBe(false);
    expect(validOp({ id: 'a:1', t: 'style', ids: ['b:1'], gap: 2 })).toEqual({ id: 'a:1', t: 'style', ids: ['b:1'], gap: 2 });
    expect(validOp({ id: 'a:1', t: 'style', ids: ['b:1'], gap: null })).toEqual({ id: 'a:1', t: 'style', ids: ['b:1'], gap: null });
    expect(validOp({ id: 'a:1', t: 'style', ids: ['b:1'], gap: 'x' })).toBeNull();
    expect(validOp({ id: 'a:1', t: 'style', ids: ['b:1'], gap: 0 })).toMatchObject({ gap: 0.5 });

    const ops = [add('a:1'), style('a:2', ['a:1'], { dash: 'dash', gap: 2 }), style('a:3', ['a:1'], { gap: 3 })];
    const s = new NoteState(), r = new NoteState();
    s.applyAll(ops); r.applyAll([...ops].reverse());
    expect(s.get('a:1')!.stroke!.gap).toBe(3);
    expect(r.get('a:1')!.stroke!.gap).toBe(3);
    expect(s.apply(style('b:2', ['a:1'], { gap: 1.5 }))).toEqual([]);   // older than a:3
    s.apply(style('a:4', ['a:1'], { gap: null }));                      // undo to the default
    expect('gap' in s.get('a:1')!.stroke!).toBe(false);
    expect(s.get('a:1')!.stroke!.dash).toBe('dash');
  });

  it('xform and style before the stroke arrives still apply', () => {
    const s = new NoteState();
    s.applyAll([xform('b:1', ['a:1'], [1, 0, 0, 1, 10, 0]), style('b:2', ['a:1'], { dash: 'dash' })]);
    s.apply(add('a:1'));
    expect(s.get('a:1')!.stroke).toMatchObject({ dash: 'dash', p: [20, 20, 25, 25] });
  });
});

import { describe, expect, it } from 'vitest';
import { makeId, parseId, validOp, type Op } from '../shared/ops.ts';
import { NoteState } from '../shared/state.ts';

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
  });
});

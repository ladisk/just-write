// Pages that can be inserted, duplicated and deleted: order independence, undo, and old notes
// (with and without `page` ops) shown exactly as before.
import { describe, expect, it } from 'vitest';
import { GAP, INS_TOP, PAGE_H, validOp, type Op } from '../shared/ops.ts';
import { NoteState, pageLayout } from '../shared/state.ts';

const P = PAGE_H + GAP;
const add = (id: string, y: number, pg?: string): Op =>
  ({ id, t: 'add', stroke: { tool: 'pen', color: '#111111', w: 1.6, p: [100, y, 150, y + 10] }, ...(pg && { pg }) });
const ins = (id: string, after: string): Op => ({ id, t: 'pgins', after });
const pdel = (id: string, pages: string[]): Op => ({ id, t: 'pgdel', pages });
const pundel = (id: string, pages: string[]): Op => ({ id, t: 'pgundel', pages });
const note = (ops: Op[]) => { const s = new NoteState(); s.applyAll(ops); return s; };
const firstY = (s: NoteState, id: string) => s.get(id)!.stroke!.p[1];
/** Everything shown: items with their points, and the pages. */
const shown = (s: NoteState) => JSON.stringify({
  items: s.visible().map(e => [e.id, e.stroke?.p.join(',')]).sort(),
  pages: s.layout().ids, tops: s.layout().tops, n: s.exportCount(),
});

let seed = 11;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const shuffle = <T>(a: T[]) => [...a].sort(() => rnd() - 0.5);

describe('old notes', () => {
  it('show the same pages and points as before, also with page ops and moves', () => {
    for (let k = 0; k < 60; k++) {
      const ops: Op[] = [];
      let n = 1;
      const ids: string[] = [];
      for (let i = 0; i < 1 + Math.floor(rnd() * 12); i++) { const id = `a:${n++}`; ids.push(id); ops.push(add(id, rnd() * 6 * P)); }
      if (rnd() < 0.6) ops.push({ id: `a:${n++}`, t: 'page', page: Math.floor(rnd() * 4), h: 200 + Math.round(rnd() * 900) });
      if (rnd() < 0.3) ops.push({ id: `a:${n++}`, t: 'page', page: Math.floor(rnd() * 8), bg: { asset: 'a'.repeat(64), n: 0 } });
      if (rnd() < 0.5) ops.push({ id: `a:${n++}`, t: 'move', ids: [ids[0]], dx: 3, dy: rnd() * 2 * P });
      if (rnd() < 0.4) ops.push({ id: `a:${n++}`, t: 'del', ids: [ids[ids.length - 1]] });
      const s = note(ops);
      let maxY = -Infinity;
      for (const e of s.visible()) {
        expect(e).toBe(s.frame(e.id));   // no offset: the very same entry
        for (let i = 1; i < e.stroke!.p.length; i += 2) maxY = Math.max(maxY, e.stroke!.p[i]);
      }
      const old = pageLayout(s, maxY), L = s.layout();
      expect(L.count).toBe(old.count);
      expect(L.tops).toEqual(old.tops);
      expect(L.heights).toEqual(old.heights);
      expect(s.exportCount()).toBe(Math.max(1, s.pagesSet(), maxY === -Infinity ? 0 : old.pageAt(maxY) + 1));
    }
  });

  it('an empty note has one page', () => {
    expect(note([]).layout().ids).toEqual(['#0']);
  });
});

describe('page structure', () => {
  it('an inserted page moves the pages below it down', () => {
    const s = note([add('a:1', 100), add('a:2', GAP + P + 100)]);
    expect(s.layout().ids).toEqual(['#0', '#1', '#2']);
    expect(s.apply(ins('a:3', '#0'))).toEqual([{ layout: true }]);
    expect(s.layout().ids).toEqual(['#0', 'a:3', '#1', '#2']);
    expect(firstY(s, 'a:1')).toBe(100);
    expect(firstY(s, 'a:2')).toBe(GAP + 2 * P + 100);
    // a stroke on the new page is placed relative to INS_TOP
    s.apply(add('a:4', INS_TOP + 50, 'a:3'));
    expect(firstY(s, 'a:4')).toBe(GAP + P + 50);
  });

  it('pages inserted after the same page: the newest comes first', () => {
    const s = note([add('a:1', 100), ins('a:2', '#0'), ins('b:3', '#0'), ins('a:4', 'a:2')]);
    expect(s.layout().ids).toEqual(['#0', 'b:3', 'a:2', 'a:4', '#1']);
  });

  it('a deleted page takes its items with it; the pages below move up; undo brings it back', () => {
    const s = note([add('a:1', 100), add('a:2', GAP + P + 100), add('a:3', GAP + 2 * P + 100)]);
    s.apply(pdel('a:4', ['#1']));
    expect(s.layout().ids).toEqual(['#0', '#2', '#3']);
    expect(s.visible().map(e => e.id)).toEqual(['a:1', 'a:3']);
    expect(firstY(s, 'a:3')).toBe(GAP + P + 100);
    s.apply(pundel('a:5', ['#1']));
    expect(s.layout().ids).toEqual(['#0', '#1', '#2', '#3']);
    expect(firstY(s, 'a:3')).toBe(GAP + 2 * P + 100);
  });

  it('two devices delete the same page; one undo does not bring it back', () => {
    const s = note([add('a:1', GAP + P + 100), pdel('a:2', ['#1']), pdel('b:2', ['#1']), pundel('a:3', ['#1'])]);
    expect(s.visible()).toEqual([]);
  });

  it('keeps one empty page after the last page with ink or inserted', () => {
    const s = note([ins('a:1', '#0')]);
    expect(s.layout().ids).toEqual(['#0', 'a:1', '#1']);
    s.apply(add('a:2', INS_TOP + 100, 'a:1'));
    expect(s.layout().ids).toEqual(['#0', 'a:1', '#1']);
    expect(s.exportCount()).toBe(2);
    s.apply(pdel('a:3', ['a:1']));
    expect(s.layout().ids).toEqual(['#0']);
  });

  it('never has no pages', () => {
    const s = note([pdel('a:1', ['#0'])]);
    expect(s.layout().ids).toEqual(['#1']);
  });

  it('items of a page that is not known yet wait for it', () => {
    const s = new NoteState();
    expect(s.apply(add('b:5', INS_TOP + 10, 'a:9'))).toEqual([]);
    expect(s.visible()).toEqual([]);
    s.apply(ins('a:9', '#0'));
    expect(s.visible().map(e => e.id)).toEqual(['b:5']);
  });

  it('placeAt gives the page under a point and its frame; the new item shows at that point', () => {
    const s = note([add('a:1', 100), add('a:2', GAP + P + 100), ins('a:3', '#0'), pdel('a:4', ['#0'])]);
    expect(s.layout().ids).toEqual(['a:3', '#1', '#2']);
    let n = 10;
    for (const Y of [30, GAP + 400, GAP + P + 20, GAP + P + 600, GAP + 2 * P + 5, GAP + 5 * P + 5]) {
      const at = s.placeAt(Y), id = `a:${n++}`;
      s.apply(add(id, Y - at.off, at.pg));
      expect(firstY(s, id)).toBeCloseTo(Y, 6);
      expect(s.ownerOf(id)).toBe(at.page);
    }
    expect(s.placeAt(30).pg).toBe('a:3');
  });

  it('gives the same result in any order', () => {
    const ops: Op[] = [
      add('a:1', 100), add('a:2', GAP + P + 100), add('b:1', GAP + 2 * P + 300),
      ins('a:3', '#0'), add('a:4', INS_TOP + 40, 'a:3'),
      ins('b:4', '#0'), ins('b:5', 'a:3'), add('b:6', INS_TOP + 70, 'b:5'),
      pdel('a:5', ['#1']), pdel('b:7', ['b:4']), pundel('a:6', ['#1']), pdel('a:7', ['#2']),
      { id: 'b:8', t: 'move', ids: ['a:4'], dx: 5, dy: 900 },
      { id: 'a:8', t: 'del', ids: ['a:1'] },
      { id: 'b:9', t: 'page', page: 0, h: 500 },
    ];
    const want = shown(note(ops));
    expect(JSON.parse(want).pages).toEqual(['#0', 'a:3', 'b:5', '#1', '#3']);
    for (let k = 0; k < 300; k++) expect(shown(note(shuffle(ops)))).toBe(want);
  });

  it('a stroke moved below its page stays where it was put', () => {
    const s = note([add('a:1', 100), ins('a:2', '#0'), add('a:3', INS_TOP + 100, 'a:2')]);
    s.apply({ id: 'a:4', t: 'move', ids: ['a:3'], dx: 0, dy: P });
    expect(firstY(s, 'a:3')).toBe(GAP + 2 * P + 100);   // on #1 now, still a page of a:2
    expect(s.ownerOf('a:3')).toBe('a:2');
  });
});

describe('page ops', () => {
  it('validates pgins, pgdel and pg', () => {
    expect(validOp(ins('a:1', '#3'))).toEqual(ins('a:1', '#3'));
    expect(validOp(ins('a:1', 'b:7'))).toEqual(ins('a:1', 'b:7'));
    for (const bad of ['3', '#03', '#-1', '#99999', 'x', null]) expect(validOp({ id: 'a:1', t: 'pgins', after: bad })).toBeNull();
    expect(validOp(pdel('a:1', ['#0', 'b:2']))).toEqual(pdel('a:1', ['#0', 'b:2']));
    expect(validOp({ id: 'a:1', t: 'pgundel', pages: [] })).toBeNull();
    expect(validOp(add('a:2', 5, 'b:1'))).toEqual(add('a:2', 5, 'b:1'));
    expect(validOp(add('a:2', 5, '#1'))).toBeNull();
    expect(validOp({ id: 'a:2', t: 'img', img: { asset: 'a'.repeat(64), x: 1, y: 2, w: 3, h: 4 }, pg: 'b:1' }))
      .toMatchObject({ pg: 'b:1' });
    const tinted = (tint: unknown) => ({ id: 'a:3', t: 'img', img: { asset: 'a'.repeat(64), x: 1, y: 2, w: 3, h: 4, tint } });
    expect(validOp(tinted('#1a2B3c'))).toMatchObject({ img: { tint: '#1a2B3c' } });
    for (const bad of ['red', '#12', '#12345g', 5, null]) expect(validOp(tinted(bad))).toBeNull();
    expect('tint' in (validOp({ id: 'a:3', t: 'img', img: { asset: 'a'.repeat(64), x: 1, y: 2, w: 3, h: 4 } }) as any).img).toBe(false);
  });
});

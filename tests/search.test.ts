import { describe, expect, it } from 'vitest';
import { fold } from '../shared/ops.ts';

describe('fold (search text)', () => {
  it('ignores accents and case', () => {
    expect(fold('Analitična')).toBe('analiticna');
    expect(fold('ANALITIČNA mehanika')).toContain(fold('analiticna'));
    expect(fold('Šolsko leto, ŽIČNICA, Ćevapi')).toBe('solsko leto, zicnica, cevapi');
    expect(fold('Über Résumé naïve')).toBe('uber resume naive');
  });
  it('spells letters that do not decompose in plain letters', () => {
    expect(fold('Đuro Łódź Ørsted Straße Æther')).toBe('duro lodz orsted strasse aether');
  });
  it('keeps the same text when there is nothing to fold', () => {
    expect(fold('vaja 1/2 - 3')).toBe('vaja 1/2 - 3');
  });
});

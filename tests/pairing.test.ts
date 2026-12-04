// Pairing codes (format, expiry, single use, never stored in plain) and the rate limits.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ALPHABET, CODE_MS, Limiter, deviceId, newCode, normalizeCode, redeem } from '../server/pairing.ts';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'jw-pair-')); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('pairing codes', () => {
  it('are 8 symbols of a 30-symbol alphabet, shown as XXXX-XXXX, and stored only as a hash', () => {
    expect(ALPHABET).toHaveLength(30);
    expect(ALPHABET).not.toMatch(/[01ILOU]/);
    const { code } = newCode(dir, 'owner');
    expect(code).toMatch(new RegExp(`^[${ALPHABET}]{4}-[${ALPHABET}]{4}$`));
    expect(readFileSync(join(dir, 'pairing.json'), 'utf8')).not.toContain(code.replace('-', ''));
  });

  it('accepts lower case, spaces and no dash; refuses other symbols', () => {
    expect(normalizeCode('abcd-efgh')).toBe('ABCDEFGH');
    expect(normalizeCode(' AB CD EF GH ')).toBe('ABCDEFGH');
    expect(normalizeCode('ABCD-EFG')).toBe(null);
    expect(normalizeCode('ABCD-EFG0')).toBe(null);
    expect(normalizeCode(42)).toBe(null);
  });

  it('works once, for its user', () => {
    const { code } = newCode(dir, 'ub');
    expect(redeem(dir, 'nope')).toBe(null);
    expect(redeem(dir, code.toLowerCase())).toBe('ub');
    expect(redeem(dir, code)).toBe(null);
  });

  it('expires after 10 minutes', () => {
    const t = 1_000_000;
    const { code, expires } = newCode(dir, 'owner', t);
    expect(expires).toBe(t + CODE_MS);
    expect(redeem(dir, code, t + CODE_MS)).toBe(null);
    const b = newCode(dir, 'owner', t);
    expect(redeem(dir, b.code, t + CODE_MS - 1)).toBe('owner');
  });

  it('device ids from names are safe for file names', () => {
    expect(deviceId('iPad Safari')).toMatch(/^ipad-safari-[a-z0-9]{4}$/);
    expect(deviceId('../../etc')).toMatch(/^etc-[a-z0-9]{4}$/);
    expect(deviceId('Čšž')).toMatch(/^csz-[a-z0-9]{4}$/);
    expect(deviceId('***')).toMatch(/^device-[a-z0-9]{4}$/);
  });
});

describe('rate limits', () => {
  it('allows 10 attempts per IP per 10 minutes', () => {
    const l = new Limiter(), t = 5_000_000;
    for (let i = 0; i < 10; i++) expect(l.allow('1.2.3.4', t + i)).toBe(true);
    expect(l.allow('1.2.3.4', t + 11)).toBe(false);
    expect(l.allow('5.6.7.8', t + 11)).toBe(true);
    expect(l.allow('1.2.3.4', t + CODE_MS + 1)).toBe(true);
  });

  it('slows every attempt down once many failed, one at a time, and refuses a long queue', async () => {
    const l = new Limiter(), waits: number[] = [];
    l.sleep = async ms => { waits.push(ms); };
    expect(l.delay()).toBe(0);
    for (let i = 0; i < 20; i++) l.fail();
    expect(l.delay()).toBe(0);
    for (let i = 0; i < 4; i++) l.fail();
    expect(l.delay()).toBe(2000);
    expect(await l.run(() => 'ok')).toBe('ok');
    expect(waits).toEqual([2000]);
    for (let i = 0; i < 100; i++) l.fail();
    expect(l.delay()).toBe(10_000);   // at most 10 s
    // twenty may wait; the next one is refused
    l.sleep = () => new Promise(() => {});
    for (let i = 0; i < 20; i++) expect(l.run(() => 1)).not.toBe(null);
    expect(l.run(() => 1)).toBe(null);
  });

  it('failures older than the window no longer count', () => {
    const l = new Limiter(), t = 9_000_000;
    for (let i = 0; i < 30; i++) l.fail(t);
    expect(l.delay(t + 1)).toBe(5000);
    expect(l.delay(t + CODE_MS)).toBe(0);
  });
});

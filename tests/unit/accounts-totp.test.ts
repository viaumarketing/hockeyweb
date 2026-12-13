import { describe, expect, it } from 'vitest';
import {
  backupsLeft, base32, checkCode, codeAt, grouped, hashBackupCodes, hotp, newBackupCodes, newSecret, normBackup,
  otpauthUrl, stepAt, unbase32, useBackupCode,
} from '@/lib/accounts/totp';

const RFC_KEY = Buffer.from('12345678901234567890', 'ascii');

describe('base32', () => {
  it('round-trips and matches RFC 4648', () => {
    expect(base32(RFC_KEY)).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(base32(Buffer.from('foobar'))).toBe('MZXW6YTBOI');
    expect(unbase32('MZXW6YTBOI').toString()).toBe('foobar');
    expect(unbase32('gezd gnbv-gy3t qojq gezd gnbv gy3t qojq')).toEqual(RFC_KEY);
  });
  it('refuses characters outside the alphabet', () => {
    expect(() => unbase32('ABC1')).toThrow();
  });
});

describe('HOTP (RFC 4226 appendix D)', () => {
  const want = ['755224', '287082', '359152', '969429', '338314', '254676', '287922', '162583', '399871', '520489'];
  it.each(want.map((code, counter) => [counter, code]))('counter %i → %s', (counter, code) => {
    expect(hotp(RFC_KEY, counter as number)).toBe(code);
  });
});

describe('TOTP (RFC 6238 appendix B, SHA-1, 8 digits)', () => {
  const vectors: [number, string][] = [
    [59, '94287082'], [1111111109, '07081804'], [1111111111, '14050471'],
    [1234567890, '89005924'], [2000000000, '69279037'], [20000000000, '65353130'],
  ];
  it.each(vectors)('T=%i → %s', (t, code) => {
    expect(hotp(RFC_KEY, Math.floor(t / 30), 8)).toBe(code);
  });
  it('also gives the SHA-256 and SHA-512 vectors', () => {
    expect(hotp(Buffer.from('12345678901234567890123456789012'), Math.floor(59 / 30), 8, 'sha256')).toBe('46119246');
    expect(hotp(Buffer.from('1234567890123456789012345678901234567890123456789012345678901234'), Math.floor(59 / 30), 8, 'sha512')).toBe('90693936');
  });
});

describe('checkCode', () => {
  const secret = newSecret();
  const at = 1_765_000_000_000;
  it('takes the current code and its neighbours, and returns the step', () => {
    expect(checkCode(secret, codeAt(secret, at), { at })).toBe(stepAt(at));
    expect(checkCode(secret, codeAt(secret, at - 30_000), { at })).toBe(stepAt(at) - 1);
    expect(checkCode(secret, codeAt(secret, at + 30_000), { at })).toBe(stepAt(at) + 1);
    expect(checkCode(secret, codeAt(secret, at - 90_000), { at })).toBeNull();
  });
  it('ignores spaces and refuses anything but six digits', () => {
    const c = codeAt(secret, at);
    expect(checkCode(secret, `${c.slice(0, 3)} ${c.slice(3)}`, { at })).toBe(stepAt(at));
    expect(checkCode(secret, 'abcdef', { at })).toBeNull();
    expect(checkCode(secret, '12345', { at })).toBeNull();
    expect(checkCode(null, c, { at })).toBeNull();
    expect(checkCode('not base32!', c, { at })).toBeNull();
  });
  it('makes each code work once (replay protection)', () => {
    const step = stepAt(at);
    expect(checkCode(secret, codeAt(secret, at), { at, last: step })).toBeNull();
    expect(checkCode(secret, codeAt(secret, at), { at, last: step - 1 })).toBe(step);
    // a later code still works after an earlier one was used
    expect(checkCode(secret, codeAt(secret, at + 30_000), { at, last: step })).toBe(step + 1);
  });
});

describe('setup helpers', () => {
  it('makes 160-bit secrets', () => {
    const s = newSecret();
    expect(s).toMatch(/^[A-Z2-7]{32}$/);
    expect(unbase32(s)).toHaveLength(20);
  });
  it('groups the key for typing and builds the otpauth link', () => {
    expect(grouped('JBSWY3DPEHPK3PXP')).toBe('JBSW Y3DP EHPK 3PXP');
    const u = otpauthUrl('JBSWY3DPEHPK3PXP', 'fan@example.com', 'Hockey: Web');
    expect(u).toBe('otpauth://totp/Hockey%20Web:fan%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=Hockey%20Web');
  });
});

describe('backup codes', () => {
  it('are ten, readable and unique', () => {
    const codes = newBackupCodes();
    expect(codes).toHaveLength(10);
    for (const c of codes) expect(c).toMatch(/^[a-hjkmnp-z2-9]{5}-[a-hjkmnp-z2-9]{5}$/);
    expect(new Set(codes).size).toBe(10);
    expect(normBackup(' ABCDE-fghij ')).toBe('abcdefghij');
  });
  it('are stored hashed and each works once', async () => {
    const codes = newBackupCodes(3);
    const stored = await hashBackupCodes(codes);
    expect(stored.join(' ')).not.toContain(codes[0].replace('-', ''));
    expect(backupsLeft(stored)).toBe(3);
    const left = await useBackupCode(stored, codes[1].toUpperCase());
    expect(left).toHaveLength(2);
    expect(await useBackupCode(left, codes[1])).toBeNull();
    expect(await useBackupCode(left, codes[0])).toHaveLength(1);
    expect(await useBackupCode(stored, 'wrong-codes')).toBeNull();
    expect(await useBackupCode([], codes[0])).toBeNull();
    expect(await useBackupCode(null, codes[0])).toBeNull();
  });
});

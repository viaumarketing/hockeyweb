// Sealing secrets (src/lib/crypto/seal.ts): the key as hex or base64, a round trip, and every way a
// sealed value must refuse to open (another key, other words, a changed byte).
import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { isSealed, keyId, parseKey, seal, SealError, sealedKeyId, sealWith, unseal, unsealWith } from '@/lib/crypto/seal';

const key = Buffer.alloc(32, 7);
const other = Buffer.alloc(32, 9);

describe('the key', () => {
  it('reads 32 bytes written as hex or base64', () => {
    const k = randomBytes(32);
    expect(parseKey(k.toString('hex'))?.equals(k)).toBe(true);
    expect(parseKey(k.toString('hex').toUpperCase())?.equals(k)).toBe(true);
    expect(parseKey(k.toString('base64'))?.equals(k)).toBe(true);
    expect(parseKey(k.toString('base64url'))?.equals(k)).toBe(true);
    expect(parseKey(`  ${k.toString('base64')}\n`)?.equals(k)).toBe(true);
  });

  it('refuses anything that isn’t 32 bytes', () => {
    expect(parseKey(undefined)).toBeNull();
    expect(parseKey('')).toBeNull();
    expect(parseKey('secret')).toBeNull();
    expect(parseKey(randomBytes(16).toString('hex'))).toBeNull();
    expect(parseKey(randomBytes(31).toString('base64'))).toBeNull();
    expect(parseKey(randomBytes(33).toString('base64'))).toBeNull();
    expect(parseKey('z'.repeat(64))).toBeNull();
  });

  it('has a short fingerprint', () => {
    expect(keyId(key)).toMatch(/^[0-9a-f]{8}$/);
    expect(keyId(key)).not.toBe(keyId(other));
  });
});

describe('sealing and opening', () => {
  it('opens what it sealed, and never seals the same way twice', () => {
    const a = sealWith(key, 'EAAB-page-token ✓', 'social-token');
    const b = sealWith(key, 'EAAB-page-token ✓', 'social-token');
    expect(a).not.toBe(b);
    expect(a).not.toContain('page-token');
    expect(isSealed(a)).toBe(true);
    expect(sealedKeyId(a)).toBe(keyId(key));
    expect(unsealWith(key, a, 'social-token')).toBe('EAAB-page-token ✓');
    expect(unsealWith([other, key], b, 'social-token')).toBe('EAAB-page-token ✓');
    expect(unsealWith(key, sealWith(key, ''))).toBe('');
  });

  it('refuses another key, other words and a changed byte', () => {
    const s = sealWith(key, 'secret', 'social-token');
    expect(() => unsealWith(other, s, 'social-token')).toThrow(/another key/);
    expect(() => unsealWith(key, s, 'social-oauth')).toThrow(SealError);
    expect(() => unsealWith(key, s)).toThrow(SealError);
    const parts = s.split('.');
    const data = Buffer.from(parts[4], 'base64url');
    data[0] ^= 1;
    parts[4] = data.toString('base64url');
    expect(() => unsealWith(key, parts.join('.'), 'social-token')).toThrow(/changed/);
    expect(() => unsealWith(key, 'plain text')).toThrow(/isn’t sealed/);
    expect(isSealed('v1.abc')).toBe(false);
  });
});

describe('with ENCRYPTION_KEY', () => {
  const was = process.env.ENCRYPTION_KEY;
  afterEach(() => {
    if (was === undefined) delete process.env.ENCRYPTION_KEY;
    else process.env.ENCRYPTION_KEY = was;
  });

  it('seals with the key from the environment', async () => {
    process.env.ENCRYPTION_KEY = key.toString('base64');
    const s = await seal('x-token', 'social-token');
    expect(sealedKeyId(s)).toBe(keyId(key));
    expect(await unseal(s, 'social-token')).toBe('x-token');
    expect(unsealWith(key, s, 'social-token')).toBe('x-token');
  });

  it('says so when ENCRYPTION_KEY isn’t a 32-byte key', async () => {
    process.env.ENCRYPTION_KEY = 'too-short';
    await expect(seal('x')).rejects.toThrow(/ENCRYPTION_KEY must be 32 bytes/);
  });
});

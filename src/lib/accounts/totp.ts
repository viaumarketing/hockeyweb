// Two-step sign-in codes: the six digits a phone app shows (Google Authenticator, Microsoft
// Authenticator, 1Password, Authy…), by the standard every one of them follows (RFC 6238: a new
// code every 30 seconds from a secret the app and the platform share), and backup codes for a lost
// phone. Written with node:crypto alone.
import { createHmac, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';

// Base32 (RFC 4648), the way the apps take a secret: "JBSWY3DPEHPK3PXP"
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32(buf: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const b of buf) {
    value = ((value << 8) | b) & 0xffff;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function unbase32(s: string): Buffer {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of String(s).toUpperCase().replace(/[\s=-]/g, '')) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error('Not a base32 secret');
    value = ((value << 5) | i) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** The code for one counter value (RFC 4226). */
export function hotp(key: Uint8Array, counter: number, digits = 6, algorithm: 'sha1' | 'sha256' | 'sha512' = 'sha1'): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = createHmac(algorithm, key).update(msg).digest();
  const o = h[h.length - 1] & 15;
  const n = (((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 10 ** digits;
  return String(n).padStart(digits, '0');
}

/** Seconds each code lasts. */
export const STEP = 30;
export const stepAt = (ms: number) => Math.floor(ms / 1000 / STEP);
export const codeAt = (secret: string, ms = Date.now()) => hotp(unbase32(secret), stepAt(ms));

/**
 * The time step of the code typed, when it is right: now's, or the one just before or after (a
 * phone's clock a little off, a code typed as it changed). A code works once: a step at or before
 * the last one used doesn't count. Every step is checked, so a right code takes as long as a wrong one.
 */
export function checkCode(secret: string | null | undefined, code: unknown, opts: { at?: number; last?: number | null } = {}): number | null {
  const c = String(code ?? '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(c) || !secret) return null;
  let key: Buffer;
  try {
    key = unbase32(secret);
  } catch {
    return null;
  }
  const now = stepAt(opts.at ?? Date.now());
  const last = opts.last ?? null;
  let hit: number | null = null;
  for (const s of [now - 1, now, now + 1]) {
    const same = timingSafeEqual(Buffer.from(hotp(key, s)), Buffer.from(c));
    if (same && (last == null || s > last) && hit == null) hit = s;
  }
  return hit;
}

export const newSecret = () => base32(randomBytes(20));

/** For typing into the app by hand: "JBSW Y3DP EHPK 3PXP". */
export const grouped = (secret: string) => String(secret).replace(/(.{4})(?=.)/g, '$1 ');

/** What the QR code holds: the app lists the account under the issuer's name. */
export function otpauthUrl(secret: string, account: string, issuer: string): string {
  const iss = String(issuer || 'HockeyWeb').replace(/:/g, '').trim() || 'HockeyWeb';
  // SHA-1, six digits and 30 seconds are every app's defaults, so they are left out: a shorter
  // link makes a smaller QR code, easier to scan
  return `otpauth://totp/${encodeURIComponent(iss)}:${encodeURIComponent(account)}?secret=${secret}&issuer=${encodeURIComponent(iss)}`;
}

// ---- backup codes ----
// Ten, each works once, for signing in without the phone. Kept hashed (like a password), so the
// list in the database is no use to anyone who copies it. Each stored entry is "salt$hash"; one
// list shares a salt, so a code typed is hashed once and compared with every entry.

/** No 0/o or 1/i/l to mix up. */
const CODE_CHARS = 'abcdefghjkmnpqrstuvwxyz23456789';
export const BACKUP_COUNT = 10;

export function newBackupCodes(n = BACKUP_COUNT): string[] {
  return Array.from({ length: n }, () => {
    let s = '';
    for (const b of randomBytes(10)) s += CODE_CHARS[b % CODE_CHARS.length];
    return `${s.slice(0, 5)}-${s.slice(5)}`;
  });
}

export const normBackup = (c: unknown) => String(c ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
function scrypt(code: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCb(code, salt, 32, SCRYPT, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

export async function hashBackupCodes(codes: string[]): Promise<string[]> {
  const salt = randomBytes(16);
  const s = salt.toString('base64url');
  return Promise.all(codes.map(async c => `${s}$${(await scrypt(normBackup(c), salt)).toString('base64url')}`));
}

export const backupsLeft = (stored: string[] | null | undefined) => (Array.isArray(stored) ? stored.length : 0);

/** A backup code typed: the list without it when it is one of them, otherwise null. */
export async function useBackupCode(stored: string[] | null | undefined, code: unknown): Promise<string[] | null> {
  const c = normBackup(code);
  if (c.length !== 10 || !Array.isArray(stored) || !stored.length) return null;
  const salt = String(stored[0]).split('$')[0];
  if (!salt) return null;
  const h = await scrypt(c, Buffer.from(salt, 'base64url'));
  let found = -1;
  stored.forEach((entry, i) => {
    const [s, hash] = String(entry).split('$');
    if (s !== salt || !hash) return;
    const want = Buffer.from(hash, 'base64url');
    // every entry is compared, so where a code sits in the list doesn't show in the time taken
    if (want.length === h.length && timingSafeEqual(want, h) && found < 0) found = i;
  });
  return found < 0 ? null : stored.filter((_, i) => i !== found);
}

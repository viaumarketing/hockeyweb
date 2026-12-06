'use strict';
// Two-step sign-in: the six-digit codes a phone app shows (Google Authenticator, Microsoft
// Authenticator, 1Password, Authy...), by the standard every one of them follows (RFC 6238: a new
// code every 30 seconds from a secret the app and the site share), and the backup codes for a
// lost phone.
const crypto = require('crypto');
const { promisify } = require('util');
const scrypt = promisify(crypto.scrypt);

// Base32 (RFC 4648), the way the apps take the secret: "JBSWY3DPEHPK3PXP"
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32(buf) {
  let bits = 0, value = 0, out = '';
  for (const b of buf) {
    value = ((value << 8) | b) & 0xffff;
    bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
function unbase32(s) {
  let bits = 0, value = 0;
  const out = [];
  for (const ch of String(s).toUpperCase().replace(/[\s=-]/g, '')) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error('Not a base32 secret');
    value = ((value << 5) | i) & 0xffff;
    bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

// The code for one counter value (RFC 4226)
function hotp(key, counter, digits = 6) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', key).update(msg).digest();
  const o = h[h.length - 1] & 15;
  const n = (((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 10 ** digits;
  return String(n).padStart(digits, '0');
}
const STEP = 30;   // seconds a code lasts
const stepAt = ms => Math.floor(ms / 1000 / STEP);
const codeAt = (secret, ms = Date.now()) => hotp(unbase32(secret), stepAt(ms));

// The time step of the code typed, when it's right: now's, or the one just before or after (a
// phone's clock a little off, a code typed as it changed). A code works once: a step at or before
// the last one used doesn't count.
function check(secret, code, { at = Date.now(), last = null } = {}) {
  const c = String(code == null ? '' : code).replace(/\s/g, '');
  if (!/^\d{6}$/.test(c) || !secret) return null;
  const key = unbase32(secret), now = stepAt(at);
  let hit = null;
  for (const s of [now - 1, now, now + 1]) {
    // every step is checked, so a right code takes as long as a wrong one
    if (crypto.timingSafeEqual(Buffer.from(hotp(key, s)), Buffer.from(c)) && (last == null || s > last) && hit == null) hit = s;
  }
  return hit;
}

const newSecret = () => base32(crypto.randomBytes(20));
// for typing into the app by hand: "JBSW Y3DP EHPK 3PXP"
const grouped = secret => String(secret).replace(/(.{4})(?=.)/g, '$1 ');
// What the QR code holds: the app adds the account under the league's name
function otpauth(secret, account, issuer) {
  const iss = String(issuer || 'League office').replace(/:/g, '').trim() || 'League office';
  return `otpauth://totp/${encodeURIComponent(iss)}:${encodeURIComponent(account)}?secret=${secret}&issuer=${encodeURIComponent(iss)}`;
}

// Backup codes: ten, each works once, for signing in without the phone. Kept hashed (like a
// password), so the list in the database is no use to anyone who copies it.
const CODE_CHARS = 'abcdefghjkmnpqrstuvwxyz23456789';   // no 0/o, 1/i/l to mix up
const BACKUP_COUNT = 10;
function newBackupCodes(n = BACKUP_COUNT) {
  return Array.from({ length: n }, () => {
    let s = '';
    for (const b of crypto.randomBytes(10)) s += CODE_CHARS[b % CODE_CHARS.length];
    return `${s.slice(0, 5)}-${s.slice(5)}`;
  });
}
const normBackup = c => String(c == null ? '' : c).toLowerCase().replace(/[^a-z0-9]/g, '');
async function hashBackups(codes) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hashes = await Promise.all(codes.map(async c => (await scrypt(normBackup(c), salt, 32)).toString('hex')));
  return JSON.stringify({ salt, hashes });
}
const backupsLeft = stored => { try { return JSON.parse(stored).hashes.length; } catch { return 0; } };
// A backup code typed: the list without it when it's one of them, otherwise null
async function useBackup(stored, code) {
  const c = normBackup(code);
  let b;
  try { b = JSON.parse(stored); } catch { return null; }
  if (c.length !== 10 || !b || !Array.isArray(b.hashes) || !b.hashes.length) return null;
  const h = await scrypt(c, b.salt, 32);
  const i = b.hashes.findIndex(x => crypto.timingSafeEqual(Buffer.from(x, 'hex'), h));
  if (i < 0) return null;
  return JSON.stringify({ salt: b.salt, hashes: b.hashes.filter((_, k) => k !== i) });
}

module.exports = { base32, unbase32, hotp, codeAt, check, stepAt, newSecret, grouped, otpauth, newBackupCodes, hashBackups, useBackup, backupsLeft, normBackup, STEP, BACKUP_COUNT };

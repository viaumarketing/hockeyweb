'use strict';
// Two-step sign-in for league office accounts: the codes a phone app shows (RFC 6238), the QR code that
// adds the account to the app (read back here by a reader written from the QR code standard, not from
// the site's own code), backup codes, the code step at sign-in, the league's rule for who must use it,
// and getting back in when the phone is lost.
require('./_env');
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const path = require('path');
const app = require('../server');
const db = require('../src/db');
const totp = require('../src/lib/totp');
const qr = require('../src/lib/qr');
const twostep = require('../src/lib/twostep');
const history = require('../src/lib/history');
const { clearFailedLogins } = require('../src/lib/auth');
const { getSettings } = require('../src/lib/settings');

let base, server;
const cookies = {}, ids = {};
const PW = { admin: 'admin123', scorer: 'score123', deputy: 'deputy-pass-1', timer: 'timer-pass-1' };
const EMAIL = { admin: 'admin@example.com', scorer: 'scorekeeper@example.com', deputy: 'deputy@example.com', timer: 'timer@example.com' };
test.before(async () => {
  await new Promise(r => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
  cookies.admin = (await signIn('admin')).sid;
  // two more office accounts: another league admin, and a scorekeeper
  for (const [k, name, role] of [['deputy', 'Deputy Commissioner', 'admin'], ['timer', 'Penalty Box Timer', 'scorekeeper']]) {
    const r = await form('/admin/users', { email: EMAIL[k], name, password: PW[k], role }, { cookie: cookies.admin });
    assert.equal(r.status, 302);
  }
  for (const k of ['scorer', 'deputy', 'timer']) cookies[k] = (await signIn(k)).sid;
  for (const k of Object.keys(EMAIL)) ids[k] = user(k).id;
});
test.after(() => { server.closeAllConnections(); server.close(); });

let addr = 20;
function request(p, { cookie, headers, ...opt } = {}) {
  return fetch(base + p, { redirect: 'manual', ...opt, headers: { Origin: base, 'X-Forwarded-For': `203.0.113.${addr++ % 250}`, ...(cookie ? { Cookie: cookie } : {}), ...(headers || {}) } });
}
const form = (p, body, opt = {}) => request(p, { method: 'POST', ...opt, headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...(opt.headers || {}) }, body: new URLSearchParams(body).toString() });
const cookieOf = (r, name) => (r.headers.getSetCookie().find(c => c.startsWith(name + '=')) || '').split(';')[0];
const setCookie = (r, name) => r.headers.getSetCookie().find(c => c.startsWith(name + '=')) || '';
const user = k => db.get('SELECT * FROM users WHERE lower(email) = ?', EMAIL[k]);
const apos = "(?:'|&#39;)";
// the page a change went back to, with the message it left
async function flash(r, cookie) {
  assert.equal(r.status, 302);
  const f = cookieOf(r, 'hw_flash');
  const next = await request(r.headers.get('location'), { cookie: [cookie, f].filter(Boolean).join('; ') });
  return next.text();
}
const msgOf = html => ((html.match(/class="alert alert-(?:ok|err)"[^>]*>([^<]*)/) || [])[1] || '').replace(/&#39;/g, "'").replace(/&#34;/g, '"').trim();
// the password: a session, or (with two-step sign-in on) a ticket for the code step
async function signIn(k, { password = PW[k], next } = {}) {
  const r = await form('/login', { email: EMAIL[k], password, ...(next ? { next } : {}) });
  return { r, status: r.status, loc: r.headers.get('location'), sid: cookieOf(r, 'hw_sid'), ticket: cookieOf(r, 'hw_2fa') };
}
const sendCode = (ticket, code, { next, also } = {}) => form('/login/code', { code, ...(next ? { next } : {}) }, { cookie: [ticket, also].filter(Boolean).join('; ') });
// a code the app shows now that hasn't been used yet (the one after the last used, or now's)
function freshCode(k) {
  const u = user(k);
  return totp.hotp(totp.unbase32(u.totp_secret), Math.max(u.totp_step == null ? 0 : u.totp_step + 1, totp.stepAt(Date.now())));
}
// two-step sign-in set up straight away (the pages are tested on their own)
async function turnOn(k) {
  const secret = twostep.start(ids[k]);
  const r = await twostep.confirm(ids[k], totp.codeAt(secret));
  assert.ok(r.codes, r.error);
  return { secret, codes: r.codes };
}
const signedIn = async cookie => (await request('/admin/account', { cookie })).status === 200;
const lastSave = () => history.list({}, 1).saves[0];
const saidOf = s => s.lines.map(l => [l.text, ...l.details.map(d => `${d.label}: ${d.from ?? ''} > ${d.to ?? ''}`)].join(' | ')).join('\n');

// ---------- a QR code reader, written from the standard (ISO/IEC 18004) ----------
// level M, byte mode, versions 1 to 10: where the alignment patterns are, and each version's blocks:
// [error correction codewords per block, data codewords in each block]
const ALIGN = [null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
const LEVEL_M = [null, [10, [16]], [16, [28]], [26, [44]], [18, [32, 32]], [24, [43, 43]], [16, [27, 27, 27, 27]], [18, [31, 31, 31, 31]],
  [22, [38, 38, 39, 39]], [22, [36, 36, 36, 37, 37]], [26, [43, 43, 43, 43, 44]]];
const REMAINDER_BITS = [0, 0, 7, 7, 7, 7, 7, 0, 0, 0, 0];
// i: the row, j: the column
const MASK = [(i, j) => (i + j) % 2 === 0, i => i % 2 === 0, (i, j) => j % 3 === 0, (i, j) => (i + j) % 3 === 0,
  (i, j) => (Math.floor(i / 2) + Math.floor(j / 3)) % 2 === 0, (i, j) => ((i * j) % 2) + ((i * j) % 3) === 0,
  (i, j) => (((i * j) % 2) + ((i * j) % 3)) % 2 === 0, (i, j) => (((i + j) % 2) + ((i * j) % 3)) % 2 === 0];
// BCH codes: the data, then the remainder of dividing it by the generator
function bch(data, dataBits, gen, genBits) {
  let r = data << (genBits - 1);
  for (let b = dataBits + genBits - 2; b >= genBits - 1; b--) if (r & (1 << b)) r ^= gen << (b - genBits + 1);
  return (data << (genBits - 1)) | r;
}
const formatWord = (level, mask) => bch((level << 3) | mask, 5, 0x537, 11) ^ 0x5412;
const versionWord = v => bch(v, 6, 0x1f25, 13);
const EXP = [], LOG = [];
for (let i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; }
const gmul = (a, b) => (a && b ? EXP[(LOG[a] + LOG[b]) % 255] : 0);

function readQR(dark) {
  const size = dark.length, v = (size - 17) / 4, at = (i, j) => (dark[i][j] ? 1 : 0);
  assert.ok(Number.isInteger(v) && v >= 1 && v <= 10, `size ${size}`);
  assert.ok(dark.every(row => row.length === size));
  // finder patterns in three corners, the timing lines between them, the dark module
  for (const [r0, c0] of [[0, 0], [0, size - 7], [size - 7, 0]]) {
    for (let i = 0; i < 7; i++) for (let j = 0; j < 7; j++) {
      const ring = Math.max(Math.abs(i - 3), Math.abs(j - 3));
      assert.equal(at(r0 + i, c0 + j), ring === 2 ? 0 : 1, 'finder pattern');
    }
  }
  for (let k = 8; k < size - 8; k++) { assert.equal(at(6, k), k % 2 === 0 ? 1 : 0, 'timing'); assert.equal(at(k, 6), k % 2 === 0 ? 1 : 0, 'timing'); }
  assert.equal(at(size - 8, 8), 1, 'the dark module');
  // the format information, both copies: error correction level M and the mask
  let f1 = 0, f2 = 0;
  for (let b = 0; b <= 5; b++) f1 |= at(b, 8) << b;
  f1 |= (at(7, 8) << 6) | (at(8, 8) << 7) | (at(8, 7) << 8);
  for (let b = 9; b < 15; b++) f1 |= at(8, 14 - b) << b;
  for (let b = 0; b < 8; b++) f2 |= at(8, size - 1 - b) << b;
  for (let b = 8; b < 15; b++) f2 |= at(size - 15 + b, 8) << b;
  assert.equal(f1, f2, 'both copies of the format information');
  const mask = [0, 1, 2, 3, 4, 5, 6, 7].find(m => formatWord(0, m) === f1);
  assert.ok(mask != null, `format ${f1.toString(16)} is level M with a mask`);
  // version 7 and up: the version information, both copies
  if (v >= 7) {
    let a = 0, b = 0;
    for (let k = 0; k < 18; k++) { a |= at(Math.floor(k / 3), size - 11 + (k % 3)) << k; b |= at(size - 11 + (k % 3), Math.floor(k / 3)) << k; }
    assert.equal(a, versionWord(v), 'version information');
    assert.equal(b, versionWord(v), 'version information, second copy');
  }
  const align = ALIGN[v], last = align[align.length - 1];
  const fixed = (i, j) => {
    if ((i <= 8 && j <= 8) || (i <= 8 && j >= size - 8) || (i >= size - 8 && j <= 8) || i === 6 || j === 6) return true;
    if (v >= 7 && ((i <= 5 && j >= size - 11 && j <= size - 9) || (j <= 5 && i >= size - 11 && i <= size - 9))) return true;
    for (const ci of align) for (const cj of align) {
      if ((ci === 6 && cj === 6) || (ci === 6 && cj === last) || (ci === last && cj === 6)) continue;
      if (Math.abs(i - ci) <= 2 && Math.abs(j - cj) <= 2) return true;
    }
    return false;
  };
  // alignment patterns
  for (const ci of align) for (const cj of align) {
    if ((ci === 6 && cj === 6) || (ci === 6 && cj === last) || (ci === last && cj === 6)) continue;
    for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) assert.equal(at(ci + i, cj + j), Math.max(Math.abs(i), Math.abs(j)) === 1 ? 0 : 1, 'alignment pattern');
  }
  // the data: two columns at a time from the right, up and down, unmasked
  const bits = [];
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const up = ((right + 1) & 2) === 0;
    for (let k = 0; k < size; k++) {
      const i = up ? size - 1 - k : k;
      for (const j of [right, right - 1]) if (!fixed(i, j)) bits.push(at(i, j) ^ (MASK[mask](i, j) ? 1 : 0));
    }
  }
  const [ecLen, lens] = LEVEL_M[v];
  const total = lens.reduce((s, n) => s + n, 0) + ecLen * lens.length;
  assert.equal(bits.length, total * 8 + REMAINDER_BITS[v], 'every codeword in place');
  const cw = Array.from({ length: total }, (_, n) => bits.slice(n * 8, n * 8 + 8).reduce((s, x) => (s << 1) | x, 0));
  // the blocks, interleaved one codeword at a time; each a Reed-Solomon codeword (zero at α^0..α^(n-1))
  const blocks = lens.map(n => ({ n, data: [], ec: [] }));
  let k = 0;
  for (let i = 0; i < Math.max(...lens); i++) for (const b of blocks) if (i < b.n) b.data.push(cw[k++]);
  for (let i = 0; i < ecLen; i++) for (const b of blocks) b.ec.push(cw[k++]);
  for (const b of blocks) {
    for (let i = 0; i < ecLen; i++) {
      let s = 0;
      for (const c of [...b.data, ...b.ec]) s = gmul(s, EXP[i]) ^ c;
      assert.equal(s, 0, 'error correction checks out');
    }
  }
  // byte mode: the length, the bytes, the end, and the padding
  const data = blocks.flatMap(b => b.data);
  let pos = 0;
  const take = n => { let x = 0; for (let t = 0; t < n; t++, pos++) x = (x << 1) | ((data[pos >> 3] >> (7 - (pos & 7))) & 1); return x; };
  assert.equal(take(4), 0b0100, 'byte mode');
  const len = take(v <= 9 ? 8 : 16);
  const bytes = Buffer.from(Array.from({ length: len }, () => take(8)));
  const room = data.length * 8 - pos;
  assert.equal(take(Math.min(4, room)), 0, 'the end');
  while (pos % 8) assert.equal(take(1), 0);
  for (let p = 0; pos < data.length * 8; p++) assert.equal(take(8), p % 2 ? 0x11 : 0xec, 'padding');
  return { text: bytes.toString('utf8'), version: v, mask };
}
// the dark squares of the site's SVG: one path, a rectangle per run of dark squares in a row
function svgModules(svg) {
  const w = Number(svg.match(/viewBox="0 0 (\d+) \1"/)[1]), size = w - 8;
  const dark = Array.from({ length: size }, () => Array(size).fill(false));
  for (const m of svg.matchAll(/M(\d+),(\d+)h(\d+)v1h-\3z/g)) for (let k = 0; k < Number(m[3]); k++) dark[Number(m[2]) - 4][Number(m[1]) - 4 + k] = true;
  return dark;
}

// ---------- the codes ----------
test('the codes are the ones every phone app makes (RFC 6238), from a key written the way apps take it (RFC 4648)', () => {
  const key = Buffer.from('12345678901234567890');
  for (const [t, code] of [[59, '287082'], [1111111109, '081804'], [1111111111, '050471'], [1234567890, '005924'], [2000000000, '279037'], [20000000000, '353130']]) {
    assert.equal(totp.hotp(key, Math.floor(t / 30)), code, `T=${t}`);
    assert.equal(totp.codeAt(totp.base32(key), t * 1000), code, `T=${t}`);
  }
  for (const [plain, b32] of [['', ''], ['f', 'MY'], ['fo', 'MZXQ'], ['foo', 'MZXW6'], ['foob', 'MZXW6YQ'], ['fooba', 'MZXW6YTB'], ['foobar', 'MZXW6YTBOI']]) {
    assert.equal(totp.base32(Buffer.from(plain)), b32);
    assert.equal(totp.unbase32(b32).toString(), plain);
  }
  // typed by hand: small letters, spaces and padding are fine; a letter not in the alphabet isn't
  assert.equal(totp.unbase32('mzxw 6ytb oi======').toString(), 'foobar');
  assert.throws(() => totp.unbase32('MZXW1'));
  // a new key: 160 bits, as the standard recommends, shown in groups of four for typing
  const s = totp.newSecret();
  assert.match(s, /^[A-Z2-7]{32}$/);
  assert.equal(totp.unbase32(s).length, 20);
  assert.notEqual(totp.newSecret(), s);
  assert.match(totp.grouped(s), /^([A-Z2-7]{4} ){7}[A-Z2-7]{4}$/);
  // what the QR code holds: the league's name, the account, the key
  assert.equal(totp.otpauth('JBSWY3DPEHPK3PXP', 'pat@example.com', 'TJHL: Office'),
    'otpauth://totp/TJHL%20Office:pat%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=TJHL%20Office');
});

test('a code works for its 30 seconds and the ones either side of it, and only once', () => {
  const s = totp.newSecret(), at = Date.UTC(2026, 11, 5, 12, 0, 15), step = totp.stepAt(at);
  const code = n => totp.hotp(totp.unbase32(s), n);
  assert.equal(totp.check(s, code(step), { at }), step);
  assert.equal(totp.check(s, code(step - 1), { at }), step - 1, 'typed as it changed');
  assert.equal(totp.check(s, code(step + 1), { at }), step + 1, "a phone's clock a little ahead");
  assert.equal(totp.check(s, code(step - 2), { at }), null);
  assert.equal(totp.check(s, code(step + 2), { at }), null);
  // used: that step, and the ones before it, don't count again
  assert.equal(totp.check(s, code(step), { at, last: step }), null);
  assert.equal(totp.check(s, code(step - 1), { at, last: step }), null);
  assert.equal(totp.check(s, code(step + 1), { at, last: step }), step + 1);
  // the way people type them
  assert.equal(totp.check(s, `${code(step).slice(0, 3)} ${code(step).slice(3)}`, { at }), step);
  for (const bad of ['', null, undefined, '12345', '1234567', 'abcdef', `${code(step)}0`]) assert.equal(totp.check(s, bad, { at }), null, String(bad));
  assert.equal(totp.check(null, code(step), { at }), null);
});

test('backup codes: ten, easy to read out, kept only as hashes, each good once', async () => {
  const codes = totp.newBackupCodes();
  assert.equal(codes.length, 10);
  assert.equal(new Set(codes).size, 10);
  for (const c of codes) assert.match(c, /^[a-hjkmnp-z2-9]{5}-[a-hjkmnp-z2-9]{5}$/, 'no 0/o or 1/i/l to mix up');
  const stored = await totp.hashBackups(codes);
  for (const c of codes) assert.ok(!stored.includes(c) && !stored.includes(c.replace('-', '')), 'not kept as they are typed');
  assert.equal(totp.backupsLeft(stored), 10);
  // typed with capitals, a space, no dash
  const left = await totp.useBackup(stored, ` ${codes[3].toUpperCase().replace('-', ' ')} `);
  assert.equal(totp.backupsLeft(left), 9);
  assert.equal(await totp.useBackup(left, codes[3]), null, 'used up');
  assert.equal(totp.backupsLeft(await totp.useBackup(left, codes[0].replace('-', ''))), 8);
  assert.equal(await totp.useBackup(left, 'zzzzz-zzzzz'), null);
  assert.equal(await totp.useBackup(left, '123456'), null);
  assert.equal(await totp.useBackup('not a list', codes[0]), null);
  assert.equal(totp.backupsLeft(null), 0);
});

test('the QR code is one any phone can read: the standard\'s own examples, and every code read back', () => {
  // the standard's worked example (HELLO WORLD at 1-M): its error correction codewords
  assert.deepEqual(qr._rsRemainder([32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17], qr._rsDivisor(10)), [196, 35, 39, 119, 235, 215, 231, 226, 93, 23]);
  assert.equal(qr._formatBits(0), 0x5412);
  assert.equal(formatWord(0, 0), 0x5412);
  assert.equal(qr._versionBits(7), 0x07c94);
  assert.equal(versionWord(7), 0x07c94);
  // the smallest version that holds the text, read back exactly
  const cap = [0, 14, 26, 42, 62, 84, 106, 122, 152, 180, 213];   // bytes, level M
  const texts = ['HELLO WORLD', 'x'.repeat(14), 'x'.repeat(15), 'Montréal — Été 2026 ✓', totp.otpauth(totp.newSecret(), 'office@example.com', 'Timberline JHL'),
    'a'.repeat(122), 'b'.repeat(123), 'c'.repeat(180), 'd'.repeat(181), crypto.randomBytes(200).toString('base64').slice(0, 213)];
  const versions = new Set(), masks = new Set();
  const check = t => {
    const m = qr.matrix(t);
    assert.equal(m.version, cap.findIndex(c => c >= Buffer.byteLength(t)), `${Buffer.byteLength(t)} bytes`);
    const r = readQR(m.dark);
    assert.equal(r.text, t);
    assert.equal(r.version, m.version);
    assert.equal(r.mask, m.mask);
    versions.add(m.version);
    masks.add(m.mask);
  };
  texts.forEach(check);
  assert.deepEqual([...versions].sort((a, b) => a - b), [1, 2, 3, 7, 8, 9, 10]);
  // texts of every length until each of the eight masks has been used
  let seed = 7;
  const rnd = n => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return (seed >>> 8) % n; };
  for (let k = 0; k < 400 && masks.size < 8; k++) check(Array.from({ length: 1 + rnd(213) }, () => String.fromCharCode(32 + rnd(95))).join(''));
  assert.equal(masks.size, 8, `masks used: ${[...masks].sort()}`);
  assert.throws(() => qr.matrix('z'.repeat(214)), /Too long/);
  // the picture: a light border four squares wide, its label made safe
  const svg = qr.svg('hello', { title: 'A <b>"code"</b>' });
  assert.match(svg, /^<svg [^>]*viewBox="0 0 29 29"/);
  assert.match(svg, /aria-label="A &lt;b&gt;&quot;code&quot;&lt;\/b&gt;"/);
  assert.equal(readQR(svgModules(svg)).text, 'hello');
});

// ---------- setting it up ----------
test('setting it up: the password, the QR code with the key, a code from the app, then backup codes shown once', async () => {
  const me = cookies.deputy;
  let html = await (await request('/admin/account', { cookie: me })).text();
  assert.match(html, /id="two-step"/);
  assert.match(html, />Off</);
  assert.match(html, /Set it up/);
  // the password first
  let r = await form('/admin/account/two-step/start', { current: 'not-it' }, { cookie: me });
  assert.equal(r.headers.get('location'), '/admin/account#two-step');
  assert.equal(msgOf(await flash(r, me)), '⚠ That password is not right.');
  assert.equal(user('deputy').totp_pending, null);
  // another device signed in: signed out once two-step sign-in is on
  const other = (await signIn('deputy')).sid;
  r = await form('/admin/account/two-step/start', { current: PW.deputy }, { cookie: me });
  assert.equal(r.headers.get('location'), '/admin/account/two-step');
  const pending = user('deputy').totp_pending;
  assert.match(pending, /^[A-Z2-7]{32}$/);
  // the QR code holds the key, under the league's name and the account
  html = await (await request('/admin/account/two-step', { cookie: me })).text();
  const svg = html.match(/<svg[^>]*aria-label="QR code[^"]*"[\s\S]*?<\/svg>/)[0];
  const url = new URL(readQR(svgModules(svg)).text);
  assert.equal(url.protocol, 'otpauth:');
  assert.equal(url.searchParams.get('secret'), pending);
  assert.equal(url.searchParams.get('issuer'), getSettings().league_short);
  assert.equal(url.host, 'totp');
  assert.equal(decodeURIComponent(url.pathname), `/${getSettings().league_short}:${EMAIL.deputy}`);
  assert.match(html, new RegExp(`<code data-copy-src>${totp.grouped(pending)}</code>`), 'the key, for typing in');
  assert.match(html, /autocomplete="one-time-code"/);
  // a wrong code: still off, and the same key
  r = await form('/admin/account/two-step', { code: '000000' }, { cookie: me });
  assert.equal(r.status, 400);
  assert.match(await r.text(), new RegExp(`That code isn${apos}t right`));
  assert.equal(user('deputy').totp_on, 0);
  // the right one: on, ten backup codes shown once
  r = await form('/admin/account/two-step', { code: totp.codeAt(pending) }, { cookie: me });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  html = await r.text();
  const codes = [...html.matchAll(/<li><code>([a-z0-9]{5}-[a-z0-9]{5})<\/code><\/li>/g)].map(m => m[1]);
  assert.equal(codes.length, 10);
  assert.match(html, /Two-step sign-in is on/);
  const u = user('deputy');
  assert.equal(u.totp_on, 1);
  assert.equal(u.totp_secret, pending);
  assert.equal(u.totp_pending, null);
  assert.equal(totp.backupsLeft(u.totp_backup), 10);
  for (const c of codes) assert.ok(!u.totp_backup.includes(c));
  cookies.deputyCodes = codes;
  assert.equal(await signedIn(other), false, 'the other device was signed out');
  assert.equal(await signedIn(me), true, 'this one stays signed in');
  // the setup page is done with
  assert.equal((await request('/admin/account/two-step', { cookie: me })).headers.get('location'), '/admin/account#two-step');
  html = await (await request('/admin/account', { cookie: me })).text();
  assert.match(html, />On</);
  assert.match(html, /<b>10<\/b> of 10 left/);
  // in the change history: theirs, in My Account, with no key or codes in it
  const s = lastSave();
  assert.equal(s.who, 'Deputy Commissioner');
  assert.equal(s.where, 'My Account');
  assert.equal(saidOf(s), 'Turned on two-step sign-in for their own account');
  const raw = db.all('SELECT old, new FROM changes WHERE tbl = ? AND row_id = ?', 'users', ids.deputy).map(x => `${x.old} ${x.new}`).join(' ');
  assert.ok(!raw.includes(pending) && !codes.some(c => raw.includes(c)), 'no key or backup code in the history');
  // Users & Access shows it
  html = await (await request('/admin/users', { cookie: cookies.admin })).text();
  assert.match(html, new RegExp(`action="/admin/users/${ids.deputy}/two-step-off"`));
});

test('the setup sent twice (a double click), or started again in another window while the code was checked', async () => {
  const email = 'clicker@example.com', pw = 'clicker-pass-1';
  assert.equal((await form('/admin/users', { email, name: 'Double Clicker', password: pw, role: 'scorekeeper' }, { cookie: cookies.admin })).status, 302);
  const id = db.get('SELECT id FROM users WHERE email = ?', email).id;
  const me = cookieOf(await form('/login', { email, password: pw }), 'hw_sid');
  const on = () => db.get('SELECT totp_on FROM users WHERE id = ?', id).totp_on;
  // a new setup started in another window while the backup codes were made: the first isn't turned on
  const first = twostep.start(id);
  const checking = twostep.confirm(id, totp.codeAt(first));
  const again = twostep.start(id);
  let r = await checking;
  assert.match(r.error, /started again in another window/);
  assert.equal(r.codes, undefined);
  assert.equal(on(), 0);
  assert.equal(twostep.pending(id), again, 'the newer setup is the one waiting');
  // the button pressed twice at once: one turns it on and shows its codes, the other says it's on
  const code = totp.codeAt(again);
  const both = await Promise.all([twostep.confirm(id, code), twostep.confirm(id, code)]);
  assert.equal(both.filter(x => x.codes).length, 1);
  assert.equal(both.filter(x => x.twice).length, 1);
  assert.equal(on(), 1);
  const shown = both.find(x => x.codes).codes;
  assert.ok((await twostep.verify(db.get('SELECT * FROM users WHERE id = ?', id), shown[0])).ok, 'the codes shown are the ones kept');
  // the second press after the first was done, through the page: no error, and where to get codes
  r = await form('/admin/account/two-step', { code }, { cookie: me });
  assert.equal(r.headers.get('location'), '/admin/account#two-step');
  assert.equal(msgOf(await flash(r, me)), '✓ Two-step sign-in is on. The button was pressed twice, so the page with your backup codes didn\'t show: choose "Make new backup codes" below to get a set.');
  assert.equal(await signedIn(me), true);
  assert.equal(totp.backupsLeft(db.get('SELECT totp_backup FROM users WHERE id = ?', id).totp_backup), 9, 'the codes kept are still the first press\'s');
  // a code from another app isn't taken for the same setup sent twice
  r = await form('/admin/account/two-step', { code: totp.codeAt(totp.newSecret()) }, { cookie: me });
  assert.match(msgOf(await flash(r, me)), /The setup was started again or ended/);
  // the forms that send these once
  assert.match(await (await request('/admin/account', { cookie: me })).text(), /<form method="post" action="\/admin\/account\/two-step\/start"[^>]*data-once>/);
  twostep.turnOff(id);
});

// ---------- signing in ----------
test('signing in: the password, then a code from the app, and each code works once', async () => {
  const t = await signIn('deputy', { next: '/admin/schedule' });
  assert.equal(t.status, 302);
  assert.equal(t.loc, '/login/code?next=%2Fadmin%2Fschedule');
  assert.equal(t.sid, '', 'the password alone is no session');
  assert.match(setCookie(t.r, 'hw_2fa'), /Path=\/login; HttpOnly; SameSite=Lax; Max-Age=600/);
  let html = await (await request(t.loc, { cookie: t.ticket })).text();
  assert.match(html, /Two-step sign-in/);
  assert.match(html, new RegExp(EMAIL.deputy));
  assert.match(html, /inputmode="numeric" autocomplete="one-time-code"/);
  // no ticket: back to signing in
  assert.match(await (await request('/login/code')).text(), /Sign in again/);
  // a wrong code
  let r = await sendCode(t.ticket, '123456', { next: '/admin/schedule' });
  assert.equal(r.status, 401);
  assert.match(await r.text(), new RegExp(`That code isn${apos}t right. 4 more tries`));
  // the code used to set it up was used
  const u = user('deputy');
  r = await sendCode(t.ticket, totp.hotp(totp.unbase32(u.totp_secret), u.totp_step), { next: '/admin/schedule' });
  assert.equal(r.status, 401);
  // a new one: signed in, and on to the page asked for
  const code = freshCode('deputy');
  r = await sendCode(t.ticket, code, { next: '/admin/schedule' });
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('location'), '/admin/schedule');
  const sid = cookieOf(r, 'hw_sid');
  assert.ok(sid);
  assert.match(setCookie(r, 'hw_2fa'), /Max-Age=0/, 'the ticket is used up');
  assert.equal(await signedIn(sid), true);
  // the ticket is spent, and the code is too
  r = await sendCode(t.ticket, code);
  assert.equal(r.status, 401);
  assert.match(await r.text(), /Sign in again/);
  const t2 = await signIn('deputy');
  assert.equal((await sendCode(t2.ticket, code)).status, 401, 'a code works once');
  // the site somewhere else: the next page is this site's own
  const t3 = await signIn('deputy', { next: '//evil.example/x' });
  assert.equal(t3.loc, '/login/code');
  cookies.deputy = sid;
});

test('a backup code signs in once, says how many are left, and is nobody\'s change', async () => {
  const codes = cookies.deputyCodes;
  const before = db.get('SELECT COUNT(*) AS n FROM changes').n;
  const t = await signIn('deputy');
  let r = await sendCode(t.ticket, ` ${codes[0].toUpperCase().replace('-', ' ')} `);
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('location'), '/admin');
  const sid = cookieOf(r, 'hw_sid');
  assert.equal(msgOf(await flash(r, sid)), '✓ You signed in with a backup code. 9 are left: make new ones under My Account.');
  assert.equal(totp.backupsLeft(user('deputy').totp_backup), 9);
  // the same one again
  const t2 = await signIn('deputy');
  assert.equal((await sendCode(t2.ticket, codes[0])).status, 401);
  // with someone else signed in on the same computer: still not a change they made
  r = await sendCode(t2.ticket, codes[1], { also: cookies.admin });
  assert.equal(r.status, 302);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM changes').n, before, 'using up backup codes is not in the change history');
  assert.equal(totp.backupsLeft(user('deputy').totp_backup), 8);
});

test('five wrong codes stop the sign-in, warn the account by email, and count against the account', async () => {
  await turnOn('timer');
  const t = await signIn('timer');
  for (let k = 4; k >= 1; k--) {
    const r = await sendCode(t.ticket, `00000${k}`);
    assert.equal(r.status, 401);
    assert.match(await r.text(), k === 1 ? /One more try/ : new RegExp(`${k} more tries`));
  }
  const r = await sendCode(t.ticket, '000000');
  assert.equal(r.status, 401);
  assert.match(await r.text(), /That was 5 wrong codes, so this sign-in has stopped. Sign in again./);
  assert.match(setCookie(r, 'hw_2fa'), /Max-Age=0/);
  const mail = db.get("SELECT * FROM email_log WHERE kind = 'two-step-warning' AND to_addr = ? ORDER BY id DESC LIMIT 1", EMAIL.timer);
  assert.ok(mail, 'a warning email');
  assert.match(mail.subject, /Someone tried to sign in to your .+ account/);
  assert.match(mail.body_text, /change your password now/);
  // the ticket is gone, even with the right code
  assert.match(await (await sendCode(t.ticket, freshCode('timer'))).text(), /Sign in again/);
  // wrong codes count like wrong passwords: three more and the account is locked for a while
  const t2 = await signIn('timer');
  for (let k = 0; k < 3; k++) await sendCode(t2.ticket, `11111${k}`);
  const locked = await signIn('timer');
  assert.equal(locked.status, 429);
  assert.equal(locked.ticket, '');
  clearFailedLogins({ body: { email: EMAIL.timer } });
  assert.equal((await signIn('timer')).status, 302);
});

test('a sign-in left at the code step ends after ten minutes', async () => {
  const t = await signIn('deputy');
  db.run("UPDATE user_tokens SET expires_at = ? WHERE kind = 'signin' AND user_id = ?", Date.now() - 1000, ids.deputy);
  assert.match(await (await request('/login/code', { cookie: t.ticket })).text(), /Sign in again: the sign-in took longer than 10 minutes/);
  assert.equal((await sendCode(t.ticket, freshCode('deputy'))).status, 401);
  // a ticket made up
  assert.equal((await sendCode(`hw_2fa=${'ab'.repeat(32)}`, freshCode('deputy'))).status, 401);
  assert.equal((await sendCode('hw_2fa=../../x', freshCode('deputy'))).status, 401);
});

test('two sign-ins at once with the same code, or the same backup code: only one gets in', async () => {
  const { codes } = await turnOn('timer');
  // both start from the account as it was, as two requests at the same moment would
  let u = user('timer');
  const code = freshCode('timer');
  assert.deepEqual((await Promise.all([twostep.verify(u, code), twostep.verify(u, code)])).map(x => x.ok).sort(), [false, true]);
  u = user('timer');
  assert.deepEqual((await Promise.all([twostep.verify(u, codes[0]), twostep.verify(u, codes[0])])).map(x => x.ok).sort(), [false, true]);
  assert.equal(totp.backupsLeft(user('timer').totp_backup), 9);
});

test("a password reset link doesn't get past two-step sign-in", async () => {
  const keep = cookies.deputy;
  assert.equal((await form('/forgot', { email: EMAIL.deputy })).status, 200);
  const mail = db.get("SELECT * FROM email_log WHERE kind = 'reset' AND to_addr = ? ORDER BY id DESC LIMIT 1", EMAIL.deputy);
  const token = mail.body_text.match(/\/reset\?token=([a-f0-9]{64})/)[1];
  const r = await form('/reset', { token, password: 'deputy-pass-2' });
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('location'), '/login?next=%2Fadmin');
  assert.equal(cookieOf(r, 'hw_sid'), '', 'no session from the emailed link');
  assert.match(msgOf(await flash(r)), /Your new password is set. Sign in with it and a code from your app./);
  assert.equal(await signedIn(keep), false, 'signed out everywhere');
  // in the change history as theirs: the new password, not the password
  const s = lastSave();
  assert.equal(s.who, 'Deputy Commissioner');
  assert.equal(s.where, 'a password reset');
  assert.equal(saidOf(s), 'Changed their own password');
  // the new password, then a code
  PW.deputy = 'deputy-pass-2';
  const t = await signIn('deputy');
  assert.equal(t.loc, '/login/code');
  const done = await sendCode(t.ticket, cookies.deputyCodes[2]);
  assert.equal(done.status, 302);
  cookies.deputy = cookieOf(done, 'hw_sid');
});

// ---------- the league's rule ----------
test("the league's rule: who must use it, and the office stays shut for them until it's set up", async () => {
  // an admin without it can't require it of others
  let r = await form('/admin/users/two-step-rule', { totp_required: 'admin' }, { cookie: cookies.admin });
  assert.match(msgOf(await flash(r, cookies.admin)), /Set up two-step sign-in for your own account first/);
  assert.equal(getSettings().totp_required, '');
  r = await form('/admin/users/two-step-rule', { totp_required: 'everyone' }, { cookie: cookies.deputy });
  assert.match(msgOf(await flash(r, cookies.deputy)), /Choose who must use two-step sign-in/);
  // league admins
  r = await form('/admin/users/two-step-rule', { totp_required: 'admin' }, { cookie: cookies.deputy });
  assert.equal(r.headers.get('location'), '/admin/users#two-step');
  assert.equal(msgOf(await flash(r, cookies.deputy)), `✓ Saved. One account doesn't have it yet: the league office opens for them once they set it up under My Account.`);
  assert.equal(getSettings().totp_required, 'admin');
  const s = lastSave();
  assert.equal(s.where, 'Users & Access');
  assert.equal(saidOf(s), 'Changed the settings | Two-step sign-in required: each person chooses > league admins must use it');
  // the admin without it: My Account only
  r = await request('/admin/schedule', { cookie: cookies.admin });
  assert.equal(r.headers.get('location'), '/admin/account#two-step');
  assert.match(msgOf(await flash(r, cookies.admin)), /The league requires two-step sign-in for your account. Set it up here/);
  r = await request('/admin/api/games/1/state', { cookie: cookies.admin, headers: { Accept: 'application/json' } });
  assert.equal(r.status, 403);
  assert.match((await r.json()).error, /Set it up under My Account/);
  assert.equal((await form('/admin/users', { email: 'x@example.com', password: 'whatever-1', role: 'admin' }, { cookie: cookies.admin })).headers.get('location'), '/admin/account#two-step');
  let html = await (await request('/admin/account', { cookie: cookies.admin })).text();
  assert.match(html, /The league requires two-step sign-in for your account/);
  // the setup is open to them
  r = await form('/admin/account/two-step/start', { current: PW.admin }, { cookie: cookies.admin });
  assert.equal(r.headers.get('location'), '/admin/account/two-step');
  assert.equal((await request('/admin/account/two-step', { cookie: cookies.admin })).status, 200);
  // only an admin sets the rule
  assert.equal((await form('/admin/users/two-step-rule', { totp_required: '' }, { cookie: cookies.scorer })).status, 403);
  assert.equal(getSettings().totp_required, 'admin');
  // the scorekeeper isn't covered yet; the admin who has it can't turn it off now
  assert.equal((await request('/admin', { cookie: cookies.scorer })).status, 200);
  html = await (await request('/admin/account', { cookie: cookies.deputy })).text();
  assert.doesNotMatch(html, /two-step\/off/);
  assert.match(html, new RegExp(`requires it for your account, so it can${apos}t be turned off`));
  r = await form('/admin/account/two-step/off', { current: PW.deputy }, { cookie: cookies.deputy });
  assert.match(msgOf(await flash(r, cookies.deputy)), /The league requires two-step sign-in for your account, so it stays on/);
  assert.equal(user('deputy').totp_on, 1);
  html = await (await request('/admin/users', { cookie: cookies.deputy })).text();
  assert.match(html, /Not set up/);
  // every office account; the general settings form can't change it
  r = await form('/admin/users/two-step-rule', { totp_required: 'all' }, { cookie: cookies.deputy });
  assert.equal((await request('/admin', { cookie: cookies.scorer })).headers.get('location'), '/admin/account#two-step');
  r = await form('/admin/settings', { league_name: getSettings().league_name, totp_required: '' }, { cookie: cookies.deputy });
  assert.equal(getSettings().totp_required, 'all');
  // back to each person choosing
  r = await form('/admin/users/two-step-rule', { totp_required: '' }, { cookie: cookies.deputy });
  assert.equal(msgOf(await flash(r, cookies.deputy)), '✓ Saved: each person chooses whether to use two-step sign-in.');
  assert.equal((await request('/admin', { cookie: cookies.scorer })).status, 200);
  assert.equal((await request('/admin/schedule', { cookie: cookies.admin })).status, 200);
});

test('an admin turns it off for someone whose phone is lost: signed out everywhere, and in the history', async () => {
  // not for their own, not for a scorekeeper to do, not for an account that hasn't it
  let r = await form(`/admin/users/${ids.admin}/two-step-off`, {}, { cookie: cookies.admin });
  assert.match(msgOf(await flash(r, cookies.admin)), /already off|Turn off your own/);
  r = await form(`/admin/users/${ids.deputy}/two-step-off`, {}, { cookie: cookies.deputy });
  assert.match(msgOf(await flash(r, cookies.deputy)), /Turn off your own under My Account/);
  assert.equal((await form(`/admin/users/${ids.deputy}/two-step-off`, {}, { cookie: cookies.scorer })).status, 403);
  const fan = db.get("SELECT id FROM users WHERE role = 'fan' LIMIT 1");
  if (fan) assert.equal((await form(`/admin/users/${fan.id}/two-step-off`, {}, { cookie: cookies.admin })).status, 404);
  // the deputy's phone is lost
  r = await form(`/admin/users/${ids.deputy}/two-step-off`, {}, { cookie: cookies.admin });
  assert.equal(msgOf(await flash(r, cookies.admin)), '✓ Two-step sign-in is off for Deputy Commissioner, and they were signed out everywhere. They sign in with their password.');
  const u = user('deputy');
  assert.deepEqual([u.totp_on, u.totp_secret, u.totp_backup, u.totp_step], [0, null, null, null]);
  assert.equal(await signedIn(cookies.deputy), false);
  const s = lastSave();
  assert.equal(s.who, 'League Admin');
  assert.equal(s.where, 'Users & Access');
  assert.equal(saidOf(s), 'Turned off two-step sign-in for Deputy Commissioner');
  r = await form(`/admin/users/${ids.deputy}/two-step-off`, {}, { cookie: cookies.admin });
  assert.match(msgOf(await flash(r, cookies.admin)), /already off for Deputy Commissioner/);
  // the password alone signs them in again
  const t = await signIn('deputy');
  assert.equal(t.loc, '/admin');
  cookies.deputy = t.sid;
});

test('a new phone, new backup codes, and turning it off: each needs the password, and each is in the history', async () => {
  const me = cookies.deputy;
  const first = await turnOn('deputy');
  // a new phone: the old one works until the new one is set up
  let r = await form('/admin/account/two-step/start', { current: PW.deputy }, { cookie: me });
  let html = await (await request('/admin/account/two-step', { cookie: me })).text();
  assert.match(html, /Your current phone keeps working until this one is set up/);
  const t = await signIn('deputy');
  r = await sendCode(t.ticket, freshCode('deputy'));
  assert.equal(r.status, 302, 'the old phone still works');
  const next = user('deputy').totp_pending;
  r = await form('/admin/account/two-step', { code: totp.codeAt(next) }, { cookie: me });
  assert.equal(r.status, 200);
  assert.equal(user('deputy').totp_secret, next);
  assert.equal(saidOf(lastSave()), 'Moved their own two-step sign-in to a new phone');
  assert.equal(await twostep.verify(user('deputy'), first.codes[0]).then(x => x.ok), false, 'the old backup codes went with the old phone');
  // new backup codes
  r = await form('/admin/account/two-step/codes', { current: 'wrong' }, { cookie: me });
  assert.match(msgOf(await flash(r, me)), /That password is not right/);
  r = await form('/admin/account/two-step/codes', { current: PW.deputy }, { cookie: me });
  html = await r.text();
  assert.match(html, /The codes you had before no longer work/);
  const codes = [...html.matchAll(/<li><code>([a-z0-9-]{11})<\/code><\/li>/g)].map(m => m[1]);
  assert.equal(codes.length, 10);
  assert.equal(saidOf(lastSave()), 'Made new backup codes for their own account');
  assert.equal((await twostep.verify(user('deputy'), codes[5])).ok, true);
  // turned off: the password alone signs in again
  r = await form('/admin/account/two-step/off', { current: PW.deputy }, { cookie: me });
  assert.equal(msgOf(await flash(r, me)), '✓ Two-step sign-in is off. You sign in with your password alone.');
  assert.equal(saidOf(lastSave()), 'Turned off two-step sign-in for their own account');
  assert.equal((await signIn('deputy')).loc, '/admin');
  // its pages need a signed-in office account
  assert.equal((await form('/admin/account/two-step/start', { current: PW.deputy })).status, 302);
  assert.equal(user('deputy').totp_pending, null);
});

test('wrong passwords on these pages are limited', async () => {
  await turnOn('timer');
  const t = await signIn('timer');
  const me = cookieOf(await sendCode(t.ticket, freshCode('timer')), 'hw_sid');
  assert.ok(me);
  for (let k = 0; k < 5; k++) {
    const r = await form('/admin/account/two-step/codes', { current: `guess-${k}` }, { cookie: me });
    assert.match(msgOf(await flash(r, me)), /That password is not right/);
  }
  const r = await form('/admin/account/two-step/codes', { current: PW.timer }, { cookie: me });
  assert.match(msgOf(await flash(r, me)), /Too many wrong passwords. Wait 15 minutes/);
});

// ---------- locked out, with no other admin ----------
test('locked out with no other admin: the server command, and the TWO_STEP_OFF setting that acts once', async () => {
  await turnOn('deputy');
  const t = await signIn('deputy');
  const sid = cookieOf(await sendCode(t.ticket, freshCode('deputy')), 'hw_sid');
  assert.ok(sid);
  // the command, run on the server
  const env = { ...process.env, DATA_DIR: process.env.DATA_DIR };
  const run = (...args) => execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(__dirname, '../src/lib/twostep.js'), ...args], { env, encoding: 'utf8' });
  assert.match(run(EMAIL.deputy), /Two-step sign-in is off for deputy@example.com, and they were signed out everywhere/);
  assert.equal(user('deputy').totp_on, 0);
  assert.equal(await signedIn(sid), false);
  assert.match(run(EMAIL.deputy), /already off/);
  assert.throws(() => run('nobody@example.com'), /No league office account/);
  let s = lastSave();
  assert.equal(s.who, 'The two-step-off command');
  assert.equal(saidOf(s), 'Turned off two-step sign-in for Deputy Commissioner');
  // the setting: acts at the next start...
  await turnOn('deputy');
  let r = twostep.offFromEnv(EMAIL.deputy);
  assert.equal(r.user.email, EMAIL.deputy);
  assert.equal(user('deputy').totp_on, 0);
  assert.equal(lastSave().who, 'The TWO_STEP_OFF server setting');
  // ...once: set up again, it stays on while the setting is still there
  await turnOn('deputy');
  assert.deepEqual(twostep.offFromEnv(EMAIL.deputy), { stale: true });
  assert.equal(user('deputy').totp_on, 1);
  // the setting removed and put back: it acts again
  assert.equal(twostep.offFromEnv(''), null);
  r = twostep.offFromEnv(EMAIL.deputy);
  assert.equal(user('deputy').totp_on, 0);
  assert.ok(twostep.offFromEnv('nobody@example.com').error);
  assert.equal(twostep.offFromEnv(undefined), null);
});

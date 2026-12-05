'use strict';
// Alerts on phones and computers (web push). When a fan allows alerts, their browser gives the site
// an address at its push service (Google's for Chrome and Android, Mozilla's for Firefox, Apple's
// for Safari and iPhones, Microsoft's for Edge) and two keys. Each alert is encrypted for that
// browser alone (RFC 8291) and posted to the address, signed with the site's own key pair (VAPID,
// RFC 8292) so the push service knows it comes from this site. No outside account is needed: the
// key pair is made the first time it's needed and kept with the site's other keys.

const crypto = require('crypto');
const { getSecret, setSecret } = require('./secrets');

const RS = 4096;   // record size: one record holds any alert (they're kept well under 3 KB)
const b64u = buf => Buffer.from(buf).toString('base64url');
const unb64u = s => Buffer.from(String(s || ''), 'base64url');
const hkdf = (ikm, salt, info, len) => Buffer.from(crypto.hkdfSync('sha256', ikm, salt, info, len));

// The site's key pair: { publicKey: the 65-byte public point (base64url), privateJwk }
function keys() {
  const k = getSecret('push.vapid');
  if (k && k.publicKey && k.privateJwk) return k;
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = privateKey.export({ format: 'jwk' });
  const made = { publicKey: b64u(Buffer.concat([Buffer.from([4]), unb64u(jwk.x), unb64u(jwk.y)])), privateJwk: jwk };
  setSecret('push.vapid', made);
  return made;
}
const publicKey = () => keys().publicKey;

// A browser's subscription, as it hands it over: { endpoint, keys: { p256dh, auth } }. Returns the
// part kept, or null when it isn't one. Only push services' addresses are accepted, so the site
// can't be made to post to anything else (an address on its own network, say).
function parseSubscription(s) {
  if (!s || typeof s !== 'object') return null;
  const endpoint = String(s.endpoint || '');
  const k = s.keys || {};
  const p256dh = String(k.p256dh || ''), auth = String(k.auth || '');
  if (endpoint.length > 1000 || !allowedEndpoint(endpoint)) return null;
  const pub = unb64u(p256dh), sec = unb64u(auth);
  if (pub.length !== 65 || pub[0] !== 4 || sec.length !== 16) return null;
  // a point on the curve: one that a key can be agreed with
  try { const e = crypto.createECDH('prime256v1'); e.generateKeys(); e.computeSecret(pub); } catch { return null; }
  return { endpoint, p256dh: b64u(pub), auth: b64u(sec) };
}

// The browser makers' push services. PUSH_TEST_ENDPOINT lets the tests use a stand-in on this machine.
const SERVICES = ['.googleapis.com', '.google.com', '.mozilla.com', '.apple.com', '.windows.com'];
function allowedEndpoint(endpoint) {
  let u;
  try { u = new URL(endpoint); } catch { return false; }
  const test = process.env.PUSH_TEST_ENDPOINT;
  if (test && endpoint.startsWith(test)) return true;
  if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443')) return false;
  const host = u.hostname.toLowerCase();
  return SERVICES.some(d => host.endsWith(d));
}

// Encrypt an alert for one browser (aes128gcm, RFC 8291 and RFC 8188). opts.salt and
// opts.serverKey (a private key) are only for checking against the RFC's worked example.
function encrypt(payload, sub, opts = {}) {
  const uaPublic = unb64u(sub.p256dh), authSecret = unb64u(sub.auth);
  const ecdh = crypto.createECDH('prime256v1');
  if (opts.serverKey) ecdh.setPrivateKey(unb64u(opts.serverKey)); else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const ikm = hkdf(ecdh.computeSecret(uaPublic), authSecret, Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]), 32);
  const salt = opts.salt ? unb64u(opts.salt) : crypto.randomBytes(16);
  const cek = hkdf(ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdf(ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12);
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  // the plain text, then 2: the last record (no padding)
  const sealed = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const head = Buffer.alloc(21);
  salt.copy(head, 0);
  head.writeUInt32BE(RS, 16);
  head[20] = asPublic.length;
  return Buffer.concat([head, asPublic, sealed]);
}

// Who the push services can reach about this site's alerts: the site's address (or the league's
// contact address when the site has no public one yet).
function contact() {
  const mail = require('./mail');
  const origin = mail.linkOrigin();
  if (/^https:\/\//.test(origin) && !/\/\/(localhost|127\.|\[::1\])/.test(origin)) return origin;
  const c = String(require('./settings').getSettings().contact_email || '').trim();
  return mail.EMAIL.test(c) ? `mailto:${c}` : origin;
}

// The signature header for one push service, made once an hour per service.
const signed = new Map();
function vapid(endpoint, now = Date.now()) {
  const aud = new URL(endpoint).origin;
  const k = keys();
  const hit = signed.get(aud);
  if (hit && hit.key === k.publicKey && hit.until > now) return hit.header;
  const head = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const claims = b64u(JSON.stringify({ aud, exp: Math.floor(now / 1000) + 12 * 3600, sub: contact() }));
  const sig = crypto.sign('sha256', Buffer.from(`${head}.${claims}`), { key: crypto.createPrivateKey({ key: k.privateJwk, format: 'jwk' }), dsaEncoding: 'ieee-p1363' });
  const header = `vapid t=${head}.${claims}.${b64u(sig)}, k=${k.publicKey}`;
  if (signed.size > 50) signed.clear();
  signed.set(aud, { header, key: k.publicKey, until: now + 3600 * 1000 });
  return header;
}

// Send one alert to one browser: { ok } when the push service took it; { gone } when the browser
// turned alerts off (the subscription should be dropped). ttl: seconds the push service keeps it
// for a device that's off; topic: a newer alert with the same topic replaces one still waiting.
async function send(sub, message, { ttl = 3600, urgency = 'normal', topic } = {}) {
  if (!allowedEndpoint(sub.endpoint)) return { ok: false, gone: true, status: 0, error: 'Not a push service address' };
  let body;
  try { body = encrypt(JSON.stringify(message), sub); } catch (e) { return { ok: false, gone: true, status: 0, error: `Bad browser keys: ${e.message}` }; }
  const headers = {
    'Content-Type': 'application/octet-stream', 'Content-Encoding': 'aes128gcm',
    TTL: String(Math.max(0, Math.floor(ttl))), Urgency: urgency, Authorization: vapid(sub.endpoint),
  };
  if (topic) headers.Topic = String(topic).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32);
  try {
    const r = await fetch(sub.endpoint, { method: 'POST', headers, body, redirect: 'manual', signal: AbortSignal.timeout(10000) });
    if (r.status >= 200 && r.status < 300) return { ok: true, status: r.status };
    let error = `HTTP ${r.status}`;
    try { const t = (await r.text()).trim().slice(0, 200); if (t) error += `: ${t}`; } catch { /* no details */ }
    return { ok: false, gone: r.status === 404 || r.status === 410, status: r.status, error };
  } catch (e) {
    return { ok: false, gone: false, status: 0, error: String((e && e.message) || e).slice(0, 200) };
  }
}

// "Chrome on Android", from a browser's User-Agent, so a fan can tell their devices apart
function deviceName(ua) {
  ua = String(ua || '');
  const browser = /Edg\//.test(ua) ? 'Edge' : /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /OPR\/|Opera/.test(ua) ? 'Opera'
    : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\/|CriOS/.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows'
    : /Mac OS X|Macintosh/.test(ua) ? 'Mac' : /CrOS/.test(ua) ? 'Chromebook' : /Linux/.test(ua) ? 'Linux' : '';
  return os ? `${browser} on ${os}` : browser;
}

module.exports = { keys, publicKey, parseSubscription, allowedEndpoint, encrypt, vapid, send, deviceName, b64u, unb64u };

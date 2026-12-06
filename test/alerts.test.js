'use strict';
// Alerts: on phones and computers (web push) and by email. A stand-in push service on this machine
// checks each alert's signature (VAPID) and decrypts it the way a browser does; a stand-in mail
// service takes the emails when one is set up.
process.env.ALERT_GOAL_DELAY_MS = '150';
process.env.MAIL_GAP_MS = '0';
for (const k of ['RESEND_API_KEY', 'MAIL_FROM', 'RAILWAY_PUBLIC_DOMAIN']) delete process.env[k];
require('./_env');
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const crypto = require('crypto');
const app = require('../server');
const db = require('../src/db');
const fmt = require('../src/lib/format');
const push = require('../src/lib/push');
const notify = require('../src/lib/notify');
const games = require('../src/lib/games');
const trades = require('../src/lib/trades');
const susp = require('../src/lib/suspensions');
const acct = require('../src/lib/accounts');
const { getSettings } = require('../src/lib/settings');

const UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const b64u = b => Buffer.from(b).toString('base64url');
const unb64u = s => Buffer.from(s, 'base64url');
const hkdf = (ikm, salt, info, n) => Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from(info), n));

// ---------- a stand-in push service (and mail service) on this machine ----------
const browsers = new Map();   // endpoint → the browser's own keys
const got = [];               // alerts the push service took: { endpoint, headers, msg }
const problems = [];          // what the push service didn't like
const mails = [];             // emails the mail service took
const redirected = [];        // requests that reached the page a push service pointed to
let svc, svcOrigin, PUSH;

// what a browser does with an alert: check it's the last record, decrypt it (RFC 8291)
function decrypt(body, b) {
  const salt = body.subarray(0, 16), n = body[20];
  assert.equal(body.readUInt32BE(16), 4096, 'record size');
  const asPublic = body.subarray(21, 21 + n), data = body.subarray(21 + n);
  const ikm = hkdf(b.ecdh.computeSecret(asPublic), b.auth, Buffer.concat([Buffer.from('WebPush: info\0'), b.ecdh.getPublicKey(), asPublic]), 32);
  const d = crypto.createDecipheriv('aes-128-gcm', hkdf(ikm, salt, 'Content-Encoding: aes128gcm\0', 16), hkdf(ikm, salt, 'Content-Encoding: nonce\0', 12));
  d.setAuthTag(data.subarray(data.length - 16));
  const plain = Buffer.concat([d.update(data.subarray(0, data.length - 16)), d.final()]);
  assert.equal(plain[plain.length - 1], 2, 'one record, marked as the last');
  return JSON.parse(plain.subarray(0, plain.length - 1).toString());
}
// what a push service does with the signature header (RFC 8292)
function checkVapid(header, aud) {
  const m = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(header || '');
  assert.ok(m, `a VAPID header: ${header}`);
  const pub = unb64u(m[4]);
  const key = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33)) }, format: 'jwk' });
  assert.ok(crypto.verify('sha256', Buffer.from(`${m[1]}.${m[2]}`), { key, dsaEncoding: 'ieee-p1363' }, unb64u(m[3])), 'signed with the site key');
  assert.deepEqual(JSON.parse(unb64u(m[1])), { typ: 'JWT', alg: 'ES256' });
  const claims = JSON.parse(unb64u(m[2]));
  assert.equal(claims.aud, aud);
  const now = Date.now() / 1000;
  assert.ok(claims.exp > now + 3600 && claims.exp <= now + 24 * 3600, 'good for less than a day');
  assert.match(claims.sub, /^(mailto:\S+@\S+|https?:\/\/\S+)$/);
  assert.equal(m[4], push.publicKey());
  return claims;
}

let devices = 0;
// a browser that turned alerts on: its subscription, as PushManager gives it
function browser(kind = 'dev') {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const auth = crypto.randomBytes(16);
  const endpoint = `${PUSH}${kind}-${++devices}`;
  browsers.set(endpoint, { ecdh, auth });
  return { endpoint, expirationTime: null, keys: { p256dh: b64u(ecdh.getPublicKey()), auth: b64u(auth) } };
}

let base, server;
test.before(async () => {
  svc = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      if (req.url === '/emails') {
        mails.push({ auth: req.headers.authorization, at: Date.now(), ...JSON.parse(body) });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end('{"id":"stand-in"}');
      }
      if (/\/gone-/.test(req.url)) { res.writeHead(410); return res.end(); }
      if (/\/fail-/.test(req.url)) { res.writeHead(500); return res.end('push service trouble'); }
      if (/\/missing-/.test(req.url)) { res.writeHead(404); return res.end(); }
      if (/\/moved-/.test(req.url)) { res.writeHead(307, { Location: '/elsewhere' }); return res.end(); }
      if (req.url === '/elsewhere') { redirected.push(req.method); res.writeHead(201); return res.end(); }
      if (/\/drop-/.test(req.url)) return req.socket.destroy();
      const endpoint = svcOrigin + req.url;
      try {
        checkVapid(req.headers.authorization, svcOrigin);
        assert.equal(req.headers['content-encoding'], 'aes128gcm');
        got.push({ endpoint, headers: req.headers, msg: decrypt(body, browsers.get(endpoint)) });
        res.writeHead(201);
      } catch (e) {
        problems.push(`${req.url}: ${e.message}`);
        res.writeHead(400);
      }
      res.end();
    });
  });
  await new Promise(r => svc.listen(0, '127.0.0.1', r));
  svcOrigin = `http://127.0.0.1:${svc.address().port}`;
  PUSH = `${svcOrigin}/push/`;
  process.env.PUSH_TEST_ENDPOINT = PUSH;
  process.env.RESEND_API_URL = `${svcOrigin}/emails`;
  await new Promise(r => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => {
  server.closeAllConnections(); server.close();
  svc.closeAllConnections(); svc.close();
});
test.afterEach(() => assert.deepEqual(problems.splice(0), [], 'the push service took every alert'));

// ---------- the site ----------
let addr = 10;
function request(path, { cookie, headers, ...opt } = {}) {
  return fetch(base + path, { redirect: 'manual', ...opt, headers: { Origin: base, 'X-Forwarded-For': `198.51.100.${addr++ % 250}`, ...(cookie ? { Cookie: cookie } : {}), ...(headers || {}) } });
}
const form = (path, body, cookie, headers = {}) => request(path, { method: 'POST', cookie, headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(body).toString() });
const json = (path, body, cookie) => request(path, { method: 'POST', cookie, headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': UA }, body: JSON.stringify(body) });
const cookieOf = (r, name) => (r.headers.getSetCookie().find(c => c.startsWith(`${name}=`)) || '').split(';')[0];
const flashOf = r => decodeURIComponent(cookieOf(r, 'hw_flash').split('=')[1] || '').slice(1);
async function login(email, password) {
  const r = await form('/login', { email, password });
  assert.equal(r.status, 302, `sign in as ${email}`);
  return cookieOf(r, 'hw_sid');
}
const setSetting = (k, v) => db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', k, v);
const team = id => db.get('SELECT * FROM teams WHERE id = ?', id);
const userBy = email => db.get('SELECT * FROM users WHERE lower(email) = lower(?)', email);
const prefsOf = id => notify.prefs(db.get('SELECT alerts FROM users WHERE id = ?', id).alerts);

// a fan with alerts on one device, following these teams; prefs as users.alerts holds them
async function fan(email, teamIds, prefs, { verified = true } = {}) {
  const u = await acct.createFan({ email, name: email.split('@')[0], password: 'fan-password-1' });
  if (verified) acct.markVerified(u.id);
  acct.setFollows(u.id, teamIds);
  if (prefs) db.run('UPDATE users SET alerts = ? WHERE id = ?', JSON.stringify(prefs), u.id);
  const sub = browser();
  assert.ok(notify.addDevice(u.id, sub, UA));
  return { ...u, endpoint: sub.endpoint };
}
const to = who => got.filter(x => x.endpoint === who.endpoint).map(x => x.msg);

// A scheduled game, moved to a day near today
const taken = new Set();
function gameOn(days = 0, time = '19:00', avoidTeams = []) {
  const date = fmt.addDays(fmt.todayISO(getSettings().timezone), days);
  const g = db.all("SELECT * FROM games WHERE status = 'scheduled' AND game_type = 'regular' ORDER BY id DESC")
    .find(x => !taken.has(x.id) && !avoidTeams.includes(x.home_team_id) && !avoidTeams.includes(x.away_team_id));
  assert.ok(g, 'a game to play');
  taken.add(g.id);
  db.run('UPDATE games SET date = ?, time = ? WHERE id = ?', date, time, g.id);
  return { ...g, date, time, H: team(g.home_team_id), A: team(g.away_team_id) };
}
const skaters = (gameId, teamId) => db.all(`SELECT p.* FROM game_lineups l JOIN players p ON p.id = l.player_id
  WHERE l.game_id = ? AND l.team_id = ? AND p.position != 'G' ORDER BY p.id`, gameId, teamId);
const name = p => `${p.first_name} ${p.last_name}`;
const unesc = html => html.replace(/&#39;/g, "'").replace(/&#34;|&quot;/g, '"').replace(/&amp;/g, '&');

// ---------------------------------------------------------------------------
test('alerts are encrypted as RFC 8291 says, signed as RFC 8292 says, and only go to push services', () => {
  // the worked example in RFC 8291, appendix A
  const body = push.encrypt('When I grow up, I want to be a watermelon',
    { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' },
    { salt: 'DGv6ra1nlYgDCS1FRnbzlw', serverKey: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw' });
  assert.equal(b64u(body), 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
  // a browser reads what's sent to it; each alert has its own salt and key
  const sub = browser();
  const a = push.encrypt('{"title":"Hi"}', sub.keys), b = push.encrypt('{"title":"Hi"}', sub.keys);
  assert.notDeepEqual(a, b);
  assert.deepEqual(decrypt(a, browsers.get(sub.endpoint)), { title: 'Hi' });
  // the signature: for one push service, from the site's own key pair (made once, then kept)
  checkVapid(push.vapid('https://fcm.googleapis.com/fcm/send/abc'), 'https://fcm.googleapis.com');
  // made once an hour for each push service (each lasts 12 hours)
  const t0 = Date.now(), h0 = push.vapid('https://fcm.googleapis.com/fcm/send/a', t0);
  assert.equal(push.vapid('https://fcm.googleapis.com/fcm/send/b', t0 + 59 * 60000), h0);
  assert.notEqual(push.vapid('https://updates.push.services.mozilla.com/wpush/v2/c', t0), h0);
  const h1 = push.vapid('https://fcm.googleapis.com/fcm/send/a', t0 + 61 * 60000);
  assert.notEqual(h1, h0);
  assert.equal(JSON.parse(unb64u(h1.split('.')[1])).exp, Math.floor((t0 + 61 * 60000) / 1000) + 12 * 3600);
  assert.equal(push.keys().publicKey, push.publicKey());
  assert.equal(unb64u(push.publicKey()).length, 65);
  for (const ok of ['https://fcm.googleapis.com/fcm/send/abc', 'https://updates.push.services.mozilla.com/wpush/v2/abc',
    'https://web.push.apple.com/QK9', 'https://wns2-bl2p.notify.windows.com/w/?token=x', 'https://jmt17.google.com/fcm/send/x']) {
    assert.ok(push.allowedEndpoint(ok), ok);
  }
  for (const bad of ['http://fcm.googleapis.com/fcm/send/abc', 'https://evil.example/fcm.googleapis.com', 'https://fcm.googleapis.com.evil.example/x',
    'https://googleapis.com/x', 'https://127.0.0.1/x', 'https://fcm.googleapis.com:8443/x', 'https://u:p@fcm.googleapis.com/x', 'https://u@fcm.googleapis.com/x', 'javascript:alert(1)', '', 'not a url']) {
    assert.ok(!push.allowedEndpoint(bad), bad);
  }
  // a subscription's keys have to be real ones
  const s = browser();
  assert.deepEqual(push.parseSubscription(s), { endpoint: s.endpoint, p256dh: s.keys.p256dh, auth: s.keys.auth });
  assert.equal(push.parseSubscription({ endpoint: s.endpoint, keys: { p256dh: s.keys.p256dh.slice(0, 40), auth: s.keys.auth } }), null);
  const offCurve = Buffer.alloc(65, 7);
  offCurve[0] = 4;
  assert.equal(push.parseSubscription({ endpoint: s.endpoint, keys: { p256dh: b64u(offCurve), auth: s.keys.auth } }), null);
  // the same point written another way (the "hybrid" form): browsers never send it, and the alerts wouldn't decrypt
  const hybrid = unb64u(s.keys.p256dh);
  hybrid[0] = 6 + (hybrid[64] & 1);
  assert.equal(push.parseSubscription({ endpoint: s.endpoint, keys: { p256dh: b64u(hybrid), auth: s.keys.auth } }), null);
  assert.equal(push.parseSubscription({ endpoint: s.endpoint, keys: { p256dh: s.keys.p256dh, auth: 'short' } }), null);
  assert.equal(push.parseSubscription({ endpoint: 'https://evil.example/x', keys: s.keys }), null);
  assert.equal(push.parseSubscription('nope'), null);
  // the names that tell a fan's devices apart
  assert.equal(push.deviceName(UA), 'Chrome on Android');
  assert.equal(push.deviceName('Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1'), 'Safari on iPhone');
  assert.equal(push.deviceName('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0'), 'Edge on Windows');
  assert.equal(push.deviceName('Mozilla/5.0 (Macintosh; Intel Mac OS X 14.4; rv:126.0) Gecko/20100101 Firefox/126.0'), 'Firefox on Mac');
  assert.equal(push.deviceName(''), 'Browser');
});

test('what each person gets: the defaults, the account form, and which addresses get email', async () => {
  const defaults = { push: { start: true, goal: true, final: true, change: true, office: true }, email: { gameday: false, final: false, change: false, office: false, digest: true } };
  assert.deepEqual(notify.prefs(null), defaults);
  assert.deepEqual(notify.prefs('not json'), defaults);
  assert.deepEqual(notify.prefs('{"push":{"goal":false,"start":0},"email":{"final":true}}'),
    { push: { ...defaults.push, goal: false }, email: { ...defaults.email, final: true } });
  const u = await acct.createFan({ email: 'prefs@fans.league-tests.net', password: 'fan-password-1' });
  // a box not ticked isn't sent: it's off
  notify.setPrefs(u.id, { push_start: '1', push_final: ['1'], email_final: 'on', email_bogus: '1' });
  assert.deepEqual(prefsOf(u.id), { push: { start: true, goal: false, final: true, change: false, office: false }, email: { ...defaults.email, final: true, digest: false } });
  // ... unless the form didn't show it (the daily report's box is only for the people who get it)
  notify.setPrefs(u.id, { shown: 'gameday,start,goal,final,change', push_goal: '1', email_gameday: '1', email_digest: '1', email_office: '1', push_office: '1' });
  assert.deepEqual(prefsOf(u.id), { push: { start: false, goal: true, final: false, change: false, office: false }, email: { ...defaults.email, gameday: true, digest: false } });
  notify.setPrefs(u.id, { shown: 'final,digest', email_digest: '1' });
  assert.deepEqual(prefsOf(u.id).email, { ...defaults.email, gameday: true, digest: true });
  for (const e of ['a@example.com', 'a@mail.example.org', 'a@x.test', 'a@b.invalid', 'a@host.localhost', 'nope']) assert.ok(!notify.deliverable(e), e);
  for (const e of ['fan@fans.league-tests.net', 'a@notexample.com']) assert.ok(notify.deliverable(e), e);
});

test('a fan turns alerts on for a phone, gets a test alert, and turns them off', async () => {
  const r0 = await form('/signup', { email: 'phone@fans.league-tests.net', password: 'fan-password-1' });
  const cookie = cookieOf(r0, 'hw_sid');
  let html = await (await request('/account', { cookie })).text();
  assert.ok(html.includes('id="alerts"') && html.includes(`data-key="${push.publicKey()}"`));
  assert.ok(html.includes('Turn on alerts on this device') && html.includes('/static/js/alerts.js'));
  assert.ok(html.includes('name="push_goal" value="1"') && html.includes('name="email_final" value="1"'));
  assert.ok(!html.includes('name="push_office"'), 'league office alerts are for staff');
  assert.ok(html.includes('Game alerts are about the teams you follow'));
  assert.ok(html.includes('Email alerts start once you confirm your email address'));

  const sub = browser();
  got.length = 0;
  let r = await json('/account/push', { subscription: sub, test: true }, cookie);
  assert.equal(r.status, 200);
  const { device } = await r.json();
  assert.equal(device.device, 'Chrome on Android');
  assert.match(flashOf(r), /^Alerts are on for this device \(Chrome on Android\)\. A test alert is on its way\.$/);
  await notify.settled();
  assert.equal(got.length, 1);
  assert.equal(got[0].endpoint, sub.endpoint);
  assert.match(got[0].msg.title, /^Alerts from .+ are on$/);
  assert.equal(got[0].msg.url, '/account#alerts');
  assert.equal(got[0].headers.ttl, '600');
  assert.equal(got[0].headers.urgency, 'high');

  // only push services' addresses, with real keys, from someone signed in
  assert.equal((await json('/account/push', { subscription: { endpoint: 'https://evil.example/x', keys: sub.keys } }, cookie)).status, 400);
  assert.equal((await json('/account/push', { subscription: { endpoint: 'http://127.0.0.1:9/x', keys: sub.keys } }, cookie)).status, 400);
  assert.equal((await json('/account/push', { subscription: { endpoint: sub.endpoint } }, cookie)).status, 400);
  assert.equal((await json('/account/push', { subscription: sub })).status, 401);
  // the same browser again is the same device
  assert.equal((await json('/account/push', { subscription: sub }, cookie)).status, 200);
  const me = userBy('phone@fans.league-tests.net');
  assert.equal(notify.devices(me.id).length, 1);

  html = await (await request('/account', { cookie })).text();
  assert.ok(html.includes('Devices with alerts on') && html.includes(`data-device="${device.id}"`) && html.includes('Chrome on Android'));
  assert.ok(html.includes(sub.endpoint), "the page knows this device's address (to say it's this one)");
  r = await form('/account/push/test', {}, cookie);
  assert.equal(r.headers.get('location'), '/account#alerts');
  assert.equal(flashOf(r), 'A test alert is on its way to your device.');

  // someone else can't turn it off
  const other = cookieOf(await form('/signup', { email: 'other-phone@fans.league-tests.net', password: 'fan-password-1' }), 'hw_sid');
  assert.deepEqual(await (await json('/account/push/delete', { endpoint: sub.endpoint }, other)).json(), { ok: true, removed: 0 });
  assert.equal(notify.devices(me.id).length, 1);
  // the browser turning alerts off
  r = await json('/account/push/delete', { endpoint: sub.endpoint }, cookie);
  assert.deepEqual(await r.json(), { ok: true, removed: 1 });
  assert.equal(flashOf(r), 'Alerts are off for that device.');
  assert.equal(notify.devices(me.id).length, 0);
  // the page's own button, by the device's number
  await json('/account/push', { subscription: sub }, cookie);
  r = await form('/account/push/delete', { id: notify.devices(me.id)[0].id }, cookie);
  assert.equal(r.headers.get('location'), '/account#alerts');
  assert.equal(notify.devices(me.id).length, 0);
  // a browser someone else turns alerts on in (a shared computer) is theirs from then on
  await json('/account/push', { subscription: sub }, cookie);
  assert.equal((await json('/account/push', { subscription: sub }, other)).status, 200);
  assert.equal(notify.devices(me.id).length, 0);
  assert.deepEqual(notify.devices(userBy('other-phone@fans.league-tests.net').id).map(d => d.endpoint), [sub.endpoint]);
  // at most 10 devices: turning on an 11th lets the oldest go
  const subs = Array.from({ length: 11 }, () => browser());
  for (const s of subs) notify.addDevice(me.id, s, UA);
  assert.deepEqual(notify.devices(me.id).map(d => d.endpoint).sort(), subs.slice(1).map(s => s.endpoint).sort());
});

test('game alerts: the start, each goal after a short wait, and the final score', async () => {
  const g = gameOn(0);
  const homeFan = await fan('home@fans.league-tests.net', [g.H.id]);
  const awayFan = await fan('away@fans.league-tests.net', [g.A.id], { push: { goal: false } });
  const both = await fan('both@fans.league-tests.net', [g.H.id, g.A.id]);
  const elsewhere = await fan('elsewhere@fans.league-tests.net', [db.get('SELECT id FROM teams WHERE active = 1 AND id NOT IN (?, ?) LIMIT 1', g.H.id, g.A.id).id]);
  got.length = 0;
  games.startGame(g.id);
  games.startGame(g.id);   // pressed twice: one alert
  await notify.settled();
  assert.equal(to(homeFan).length, 1);
  const start = got.find(x => x.endpoint === homeFan.endpoint);
  assert.deepEqual(start.msg.title, `Game on: ${g.A.name} at ${g.H.name}`);
  assert.equal(start.msg.url, `/games/${g.id}`);
  assert.equal(start.msg.tag, `game-${g.id}`, 'one alert per game on the screen');
  assert.equal(start.headers.topic, `g${g.id}`, "a phone that was off gets the game's newest alert only");
  assert.equal(start.headers.urgency, 'high');
  assert.equal(start.headers.ttl, '1800');
  assert.equal(to(awayFan).length, 1);
  assert.equal(to(both).length, 1, 'a fan of both teams gets one');
  assert.equal(to(elsewhere).length, 0);

  // a goal goes out after the wait, with the score at that goal
  const [h1, h2] = skaters(g.id, g.H.id), [a1, a2] = skaters(g.id, g.A.id);
  got.length = 0;
  const e1 = games.addEvent(g.id, { type: 'goal', team_id: g.H.id, period: 1, elapsed: 305, player_id: h1.id, assist1_id: h2.id, strength: 'PP' });
  await new Promise(r => setTimeout(r, 40));
  assert.equal(to(homeFan).length, 0, 'not at once');
  await notify.settled();
  const goal = got.find(x => x.endpoint === homeFan.endpoint);
  assert.equal(goal.msg.title, `Goal, ${g.H.name}!`);
  assert.equal(goal.msg.body, `${g.H.name} 1, ${g.A.name} 0 · ${name(h1)} (${h2.last_name}) · 1st 5:05, power play`);
  assert.equal(goal.headers.ttl, '900');
  assert.equal(to(awayFan).length, 0, 'this fan turned goal alerts off');
  assert.equal(to(both).length, 1);

  // a goal taken back at once sends nothing; one corrected at once sends the correction
  got.length = 0;
  const e2 = games.addEvent(g.id, { type: 'goal', team_id: g.A.id, period: 2, elapsed: 60, player_id: a1.id });
  games.deleteEvent(g.id, e2);
  const e3 = games.addEvent(g.id, { type: 'goal', team_id: g.A.id, period: 2, elapsed: 90, player_id: a1.id });
  games.updateEvent(g.id, e3, { player_id: a2.id });
  await notify.settled();
  assert.deepEqual(to(homeFan).map(m => m.body), [`${g.A.name} 1, ${g.H.name} 1 · ${name(a2)} · 2nd 1:30`]);

  // the final score takes the place of a goal still waiting
  got.length = 0;
  const e4 = games.addEvent(g.id, { type: 'goal', team_id: g.H.id, period: 3, elapsed: 1190, player_id: h2.id, strength: 'EN' });
  games.finalize(g.id, 'REG');
  // (reopened by mistake within the wait, and finished again: still no goal alert after the final)
  await new Promise(r => setImmediate(r));
  games.reopen(g.id);
  await notify.settled();
  games.finalize(g.id, 'REG');
  await notify.settled();
  assert.deepEqual(to(homeFan).map(m => [m.title, m.body]), [[`Final: ${g.H.name} 2, ${g.A.name} 1`, `${g.A.abbr}: ${a2.last_name} · ${g.H.abbr}: ${h1.last_name}, ${h2.last_name}`]]);
  const fin = got.find(x => x.endpoint === homeFan.endpoint);
  assert.equal(fin.headers.ttl, '21600');
  assert.equal(fin.headers.urgency, 'normal');
  assert.equal(to(awayFan).length, 1);

  // each alert goes out once: a game reopened and finished again sends nothing new
  got.length = 0;
  games.reopen(g.id);
  games.finalize(g.id, 'REG');
  games.startGame(g.id);
  games.finalize(g.id, 'REG');
  await notify.settled();
  // a goal put on the scoresheet in the office once the game is over
  const late = games.addEvent(g.id, { type: 'goal', team_id: g.A.id, period: 3, elapsed: 1000, player_id: a1.id });
  await notify.settled();
  assert.equal(got.length, 0);
  games.deleteEvent(g.id, late);
  const sent = db.all('SELECT * FROM alerts_sent WHERE game_id = ? ORDER BY created_at, key', g.id);
  assert.deepEqual(sent.map(r => r.key).sort(), [`final:${g.id}`, `goal:${e1}`, `goal:${e3}`, `start:${g.id}`].sort());
  assert.ok(!sent.some(r => r.key === `goal:${e4}`));
  const fr = sent.find(r => r.key === `final:${g.id}`);
  assert.deepEqual([fr.kind, fr.devices, fr.delivered, fr.failed, fr.gone, fr.emails], ['final', 3, 3, 0, 0, 0]);
});

test('overtime and shootout finals, and a score typed in without a scoresheet', async () => {
  const g = gameOn(0);
  const f = await fan('overtime@fans.league-tests.net', [g.H.id]);
  games.startGame(g.id);
  const [h1] = skaters(g.id, g.H.id), [a1] = skaters(g.id, g.A.id);
  games.addEvent(g.id, { type: 'goal', team_id: g.A.id, period: 1, elapsed: 100, player_id: a1.id });
  games.addEvent(g.id, { type: 'goal', team_id: g.H.id, period: 3, elapsed: 900, player_id: h1.id });
  games.addEvent(g.id, { type: 'goal', team_id: g.H.id, period: 4, elapsed: 75, player_id: h1.id });
  games.finalize(g.id, 'OT');
  await notify.settled();
  const fin = to(f).pop();
  assert.equal(fin.title, `Final (OT): ${g.H.name} 2, ${g.A.name} 1`);
  assert.equal(fin.body, `${name(h1)} won it in overtime. ${g.A.abbr}: ${a1.last_name} · ${g.H.abbr}: ${h1.last_name} 2`);

  // goals entered out of order: each alert has the score at that goal
  const o = gameOn(0);
  const of = await fan('order@fans.league-tests.net', [o.H.id], { push: { start: false } });
  games.startGame(o.id);
  const [oh] = skaters(o.id, o.H.id), [oa] = skaters(o.id, o.A.id);
  games.addEvent(o.id, { type: 'goal', team_id: o.H.id, period: 1, elapsed: 180, player_id: oh.id });
  games.addEvent(o.id, { type: 'goal', team_id: o.A.id, period: 1, elapsed: 100, player_id: oa.id });
  games.addEvent(o.id, { type: 'goal', team_id: o.A.id, period: 1, elapsed: 180, player_id: oa.id });   // the same second
  await notify.settled();
  assert.deepEqual(to(of).map(m => m.body.split(' · ')[0]).sort(),
    [`${o.A.name} 1, ${o.H.name} 0`, `${o.A.name} 1, ${o.H.name} 1`, `${o.A.name} 2, ${o.H.name} 1`].sort());

  // a league that only types in final scores still sends them
  const q = gameOn(0);
  const qf = await fan('quick@fans.league-tests.net', [q.A.id]);
  games.quickResult(q.id, { home_score: 3, away_score: 2, final_type: 'SO' });
  await notify.settled();
  assert.deepEqual(to(qf).map(m => [m.title, m.body]), [[`Final (SO): ${q.H.name} 3, ${q.A.name} 2`, `The ${q.H.name} won the shootout.`]]);
});

test('game alerts only go out around game day, and not while the league has them off', async () => {
  const old = gameOn(-5), late = gameOn(-1), off = gameOn(0);
  const f = await fan('timing@fans.league-tests.net', [old.H.id, late.H.id, off.H.id]);
  got.length = 0;
  // a scoresheet entered days later, as if live
  games.startGame(old.id);
  games.addEvent(old.id, { type: 'goal', team_id: old.H.id, period: 1, elapsed: 30, player_id: skaters(old.id, old.H.id)[0].id });
  await notify.settled();   // the goal's wait is over before the final
  games.finalize(old.id, 'REG');
  games.setStatus(gameOn(-5).id, 'postponed');
  // last night's late game
  games.quickResult(late.id, { home_score: 4, away_score: 0 });
  await notify.settled();
  assert.deepEqual(to(f).map(m => m.title), [`Final: ${late.H.name} 4, ${late.A.name} 0`]);
  // the league turned alerts off
  got.length = 0;
  setSetting('alerts_on', '0');
  try {
    games.startGame(off.id);
    games.finalize(off.id, 'REG');
    await notify.settled();
    assert.equal(to(f).length, 0);
    assert.equal(db.get('SELECT COUNT(*) AS n FROM alerts_sent WHERE game_id = ?', off.id).n, 0);
  } finally {
    setSetting('alerts_on', '1');
  }
});

test('postponed and cancelled games: an alert, and an email with a way to stop them', async () => {
  process.env.RESEND_API_KEY = 're_dummy_for_the_stand_in';
  try {
    const g = gameOn(1, '18:30');
    const f = await fan('change@fans.league-tests.net', [g.H.id], { email: { change: true } });
    const unconfirmed = await fan('unconfirmed@fans.league-tests.net', [g.H.id], { email: { change: true } }, { verified: false });
    const reserved = await fan('change@demo.example.com', [g.H.id], { email: { change: true } });
    const phoneOnly = await fan('change-phone@fans.league-tests.net', [g.A.id], { push: { goal: false } });
    got.length = 0;
    mails.length = 0;
    games.setStatus(g.id, 'postponed');
    await notify.settled();
    const when = `${fmt.fmtDate(g.date)} at 6:30 PM`;
    assert.deepEqual(to(f).map(m => [m.title, m.body]), [[`Postponed: ${g.A.name} at ${g.H.name}`, `The game on ${when} is postponed. The new date will be on the schedule.`]]);
    assert.equal(to(unconfirmed).length, 1, 'alerts on a phone need no confirmed address');
    assert.equal(to(reserved).length, 1);
    assert.equal(to(phoneOnly).length, 1);
    // the email: only to the confirmed address that can get mail
    assert.deepEqual(mails.map(m => m.to[0]), [f.email]);
    const m = mails[0];
    assert.equal(m.subject, `Postponed: ${g.A.name} at ${g.H.name}`);
    const off = new URL(notify.unsubUrl(f.id, 'change'));
    assert.equal(off.pathname, '/alerts/off');
    assert.deepEqual(m.headers, { 'List-Unsubscribe': `<${off.href}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' });
    assert.ok(m.html.includes('Stop these emails') && m.html.includes(off.href.replace(/&/g, '&amp;')));
    assert.ok(m.text.includes(`Stop them: ${off.href}`));
    assert.equal(db.get("SELECT status FROM email_log WHERE to_addr = ? AND kind = 'alert-change'", f.email).status, 'sent');
    // back on the schedule: no news; then called off
    games.setStatus(g.id, 'scheduled');
    await notify.settled();
    assert.equal(to(f).length, 1);
    const more = [await fan('change2@fans.league-tests.net', [g.H.id], { email: { change: true } }), await fan('change3@fans.league-tests.net', [g.A.id], { email: { change: true } })];
    mails.length = 0;
    process.env.MAIL_GAP_MS = '80';
    games.setStatus(g.id, 'cancelled');
    await notify.settled();
    process.env.MAIL_GAP_MS = '0';
    assert.equal(to(f).pop().body, `The game on ${when} won't be played.`);
    // many emails at once go out one after another, a little apart (the mail service's speed limit)
    assert.deepEqual(mails.map(m => m.to[0]).sort(), [f.email, ...more.map(u => u.email)].sort());
    for (let i = 1; i < mails.length; i++) assert.ok(mails[i].at - mails[i - 1].at >= 70, `${mails[i].at - mails[i - 1].at} ms apart`);
    // a game next week: too far off to wake anyone
    const later = gameOn(6);
    const lf = await fan('later@fans.league-tests.net', [later.H.id], { email: { change: true } });
    games.setStatus(later.id, 'cancelled');
    await notify.settled();
    assert.equal(to(lf).length, 0);
    // postponed by mistake and put back at once: no news
    const oops = gameOn(1, '20:00');
    const of = await fan('oops@fans.league-tests.net', [oops.H.id]);
    games.setStatus(oops.id, 'postponed');
    games.setStatus(oops.id, 'scheduled');
    await notify.settled();
    assert.equal(to(of).length, 0);
  } finally {
    delete process.env.RESEND_API_KEY;
  }
});

test('the link in an alert email asks first, then stops that kind of email', async () => {
  const f = await fan('stop@fans.league-tests.net', [], { email: { final: true, gameday: true, change: true } });
  const url = new URL(notify.unsubUrl(f.id, 'final'));
  let r = await request(url.pathname + url.search);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  const html = await r.text();
  assert.ok(html.includes('Stop final score emails?') && html.includes('s…@fans.league-tests.net') && html.includes('Stop all alert emails'));
  assert.equal(prefsOf(f.id).email.final, true, 'opening the link changes nothing');
  // a link changed by hand doesn't work
  for (const bad of [url.search.replace(/t=[\w-]+/, `t=${'A'.repeat(32)}`), url.search.replace('k=final', 'k=gameday'), url.search.replace(`u=${f.id}`, `u=${f.id + 1}`), '?u=1']) {
    assert.equal((await request(`/alerts/off${bad}`)).status, 400, bad);
  }
  // the button on the page
  r = await form('/alerts/off', Object.fromEntries(url.searchParams));
  assert.equal(r.status, 200);
  assert.ok(unesc(await r.text()).includes("You won't get any more final score emails."));
  assert.deepEqual(prefsOf(f.id).email, { gameday: true, final: false, change: true, office: false, digest: true });
  // a mail program's own unsubscribe button posts from anywhere (RFC 8058)
  const gd = new URL(notify.unsubUrl(f.id, 'gameday'));
  r = await request(gd.pathname + gd.search, { method: 'POST', headers: { Origin: 'https://mail.provider.example', 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'List-Unsubscribe=One-Click' });
  assert.equal(r.status, 200);
  assert.equal(prefsOf(f.id).email.gameday, false);
  assert.equal(prefsOf(f.id).email.change, true);
  // ... but any other post from another site is refused, as everywhere else
  r = await request(gd.pathname + gd.search, { method: 'POST', headers: { Origin: 'https://evil.example', 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'x=1' });
  assert.equal(r.status, 403);
  // all of them at once
  const all = new URL(notify.unsubUrl(f.id, 'all'));
  r = await form('/alerts/off', Object.fromEntries(all.searchParams));
  assert.ok(unesc(await r.text()).includes("You won't get any more alert emails."));
  assert.deepEqual(prefsOf(f.id).email, { gameday: false, final: false, change: false, office: false, digest: false });
  assert.equal(prefsOf(f.id).push.goal, true, 'alerts on the phone stay as they were');
});

test('game-day emails once a day in the morning, and final scores by email', async () => {
  // a day far off, so the league's own games that day don't get in the way
  const tz = getSettings().timezone, today = fmt.todayISO(tz), day = fmt.addDays(today, 400);
  const g = gameOn(400, '23:59');
  const f = await fan('morning@fans.league-tests.net', [g.H.id], { email: { gameday: true, final: true } });
  const unconfirmed = await fan('unconfirmed-morning@fans.league-tests.net', [g.H.id], { email: { gameday: true } }, { verified: false });
  const notWanted = await fan('no-morning@fans.league-tests.net', [g.H.id], { email: { change: true } });
  const g2 = gameOn(400, '19:30', [g.H.id, g.A.id]);
  const two = await fan('two-games@fans.league-tests.net', [g.A.id, g2.H.id], { email: { gameday: true } });
  setSetting('alerts_gameday_hour', '9');
  const at = hhmm => fmt.zonedEpoch(day, hhmm, tz);
  assert.equal(await notify.gameDay(at('08:59')), null, 'not before 9');
  assert.equal(await notify.gameDay(at('21:00')), null, 'not at night');
  const r = await notify.gameDay(at('09:05'));
  await notify.settled();
  assert.ok(r.emails >= 1);
  const row = db.get("SELECT * FROM email_log WHERE to_addr = ? AND kind = 'alert-gameday'", f.email);
  assert.equal(row.status, 'outbox', 'no mail service: it waits in the outbox');
  assert.equal(row.subject, `Game day: ${g.A.name} at ${g.H.name}, 11:59 PM`);
  assert.ok(row.body_text.includes(`11:59 PM: ${fmt.teamName(g.A)} at ${fmt.teamName(g.H)}`));
  assert.match(row.body_text, new RegExp(`See the game: \\S+/games/${g.id}\n`));
  assert.match(row.body_text, new RegExp(`Stop them: \\S+/alerts/off\\?u=${f.id}&k=gameday&t=`));
  // two games that day: one email with both, the earlier first
  const both = db.get("SELECT * FROM email_log WHERE to_addr = ? AND kind = 'alert-gameday'", two.email);
  assert.equal(both.subject, 'Game day: 2 games today');
  const at1 = both.body_text.indexOf(`7:30 PM: ${fmt.teamName(g2.A)} at ${fmt.teamName(g2.H)}`), at2 = both.body_text.indexOf(`11:59 PM: ${fmt.teamName(g.A)} at ${fmt.teamName(g.H)}`);
  assert.ok(at1 >= 0 && at2 > at1, both.body_text);
  assert.match(both.body_text, new RegExp(`See today's games: \\S+/scores\\?date=${day}\n`));
  for (const u of [unconfirmed, notWanted]) assert.equal(db.get("SELECT 1 FROM email_log WHERE to_addr = ? AND kind = 'alert-gameday'", u.email), undefined, u.email);
  assert.ok(db.get('SELECT * FROM alerts_sent WHERE key = ?', `gameday:${day}`));
  assert.equal(await notify.gameDay(at('10:00')), null, 'once a day');
  // a day without games is looked at once too
  const free = fmt.addDays(day, 3);
  assert.deepEqual(await notify.gameDay(fmt.zonedEpoch(free, '09:30', tz)), { devices: 0, delivered: 0, failed: 0, gone: 0, emails: 0 });
  assert.ok(db.get('SELECT 1 FROM alerts_sent WHERE key = ?', `gameday:${free}`));
  // a game that has started by then is no news
  const later = gameOn(401, '20:00');
  acct.setFollows(f.id, [g.H.id, later.H.id]);
  assert.equal((await notify.gameDay(fmt.zonedEpoch(fmt.addDays(day, 1), '20:30', tz))).emails, 0);

  // the final score, with its goals (a game the fan above doesn't follow)
  const t = gameOn(0, '19:00', [g.H.id, later.H.id]);
  const ff = await fan('final-email@fans.league-tests.net', [t.H.id], { email: { final: true } });
  const nf = await fan('no-final-email@fans.league-tests.net', [t.H.id]);
  games.startGame(t.id);
  const [h1] = skaters(t.id, t.H.id);
  games.addEvent(t.id, { type: 'goal', team_id: t.H.id, period: 1, elapsed: 100, player_id: h1.id });
  games.finalize(t.id, 'REG');
  await notify.settled();
  const fin = db.get("SELECT * FROM email_log WHERE to_addr = ? AND kind = 'alert-final'", ff.email);
  assert.equal(fin.subject, `Final: ${t.H.name} 1, ${t.A.name} 0`);
  assert.ok(fin.body_text.includes(`${fmt.teamName(t.A)} at ${fmt.teamName(t.H)}, ${fmt.fmtDate(today, 'long')}.`));
  assert.ok(fin.body_text.includes(`Goals: ${t.H.abbr}: ${h1.last_name}`));
  assert.match(fin.body_text, new RegExp(`See the box score: \\S+/games/${t.id}\n`));
  assert.match(fin.body_text, new RegExp(`Stop them: \\S+/alerts/off\\?u=${ff.id}&k=final&t=`));
  assert.equal(db.get("SELECT 1 FROM email_log WHERE to_addr = ? AND kind = 'alert-final'", nf.email), undefined);
  assert.deepEqual(to(ff).map(m => m.title), [fin.subject], 'started and finished at once: only the final');
  assert.equal(db.get('SELECT emails FROM alerts_sent WHERE key = ?', `final:${t.id}`).emails, 1);
});

test('league staff: trades to answer and approve, suspensions, penalties to review', async () => {
  const admin = userBy('admin@example.com'), manager = userBy('manager@example.com');
  // made in the office: its address counts as confirmed for office emails
  const id2 = db.insert('users', { email: 'second-admin@office.league-tests.net', name: 'Second Admin', role: 'admin', password_hash: 'x', email_verified: 0 });
  db.run('UPDATE users SET alerts = ? WHERE id = ?', JSON.stringify({ email: { office: true } }), id2);
  const dev = {};
  for (const [k, id] of [['admin', admin.id], ['admin2', id2], ['manager', manager.id]]) {
    const s = browser();
    notify.addDevice(id, s, UA);
    dev[k] = { endpoint: s.endpoint };
  }
  const season = db.get('SELECT * FROM seasons WHERE is_current = 1');
  const other = db.get('SELECT id FROM teams WHERE active = 1 AND id != ? ORDER BY id LIMIT 1', manager.team_id).id;
  const players = tid => db.all("SELECT player_id AS id FROM roster WHERE season_id = ? AND team_id = ? AND status NOT IN ('released', 'traded') ORDER BY player_id", season.id, tid);
  const [m1, m2, m3] = players(manager.team_id), [o1, o2] = players(other);
  const abbrs = `${team(manager.team_id).abbr}, ${team(other).abbr}`;
  const swap = (a, b) => [{ kind: 'player', from_team_id: manager.team_id, to_team_id: other, player_id: a }, { kind: 'player', from_team_id: other, to_team_id: manager.team_id, player_id: b }];

  // the league proposes a trade: the teams' managers are asked
  got.length = 0;
  const t1 = trades.propose({ team_ids: [manager.team_id, other], items: swap(m1.id, o1.id) }, admin);
  await notify.settled();
  assert.deepEqual(to(dev.manager).map(m => [m.title, m.body, m.url, m.tag]),
    [['Trade proposal', `The league office proposed a trade with your team (${abbrs}). Accept or reject it in the league office.`, `/admin/trades/${t1}`, `trade-${t1}`]]);
  assert.equal(to(dev.admin).length, 0, 'whoever did it is not told');
  // the last team to accept sends it to the league (the office answering for that team isn't told)
  got.length = 0;
  trades.respond(t1, manager.team_id, true, manager);
  await notify.settled();
  assert.equal(got.length, 0, 'still waiting for a team');
  trades.respond(t1, other, true, admin);
  await notify.settled();
  assert.deepEqual(to(dev.admin2).map(m => [m.title, m.body]), [['Trade waiting for approval', `Every team accepted the trade between ${abbrs}. It needs the league's approval.`]]);
  assert.equal(to(dev.admin).length, 0);
  assert.equal(to(dev.manager).length, 0);
  const mail2 = db.get("SELECT * FROM email_log WHERE to_addr = 'second-admin@office.league-tests.net' AND kind = 'alert-office'");
  assert.equal(mail2.subject, 'Trade waiting for approval');
  assert.ok(mail2.body_text.includes(`/admin/trades/${t1}`) && mail2.body_text.includes('k=office'));
  // the league decides: the teams hear
  got.length = 0;
  trades.decide(t1, true, 'Welcome aboard.', admin);
  await notify.settled();
  assert.deepEqual(to(dev.manager).map(m => [m.title, m.body]), [['Trade approved', `The league approved the trade between ${abbrs}. Welcome aboard.`]]);
  // a team says no: the other teams hear
  got.length = 0;
  const t2 = trades.propose({ team_ids: [manager.team_id, other], items: swap(m2.id, o2.id) }, manager);
  trades.respond(t2, other, false, admin);
  await notify.settled();
  assert.deepEqual(to(dev.manager).map(m => [m.title, m.body]), [['Trade rejected', `The ${team(other).city} ${team(other).name} rejected the trade between ${abbrs}.`]]);
  assert.equal(db.get('SELECT 1 FROM alerts_sent WHERE key = ?', `trade:${t2}:proposed`), undefined, 'no one to tell: nothing recorded');
  // the league says no
  got.length = 0;
  const t3 = trades.propose({ team_ids: [manager.team_id, other], items: swap(m2.id, o2.id) }, admin);
  trades.decide(t3, false, '', admin);
  await notify.settled();
  assert.deepEqual(to(dev.manager).map(m => [m.title, m.body]), [['Trade proposal', `The league office proposed a trade with your team (${abbrs}). Accept or reject it in the league office.`],
    ['Trade not approved', `The league didn't approve the trade between ${abbrs}. Not approved by the league`]]);

  // a suspension: the player's team's managers hear
  got.length = 0;
  const p = db.get('SELECT * FROM players WHERE id = ?', m3.id);
  const s1 = susp.create({ team_id: manager.team_id, person: `player:${p.id}`, infraction: 'Checking from behind', kind: 'games', games: 2, public: 1 }, admin);
  await notify.settled();
  assert.deepEqual(to(dev.manager).map(m => [m.title, m.body, m.url]),
    [[`Suspension: ${name(p)}`, `${name(p)} (${team(manager.team_id).name}) is suspended for 2 games: Checking from behind.`, `/admin/suspensions/${s1}`]]);

  // a penalty the league reviews, once the scorekeeper has had a moment to fix it
  const g = gameOn(0);
  games.startGame(g.id);
  const [h1, h2] = skaters(g.id, g.H.id);
  got.length = 0;
  const minor = games.addEvent(g.id, { type: 'penalty', team_id: g.H.id, period: 2, elapsed: 400, player_id: h1.id, infraction: 'Tripping', pim: 2 });
  const gm = games.addEvent(g.id, { type: 'penalty', team_id: g.H.id, period: 2, elapsed: 410, player_id: h2.id, infraction: 'Game Misconduct', pim: 10 });
  await notify.settled();
  for (const k of ['admin', 'admin2']) {
    assert.deepEqual(to(dev[k]).map(m => [m.title, m.body, m.url]), [['Penalty to review', `${name(h2)} (${g.H.abbr} vs ${g.A.abbr}): Game Misconduct, 10 min, 2nd 6:50`, '/admin/suspensions#review']], k);
  }
  assert.ok(!db.get('SELECT 1 FROM alerts_sent WHERE key = ?', `review:${minor}`));
  // one fixed within the wait (a misconduct that was a minor) sends nothing
  got.length = 0;
  const fixed = games.addEvent(g.id, { type: 'penalty', team_id: g.A.id, period: 2, elapsed: 500, player_id: skaters(g.id, g.A.id)[0].id, infraction: 'Game Misconduct', pim: 10 });
  await new Promise(r => setTimeout(r, 40));
  games.updateEvent(g.id, fixed, { infraction: 'Tripping', pim: 2 });
  // one the league dealt with in the meantime
  susp.dismissReview(games.addEvent(g.id, { type: 'penalty', team_id: g.A.id, period: 2, elapsed: 520, player_id: skaters(g.id, g.A.id)[1].id, infraction: 'Game Misconduct', pim: 10 }), admin, 'Seen');
  // a penalty from a game long past (a scoresheet finished months later)
  const old = gameOn(-70);
  games.startGame(old.id);
  games.addEvent(old.id, { type: 'penalty', team_id: old.H.id, period: 1, elapsed: 100, player_id: skaters(old.id, old.H.id)[0].id, infraction: 'Game Misconduct', pim: 10 });
  await notify.settled();
  assert.equal(got.length, 0);
  // a minor changed into a match penalty is one to review too
  got.length = 0;
  games.updateEvent(g.id, minor, { infraction: 'Match Penalty', pim: 25 });
  await notify.settled();
  assert.deepEqual(to(dev.admin).map(m => m.title), ['Penalty to review']);
  assert.ok(db.get('SELECT 1 FROM alerts_sent WHERE key = ?', `review:${gm}`));

  // staff who turned office alerts off get none
  db.run('UPDATE users SET alerts = ? WHERE id = ?', JSON.stringify({ push: { office: false } }), manager.id);
  got.length = 0;
  const t4 = trades.propose({ team_ids: [manager.team_id, other], items: swap(m3.id, o2.id) }, admin);
  await notify.settled();
  assert.equal(to(dev.manager).length, 0);
  assert.equal(db.get('SELECT 1 FROM alerts_sent WHERE key = ?', `trade:${t4}:proposed`), undefined, 'it reached no one: not on the list');
  db.run('UPDATE users SET alerts = NULL WHERE id = ?', manager.id);
});

test("devices that turned alerts off are dropped, refusals are counted, and a browser's new address is taken", async () => {
  const f = await fan('devices@fans.league-tests.net', []);
  const gone = browser('gone'), missing = browser('missing'), bad = browser('fail');
  for (const s of [gone, missing, bad]) notify.addDevice(f.id, s, UA);
  const r = await notify.test(f.id);
  assert.deepEqual(r, { devices: 4, delivered: 1, failed: 1, gone: 2 });
  for (const s of [gone, missing]) assert.equal(db.get('SELECT 1 FROM push_subs WHERE endpoint = ?', s.endpoint), undefined, 'alerts turned off in the browser: dropped');
  const row = db.get('SELECT * FROM push_subs WHERE endpoint = ?', bad.endpoint);
  assert.deepEqual([row.fails, row.last_error], [1, 'HTTP 500: push service trouble']);
  // working again: earlier refusals are forgotten (a test to that one device)
  db.run("UPDATE push_subs SET fails = 3, last_error = 'HTTP 503' WHERE endpoint = ?", f.endpoint);
  assert.deepEqual(await notify.test(f.id, db.get('SELECT id FROM push_subs WHERE endpoint = ?', f.endpoint).id), { devices: 1, delivered: 1, failed: 0, gone: 0 });
  assert.deepEqual({ ...db.get('SELECT fails, last_error FROM push_subs WHERE endpoint = ?', f.endpoint) }, { fails: 0, last_error: null });
  // alerts turned on again in that browser: a fresh start
  notify.addDevice(f.id, bad, UA);
  assert.deepEqual({ ...db.get('SELECT fails, last_error FROM push_subs WHERE endpoint = ?', bad.endpoint) }, { fails: 0, last_error: null });
  assert.ok(db.get('SELECT last_ok_at FROM push_subs WHERE endpoint = ?', f.endpoint).last_ok_at > Date.now() - 60000);
  // refused again and again, for days: dropped (not after a few refusals, nor within a few days)
  db.run('UPDATE push_subs SET fails = 2, created_at = ? WHERE endpoint = ?', Date.now() - 5 * 86400000, bad.endpoint);
  await notify.test(f.id);
  assert.equal(db.get('SELECT fails FROM push_subs WHERE endpoint = ?', bad.endpoint).fails, 3);
  db.run('UPDATE push_subs SET fails = 4, created_at = ? WHERE endpoint = ?', Date.now() - 2 * 86400000, bad.endpoint);
  await notify.test(f.id);
  assert.equal(db.get('SELECT fails FROM push_subs WHERE endpoint = ?', bad.endpoint).fails, 5, 'turned on 2 days ago: kept');
  db.run('UPDATE push_subs SET created_at = ?, last_ok_at = ? WHERE endpoint = ?', Date.now() - 30 * 86400000, Date.now() - 2 * 86400000, bad.endpoint);
  await notify.test(f.id);
  assert.equal(db.get('SELECT fails FROM push_subs WHERE endpoint = ?', bad.endpoint).fails, 6, 'worked 2 days ago: kept');
  db.run('UPDATE push_subs SET fails = 4, last_ok_at = ? WHERE endpoint = ?', Date.now() - 5 * 86400000, bad.endpoint);
  await notify.test(f.id);   // the fifth refusal
  assert.equal(db.get('SELECT 1 FROM push_subs WHERE endpoint = ?', bad.endpoint), undefined);
  // a push service pointing somewhere else isn't followed; trouble on the way isn't the device's fault
  const moved = browser('moved'), dropped = browser('drop');
  notify.addDevice(f.id, moved, UA);
  notify.addDevice(f.id, dropped, UA);
  assert.deepEqual(await notify.test(f.id), { devices: 3, delivered: 1, failed: 2, gone: 0 });
  assert.deepEqual(redirected, []);
  assert.equal(db.get('SELECT fails FROM push_subs WHERE endpoint = ?', moved.endpoint).fails, 1);
  const d = db.get('SELECT fails, last_error FROM push_subs WHERE endpoint = ?', dropped.endpoint);
  assert.equal(d.fails, 0);
  assert.ok(d.last_error);
  notify.removeDevice(f.id, { endpoint: moved.endpoint });
  notify.removeDevice(f.id, { endpoint: dropped.endpoint });
  // the push service moved this browser's alerts to a new address: its service worker says so
  const fresh = browser();
  let res = await json('/push/renew', { old: f.endpoint, sub: fresh });
  assert.equal(res.status, 200);
  assert.deepEqual(notify.devices(f.id).map(d => d.endpoint), [fresh.endpoint]);
  res = await json('/push/renew', { old: 'https://fcm.googleapis.com/fcm/send/unknown', sub: browser() });
  assert.equal(res.status, 404);
  res = await json('/push/renew', { old: fresh.endpoint, sub: { endpoint: 'https://evil.example/x', keys: fresh.keys } });
  assert.equal(res.status, 404);
  assert.deepEqual(notify.devices(f.id).map(d => d.endpoint), [fresh.endpoint]);
  // ... to an address the site has already (alerts were turned on again in the meantime): one device
  const again = browser();
  notify.addDevice(f.id, again, UA);
  res = await json('/push/renew', { old: fresh.endpoint, sub: again });
  assert.equal(res.status, 200);
  assert.deepEqual(notify.devices(f.id).map(d => d.endpoint), [again.endpoint]);
});

test('the office: the Alerts page, its settings, and staff alerts on My Account', async () => {
  const admin = await login('admin@example.com', 'admin123');
  const manager = await login('manager@example.com', 'team123');
  let html = await (await request('/admin/alerts', { cookie: admin })).text();
  assert.ok(html.includes('href="/admin/alerts"'), 'in the menu');
  assert.ok(html.includes('Game alerts for fans') && html.includes('Recent alerts') && html.includes('Trade waiting for approval'));
  assert.ok(html.includes('Send a test alert to my devices'));
  assert.equal((await request('/admin/alerts', { cookie: manager })).status, 403);

  let r = await form('/admin/alerts', { alerts_gameday_hour: '7' }, admin);
  assert.match(flashOf(r), /Game alerts are off/);
  assert.deepEqual([getSettings().alerts_on, getSettings().alerts_gameday_hour], ['0', '7']);
  html = await (await request('/account', { cookie: cookieOf(await form('/signup', { email: 'office-off@fans.league-tests.net', password: 'fan-password-1' }), 'hw_sid') })).text();
  assert.ok(html.includes('The league has turned game alerts off for now'));
  r = await form('/admin/alerts', { alerts_on: '1', alerts_gameday_hour: '99' }, admin);
  assert.deepEqual([getSettings().alerts_on, getSettings().alerts_gameday_hour], ['1', '9']);
  got.length = 0;
  r = await form('/admin/alerts/test', {}, admin);
  assert.match(flashOf(r), /test alert is on its way/);

  // staff choose their alerts on the office's account page
  html = await (await request('/admin/account', { cookie: manager })).text();
  assert.ok(html.includes('name="push_office"') && html.includes('Trades, waivers and suspensions for you') && html.includes('name="back" value="/admin/account"'));
  assert.ok(!html.includes('Email alerts start once'), 'a staff address was typed in by the office');
  r = await form('/account/alerts', { back: '/admin/account', push_goal: '1', email_office: '1' }, manager);
  assert.equal(r.headers.get('location'), '/admin/account#alerts');
  assert.equal(flashOf(r), 'Your alerts are saved.');
  const p = prefsOf(userBy('manager@example.com').id);
  assert.deepEqual([p.push.start, p.push.goal, p.push.office, p.email.office], [false, true, false, true]);
  // anywhere else goes back to the account page
  r = await form('/account/alerts', { back: 'https://evil.example/', push_goal: '1' }, manager);
  assert.equal(r.headers.get('location'), '/account#alerts');
});

test('the service worker, and the app a phone adds to its home screen', async () => {
  const r = await request('/sw.js');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /javascript/);
  assert.equal(r.headers.get('cache-control'), 'no-cache');
  assert.equal(r.headers.get('service-worker-allowed'), '/');
  const js = await r.text();
  assert.ok(js.includes("addEventListener('push'") && js.includes('showNotification') && js.includes("addEventListener('notificationclick'") && js.includes('/push/renew'));
  const m = await (await request('/manifest.webmanifest')).json();
  assert.equal(m.display, 'standalone', 'an iPhone shows alerts for sites on the Home Screen that open as apps');
  // on a team's own domain the account page is the league's, and so are its alerts
  const t = db.get('SELECT * FROM teams WHERE active = 1 ORDER BY id LIMIT 1');
  db.run('UPDATE teams SET custom_domain = ? WHERE id = ?', 'alerts-team.example', t.id);
  try {
    for (const [path, status, type] of [['/sw.js', 200, /javascript/], ['/push/renew', 404, /json/], ['/alerts/off?u=1&k=final&t=x', 400, /html/]]) {
      const r2 = await new Promise((resolve, reject) => {
        const body = path === '/push/renew' ? '{}' : '';
        const req = http.request(base + path, { method: body ? 'POST' : 'GET', headers: { Host: 'alerts-team.example', Origin: 'http://alerts-team.example', 'X-Forwarded-For': '203.0.113.9', ...(body ? { 'Content-Type': 'application/json' } : {}) } }, resolve);
        req.on('error', reject);
        req.end(body);
      });
      let text = '';
      for await (const c of r2) text += c;
      assert.equal(r2.statusCode, status, path);
      assert.match(r2.headers['content-type'], type, path);
      if (status === 400) assert.ok(text.includes("This link doesn't work") || text.includes('This link doesn&#39;t work'), path);
    }
  } finally {
    db.run('UPDATE teams SET custom_domain = NULL WHERE id = ?', t.id);
  }
});

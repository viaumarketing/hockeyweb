'use strict';
// Fan accounts: signing up, confirming the address, forgotten passwords, the account page, keeping
// fans out of the league office, and the email the site sends.
process.env.LIVE_MAX_CLIENTS = '1';
for (const k of ['RESEND_API_KEY', 'MAIL_FROM', 'RAILWAY_PUBLIC_DOMAIN']) delete process.env[k];
require('./_env');
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const app = require('../server');
const db = require('../src/db');
const live = require('../src/lib/live');
const mail = require('../src/lib/mail');
const { hashPassword } = require('../src/lib/auth');

let base, server;
test.before(async () => {
  await new Promise(r => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => { server.closeAllConnections(); server.close(); });

// each request comes from its own made-up internet address unless one is given, so the limits of
// one test don't reach another
let addr = 10;
const nextAddr = () => `198.51.100.${addr++}`;
function request(path, { cookie, ip, headers, ...opt } = {}) {
  return fetch(base + path, { redirect: 'manual', ...opt, headers: { Origin: base, 'X-Forwarded-For': ip || nextAddr(), ...(cookie ? { Cookie: cookie } : {}), ...(headers || {}) } });
}
const form = (path, body, opt = {}) => request(path, { method: 'POST', ...opt, headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...(opt.headers || {}) }, body: new URLSearchParams(body).toString() });
const cookieOf = (r, name) => (r.headers.getSetCookie().find(c => c.startsWith(name + '=')) || '').split(';')[0];
const flashOf = r => decodeURIComponent((cookieOf(r, 'hw_flash').split('=')[1] || '')).slice(1);
async function login(email, password) {
  const r = await form('/login', { email, password });
  assert.equal(r.status, 302, `sign in as ${email}`);
  return cookieOf(r, 'hw_sid');
}
async function signupFan(email, password = 'fan-password-1', extra = {}) {
  const r = await form('/signup', { email, password, ...extra });
  assert.equal(r.status, 302, `sign up ${email}`);
  return cookieOf(r, 'hw_sid');
}
const userBy = email => db.get('SELECT * FROM users WHERE lower(email) = lower(?)', email);
const follows = id => db.all('SELECT team_id FROM user_follows WHERE user_id = ? ORDER BY team_id', id).map(r => r.team_id);
const lastEmail = (to, kind) => db.get('SELECT * FROM email_log WHERE to_addr = ? AND kind = ? ORDER BY id DESC LIMIT 1', to, kind);
function linkIn(row, path) {
  const m = row && row.body_text && row.body_text.match(new RegExp(`(https?://\\S+${path.replace(/\?/g, '\\?')}\\?token=([a-f0-9]{64}))`));
  return m ? { url: m[1], path: m[1].replace(/^https?:\/\/[^/]+/, ''), token: m[2] } : null;
}
const setSetting = (k, v) => db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', k, v);
// a request exactly as sent, with a Host header of our choosing
function hostRequest(method, path, host, body) {
  return new Promise((resolve, reject) => {
    const data = body ? new URLSearchParams(body).toString() : '';
    const req = http.request(base + path, { method, headers: { Host: host, 'X-Forwarded-For': nextAddr(), ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(data) } : {}) } }, r => {
      const chunks = [];
      r.on('data', c => chunks.push(c));
      r.on('end', () => resolve({ status: r.statusCode, headers: r.headers, body: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject);
    req.end(data);
  });
}

test('a fan signs up, is signed in, and confirms their email address from the link', async () => {
  const team = db.get('SELECT * FROM teams WHERE active = 1 ORDER BY id LIMIT 1');
  const r = await form('/signup', { name: 'Jordan Fan', email: ' Jordan@Example.test ', password: 'pucks-and-sticks', team_id: team.id });
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('location'), '/account');
  assert.match(flashOf(r), /Welcome! We sent a link to jordan@example\.test/);
  const cookie = cookieOf(r, 'hw_sid');
  const u = userBy('jordan@example.test');
  assert.equal(u.role, 'fan');
  assert.equal(u.email_verified, 0);
  assert.equal(u.name, 'Jordan Fan');
  assert.deepEqual(follows(u.id), [team.id]);
  let page = await (await request('/account', { cookie })).text();
  assert.match(page, /Confirm your email address/);
  assert.match(page, new RegExp(`name="team" value="${team.id}" checked`));
  // no mail service in the tests: the email waits in the outbox, with a link to this site
  const sent = lastEmail('jordan@example.test', 'verify');
  assert.equal(sent.status, 'outbox');
  const link = linkIn(sent, '/account/verify');
  assert.ok(link && link.url.startsWith(`${base}/account/verify?token=`), sent.body_text);
  // the database keeps only a hash of the link's token
  assert.equal(db.get('SELECT 1 FROM user_tokens WHERE token_hash = ?', link.token), undefined);
  const v = await request(link.path, { cookie });
  assert.equal(v.status, 302);
  assert.match(flashOf(v), /confirmed/);
  assert.equal(userBy('jordan@example.test').email_verified, 1);
  page = await (await request('/account', { cookie })).text();
  assert.doesNotMatch(page, /Confirm your email address/);
  // the link works once
  assert.equal((await request(link.path)).status, 400);
});

test('sign-up checks: a taken address, a weak password, a program filling the form, too many from one address', async () => {
  const ip = nextAddr();
  const taken = await form('/signup', { email: 'ADMIN@example.com', password: 'whatever-123' }, { ip });
  assert.equal(taken.status, 409);
  assert.match(await taken.text(), /already has an account/);
  assert.equal((await form('/signup', { email: 'short@example.test', password: 'abc' }, { ip })).status, 400);
  assert.equal((await form('/signup', { email: 'not-an-email', password: 'long-enough-1' }, { ip })).status, 400);
  assert.equal((await form('/signup', { email: 'same@example.test', password: 'Same@Example.test' }, { ip })).status, 400);
  for (const e of ['short@example.test', 'same@example.test']) assert.equal(userBy(e), undefined);
  // the field people can't see was filled in: nothing happens, and the program isn't told
  const bot = await form('/signup', { email: 'bot@example.test', password: 'long-enough-1', website: 'http://spam.example' }, { ip });
  assert.equal(bot.status, 200);
  assert.equal(userBy('bot@example.test'), undefined);
  assert.equal(lastEmail('bot@example.test', 'verify'), undefined);
  // ten new accounts an hour from one internet address
  const busy = nextAddr();
  for (let i = 0; i < 10; i++) assert.equal((await form('/signup', { email: `many${i}@example.test`, password: 'long-enough-1' }, { ip: busy })).status, 302);
  assert.equal((await form('/signup', { email: 'many10@example.test', password: 'long-enough-1' }, { ip: busy })).status, 429);
  assert.equal(userBy('many10@example.test'), undefined);
  assert.equal((await form('/signup', { email: 'many10@example.test', password: 'long-enough-1' })).status, 302, 'another address can');
});

test('after signing in, fans go to their account and staff to the office, unless a page asked', async () => {
  const fan = await signupFan('lands@example.test');
  let r = await form('/login', { email: 'lands@example.test', password: 'fan-password-1' });
  assert.equal(r.headers.get('location'), '/account');
  r = await form('/login', { email: 'LANDS@example.test', password: 'fan-password-1', next: '/schedule?season=1' });
  assert.equal(r.headers.get('location'), '/schedule?season=1');
  r = await form('/login', { email: 'lands@example.test', password: 'fan-password-1', next: '//evil.example' });
  assert.equal(r.headers.get('location'), '/account');
  r = await form('/login', { email: 'admin@example.com', password: 'admin123' });
  assert.equal(r.headers.get('location'), '/admin');
  // already signed in: the sign-in and sign-up pages send each home
  assert.equal((await request('/login', { cookie: fan })).headers.get('location'), '/account');
  assert.equal((await request('/signup', { cookie: fan })).headers.get('location'), '/account');
  assert.equal((await request('/login', { cookie: cookieOf(r, 'hw_sid') })).headers.get('location'), '/admin');
  // the account pages are personal: not kept by browsers, not listed by search engines
  for (const p of ['/login', '/signup', '/forgot']) {
    const pg = await request(p);
    assert.equal(pg.status, 200, p);
    assert.equal(pg.headers.get('cache-control'), 'no-store', p);
    assert.match(await pg.text(), /<meta name="robots" content="noindex">/, p);
  }
  assert.match(await (await request('/robots.txt')).text(), /^Disallow: \/account$/m);
  // a wrong password shows the sign-in page again, with the address kept
  const wrong = await form('/login', { email: 'lands@example.test', password: 'nope' });
  assert.equal(wrong.status, 401);
  assert.match(await wrong.text(), /value="lands@example.test"/);
});

test('a fan never reaches the league office', async () => {
  const fan = await signupFan('nosy@example.test');
  for (const p of ['/admin', '/admin/users', '/admin/settings', '/admin/fans', '/admin/nowhere']) {
    const r = await request(p, { cookie: fan });
    assert.equal(r.status, 302, p);
    assert.equal(r.headers.get('location'), '/account', p);
  }
  const g = db.get('SELECT id FROM games LIMIT 1');
  const api = await request(`/admin/api/games/${g.id}`, { cookie: fan, headers: { Accept: 'application/json' } });
  assert.equal(api.status, 403);
  assert.deepEqual(await api.json(), { error: 'League staff only' });
  const post = await form('/admin/users', { email: 'sneaky@example.test', password: 'long-enough-1', role: 'admin' }, { cookie: fan });
  assert.equal(post.status, 302);
  assert.equal(userBy('sneaky@example.test'), undefined);
  const set = await form('/admin/settings', { league_name: 'Taken Over' }, { cookie: fan });
  assert.equal(set.status, 302);
  assert.notEqual(require('../src/lib/settings').getSettings().league_name, 'Taken Over');
  // the links each kind of visitor sees
  assert.match(await (await request('/standings', { cookie: fan })).text(), /<a class="nav-acct signed" href="\/account"[^>]*><span class="nav-acct-i" aria-hidden="true">N<\/span><span class="nav-acct-t">My account<\/span>/);
  assert.match(await (await request('/standings')).text(), /<a class="nav-acct" href="\/login\?next=%2Fstandings"[^>]*>.*?<span class="nav-acct-t">Sign in<\/span>/);
  assert.match(await (await request('/')).text(), /<a class="nav-acct" href="\/login" /);
  const admin = await login('admin@example.com', 'admin123');
  const staffPage = await (await request('/standings', { cookie: admin })).text();
  assert.match(staffPage, /<a class="nav-acct signed" href="\/admin"[^>]*>.*?<span class="nav-acct-t">League office<\/span>/);
  assert.match(staffPage, /<a href="\/admin">League office<\/a>/);
});

// a response that must end soon (fetch would wait for a live stream to close)
function raw(p, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.get(base + p, { headers }, r => {
      const chunks = [];
      r.on('data', c => chunks.push(c));
      r.on('end', () => resolve({ status: r.statusCode, body: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject);
    req.setTimeout(3000, () => { req.destroy(); reject(new Error(`${p} did not finish`)); });
  });
}
function stream(headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.get(base + '/api/live', { headers }, r => {
      r.once('data', c => { req.setTimeout(0); resolve({ first: String(c), close: () => req.destroy() }); });
    });
    req.on('error', reject);
    req.setTimeout(3000, () => { req.destroy(); reject(new Error('the live stream sent nothing')); });
  });
}
async function settled(n) {
  for (let i = 0; i < 100 && live.clientCount() !== n; i++) await new Promise(r => setTimeout(r, 10));
  assert.equal(live.clientCount(), n);
}

test('when live updates are full, a fan waits like any visitor; league staff still get through', async () => {
  const fan = await signupFan('watcher@example.test');
  const admin = await login('admin@example.com', 'admin123');
  // LIVE_MAX_CLIENTS is 1 here
  const first = await stream();
  await settled(1);
  assert.equal((await raw('/api/live', { Cookie: fan })).body, 'retry: 30000\n\n');
  const staff = await stream({ Cookie: admin });
  assert.equal(staff.first, 'retry: 3000\n\n');
  await settled(2);
  first.close();
  staff.close();
  await settled(0);
});

test('forgotten password: the same answer for any address, and a link that signs out everywhere else', async () => {
  const email = 'forgetful@example.test';
  const old = await signupFan(email, 'old-password-1');
  const none = await form('/forgot', { email: 'nobody-here@example.test' });
  const some = await form('/forgot', { email: email.toUpperCase() });
  assert.equal(none.status, 200);
  assert.equal(some.status, 200);
  const hide = h => h.replace(/[\w.+-]+@example\.test/gi, 'X');
  assert.equal(hide(await none.text()), hide(await some.text()), 'the page does not say whether an account exists');
  assert.equal(lastEmail('nobody-here@example.test', 'reset'), undefined);
  const link = linkIn(lastEmail(email, 'reset'), '/reset');
  assert.ok(link);
  const page = await request(link.path);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Choose a new password/);
  // a password that's too short: nothing changes, and the link still works
  assert.equal((await form('/reset', { token: link.token, password: 'short' })).status, 400);
  const done = await form('/reset', { token: link.token, password: 'new-password-1' });
  assert.equal(done.status, 302);
  assert.equal(done.headers.get('location'), '/account');
  const fresh = cookieOf(done, 'hw_sid');
  assert.equal((await request('/account', { cookie: fresh })).status, 200);
  assert.equal((await request('/account', { cookie: old })).status, 302, 'signed out everywhere else');
  assert.equal((await form('/login', { email, password: 'old-password-1' })).status, 401);
  assert.equal((await form('/login', { email, password: 'new-password-1' })).status, 302);
  // the link reached their inbox, so the address is theirs
  assert.equal(userBy(email).email_verified, 1);
  // a link works once
  assert.equal((await form('/reset', { token: link.token, password: 'another-password-1' })).status, 400);
  assert.equal((await request(link.path)).status, 400);
  assert.equal((await request('/reset?token=../../etc')).status, 400);
});

test('password links: only the newest works, they expire, a changed address stops them, three an hour', async () => {
  const email = 'linky@example.test';
  const cookie = await signupFan(email, 'linky-password-1');
  await form('/forgot', { email });
  const first = linkIn(lastEmail(email, 'reset'), '/reset');
  await form('/forgot', { email });
  const second = linkIn(lastEmail(email, 'reset'), '/reset');
  assert.notEqual(first.token, second.token);
  assert.equal((await request(first.path)).status, 400);
  assert.equal((await request(second.path)).status, 200);
  db.run('UPDATE user_tokens SET expires_at = ? WHERE user_id = ?', Date.now() - 1, userBy(email).id);
  assert.equal((await request(second.path)).status, 400, 'expired');
  // a link sent to the old address stops working when the address changes
  await form('/forgot', { email });
  const third = linkIn(lastEmail(email, 'reset'), '/reset');
  assert.equal((await request(third.path)).status, 200);
  const moved = await form('/account/profile', { name: 'Linky', email: 'linky.new@example.test', current: 'linky-password-1' }, { cookie });
  assert.match(flashOf(moved), /Saved/);
  assert.equal((await request(third.path)).status, 400);
  assert.equal((await form('/reset', { token: third.token, password: 'taken-over-1' })).status, 400);
  // at most three password emails an hour to one address, whatever the page says
  const capped = 'capped@example.test';
  await signupFan(capped);
  for (let i = 0; i < 5; i++) assert.equal((await form('/forgot', { email: capped })).status, 200);
  assert.equal(db.get("SELECT COUNT(*) AS n FROM email_log WHERE to_addr = ? AND kind = 'reset'", capped).n, 3);
});

test('the account page: teams, name, email, password, and deleting the account', async () => {
  const email = 'owner@example.test';
  const cookie = await signupFan(email, 'owner-password-1');
  const other = await login(email, 'owner-password-1');   // signed in on another device too
  const id = userBy(email).id;
  const teams = db.all('SELECT id FROM teams WHERE active = 1 ORDER BY id LIMIT 3').map(t => t.id);
  let r = await request('/account/teams', { method: 'POST', cookie, headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: `team=${teams[0]}&team=${teams[1]}&team=99999&team=x` });
  assert.match(flashOf(r), /You follow 2 teams/);
  assert.deepEqual(follows(id), teams.slice(0, 2));
  r = await form('/account/teams', { team: teams[2] }, { cookie });
  assert.deepEqual(follows(id), [teams[2]]);
  // a new name needs no password
  r = await form('/account/profile', { name: 'Olive Owner', email }, { cookie });
  assert.equal(userBy(email).name, 'Olive Owner');
  // a new address does
  r = await form('/account/profile', { name: 'Olive Owner', email: 'owner2@example.test', current: 'wrong-password' }, { cookie });
  assert.match(flashOf(r), /wasn't changed/);
  assert.ok(userBy(email));
  r = await form('/account/profile', { name: 'Olive Owner', email: 'admin@example.com', current: 'owner-password-1' }, { cookie });
  assert.match(flashOf(r), /already has an account/);
  r = await form('/account/profile', { name: 'Olive Owner', email: 'Owner2@Example.test', current: 'owner-password-1' }, { cookie });
  const u = userBy('owner2@example.test');
  assert.equal(u.id, id);
  assert.equal(u.email, 'owner2@example.test');
  assert.equal(u.email_verified, 0);
  // the old address is told, and the new one gets a link to confirm it
  assert.match(lastEmail(email, 'email-changed').body_text, /changed to o…@example\.test/);
  assert.ok(linkIn(lastEmail('owner2@example.test', 'verify'), '/account/verify'));
  // a new password needs the current one; other devices are signed out, this one isn't
  const hash = u.password_hash;
  r = await form('/account/password', { current: 'nope', password: 'owner-password-2' }, { cookie });
  assert.equal(userBy('owner2@example.test').password_hash, hash);
  r = await form('/account/password', { current: 'owner-password-1', password: 'abc' }, { cookie });
  assert.equal(userBy('owner2@example.test').password_hash, hash);
  r = await form('/account/password', { current: 'owner-password-1', password: 'owner-password-2' }, { cookie });
  assert.match(flashOf(r), /Password changed/);
  assert.equal((await request('/account', { cookie })).status, 200);
  assert.equal((await request('/account', { cookie: other })).status, 302);
  assert.ok(lastEmail('owner2@example.test', 'password-changed'));
  // deleting needs the password; then the account, its teams and its sign-ins are gone
  r = await form('/account/delete', { current: 'owner-password-1' }, { cookie });
  assert.ok(userBy('owner2@example.test'));
  r = await form('/account/delete', { current: 'owner-password-2' }, { cookie });
  assert.equal(r.headers.get('location'), '/');
  assert.equal(cookieOf(r, 'hw_sid'), 'hw_sid=');
  assert.equal(userBy('owner2@example.test'), undefined);
  assert.deepEqual(follows(id), []);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?', id).n, 0);
  assert.equal((await request('/account', { cookie })).status, 302);
  // the home page says so
  const home = await request('/', { headers: { Cookie: cookieOf(r, 'hw_flash') } });
  assert.match(await home.text(), /class="alert alert-ok" role="status">Your account was deleted\./);
});

test('password checks on the account page are limited, so a borrowed signed-in browser cannot guess', async () => {
  const cookie = await signupFan('guess@example.test', 'guess-password-1');
  const hash = userBy('guess@example.test').password_hash;
  for (let i = 0; i < 10; i++) await form('/account/password', { current: 'wrong' + i, password: 'whatever-123' }, { cookie });
  const r = await form('/account/password', { current: 'guess-password-1', password: 'whatever-123' }, { cookie });
  assert.match(flashOf(r), /Too many tries/);
  assert.equal(userBy('guess@example.test').password_hash, hash);
});

test('staff use the same pages: a password link takes them to the office, and they cannot delete themselves', async () => {
  const team = db.get('SELECT id FROM teams WHERE active = 1 LIMIT 1');
  db.insert('users', { email: 'coach@example.test', name: 'Coach', password_hash: hashPassword('coach-password-1'), role: 'team', team_id: team.id, email_verified: 1 });
  await form('/forgot', { email: 'coach@example.test' });
  const link = linkIn(lastEmail('coach@example.test', 'reset'), '/reset');
  const r = await form('/reset', { token: link.token, password: 'coach-password-2' });
  assert.equal(r.headers.get('location'), '/admin');
  const cookie = cookieOf(r, 'hw_sid');
  assert.equal((await request('/admin', { cookie })).status, 200);
  const page = await (await request('/account', { cookie })).text();
  assert.match(page, /Go to the league office/);
  assert.doesNotMatch(page, /Delete my account/);
  const d = await form('/account/delete', { current: 'coach-password-2' }, { cookie });
  assert.match(flashOf(d), /removed by the league office/);
  assert.ok(userBy('coach@example.test'));
});

test('the league office lists fans apart from staff, and can help them', async () => {
  const admin = await login('admin@example.com', 'admin123');
  await signupFan('listed@example.test');
  const users = await (await request('/admin/users', { cookie: admin })).text();
  assert.ok(!users.includes('listed@example.test'));
  assert.match(users, /\d+ fan accounts aren't listed here/);
  const fans = await (await request('/admin/fans?q=LISTED', { cookie: admin })).text();
  assert.ok(fans.includes('listed@example.test'));
  // staff never show here, searched for or not
  for (const q of ['', 'example']) {
    const list = await (await request(`/admin/fans${q ? '?q=' + q : ''}`, { cookie: admin })).text();
    assert.ok(list.includes('listed@example.test'), q);
    assert.ok(!list.includes('scorekeeper@example.com'), q);
  }
  assert.ok(!(await (await request('/admin/fans?q=%25', { cookie: admin })).text()).includes('listed@example.test'), 'a % is just a %');
  const sk = await login('scorekeeper@example.com', 'score123');
  for (const p of ['/admin/fans', '/admin/email']) assert.equal((await request(p, { cookie: sk })).status, 403, p);
  const id = userBy('listed@example.test').id;
  let r = await form(`/admin/fans/${id}/reset`, {}, { cookie: admin });
  assert.match(flashOf(r), /in the outbox/);
  assert.ok(linkIn(lastEmail('listed@example.test', 'reset'), '/reset'));
  await form(`/admin/fans/${id}/verify`, {}, { cookie: admin });
  assert.equal(userBy('listed@example.test').email_verified, 1);
  // this page only removes fans
  const staffId = userBy('scorekeeper@example.com').id;
  assert.equal((await form(`/admin/fans/${staffId}/delete`, {}, { cookie: admin })).status, 404);
  assert.ok(userBy('scorekeeper@example.com'));
  r = await form(`/admin/fans/${id}/delete`, {}, { cookie: admin });
  assert.equal(userBy('listed@example.test'), undefined);
  // the Email page: no mail service yet, so the outbox and what each email says
  const page = await (await request('/admin/email', { cookie: admin })).text();
  assert.match(page, /Not set up: emails wait in the outbox/);
  assert.match(page, /\/reset\?token=[a-f0-9]{64}/);
  r = await form('/admin/email/test', {}, { cookie: admin });
  assert.match(flashOf(r), /in the outbox/);
  assert.equal(lastEmail('admin@example.com', 'test').status, 'outbox');
  r = await form('/admin/email/clear', {}, { cookie: admin });
  assert.equal(db.get("SELECT COUNT(*) AS n FROM email_log WHERE status = 'outbox'").n, 0);
});

test('with a mail service set up, email goes out through Resend, and only whether it went is kept', async () => {
  const realFetch = global.fetch;
  const calls = [];
  let reply = { status: 200, body: { id: 'email-1' } };
  global.fetch = async (url, opt) => {
    if (!String(url).startsWith('https://api.resend.com/')) return realFetch(url, opt);
    calls.push({ url: String(url), opt });
    return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { 'Content-Type': 'application/json' } });
  };
  process.env.RESEND_API_KEY = 're_test_key';
  process.env.MAIL_FROM = 'office@league.example';
  try {
    const email = 'sent@example.test';
    await signupFan(email);
    await mail.settled();
    assert.equal(calls.length, 1);
    const [c] = calls;
    assert.equal(c.url, 'https://api.resend.com/emails');
    assert.equal(c.opt.method, 'POST');
    assert.equal(c.opt.headers.Authorization, 'Bearer re_test_key');
    const b = JSON.parse(c.opt.body);
    assert.deepEqual(b.to, [email]);
    assert.match(b.from, /^"[^"<>]+" <office@league\.example>$/);
    assert.match(b.subject, /^Confirm your email/);
    assert.match(b.html, /\/account\/verify\?token=[a-f0-9]{64}/);
    assert.match(b.text, /\/account\/verify\?token=[a-f0-9]{64}/);
    const row = lastEmail(email, 'verify');
    assert.equal(row.status, 'sent');
    assert.equal(row.body_text, null, 'what a sent email said is not kept');
    // a whole From line is used as it is
    process.env.MAIL_FROM = 'League Office <office@league.example>';
    assert.equal(mail.fromLine(), 'League Office <office@league.example>');
    // a refusal is written down, with Resend's reason
    reply = { status: 422, body: { message: 'The league.example domain is not verified.' } };
    await form('/forgot', { email });
    await mail.settled();
    const failed = lastEmail(email, 'reset');
    assert.equal(failed.status, 'failed');
    assert.match(failed.error, /^HTTP 422: The league\.example domain is not verified\.$/);
    // names and addresses typed by people are escaped in the email
    const html = mail.compose({ heading: 'Hi <b>', lines: ['<script>x</script>'], button: { label: 'Go', url: 'https://x.example/?a=1&b="2"' } }).html;
    assert.ok(!html.includes('<script>x') && !html.includes('<b>') && html.includes('&lt;script&gt;') && html.includes('a=1&amp;b=&quot;2&quot;'));
  } finally {
    global.fetch = realFetch;
    delete process.env.RESEND_API_KEY;
    delete process.env.MAIL_FROM;
  }
});

test("links in emails use the league's own address, never one a visitor's browser made up", async () => {
  const email = 'origin@example.test';
  await signupFan(email);
  // nothing else known (a computer of your own): the address the request came to
  await hostRequest('POST', '/forgot', 'localhost:9999', { email });
  assert.ok(linkIn(lastEmail(email, 'reset'), '/reset').url.startsWith('http://localhost:9999/reset?token='));
  process.env.RAILWAY_PUBLIC_DOMAIN = 'league-test.up.railway.app';
  try {
    await hostRequest('POST', '/forgot', 'evil.example', { email });
    assert.ok(linkIn(lastEmail(email, 'reset'), '/reset').url.startsWith('https://league-test.up.railway.app/reset?token='));
    setSetting('site_url', 'https://www.example-league.ca/');
    await hostRequest('POST', '/forgot', 'evil.example', { email });
    assert.ok(linkIn(lastEmail(email, 'reset'), '/reset').url.startsWith('https://www.example-league.ca/reset?token='));
  } finally {
    delete process.env.RAILWAY_PUBLIC_DOMAIN;
    setSetting('site_url', '');
  }
});

test("on a team's own domain, the account pages are the league's", async () => {
  const t = db.get('SELECT * FROM teams WHERE active = 1 ORDER BY id LIMIT 1');
  db.run('UPDATE teams SET custom_domain = ? WHERE id = ?', 'fans-team.example', t.id);
  try {
    for (const p of ['/signup', '/login', '/forgot']) {
      const r = await hostRequest('GET', p, 'fans-team.example');
      assert.equal(r.status, 200, p);
      assert.match(r.body, /class="card acct-card"/, p);
    }
    assert.equal((await hostRequest('GET', '/account', 'fans-team.example')).headers.location, '/login?next=%2Faccount');
    // the team site itself links to signing in on the league site
    const home = await hostRequest('GET', '/', 'fans-team.example');
    assert.match(home.body, /<a href="\/login">Sign in<\/a>/);
  } finally {
    db.run('UPDATE teams SET custom_domain = NULL WHERE id = ?', t.id);
  }
});

test('signing in, followed teams, emailed links and the email log leave the cached standings and stats alone', async () => {
  const email = 'quiet@example.test';
  await signupFan(email, 'quiet-password-1');
  const team = db.get('SELECT id FROM teams WHERE active = 1 LIMIT 1');
  const v0 = db.getVersion();
  const cookie = await login(email, 'quiet-password-1');
  await form('/account/teams', { team: team.id }, { cookie });
  await form('/forgot', { email });
  await form('/account/verify/resend', {}, { cookie });
  await form('/logout', {}, { cookie });
  assert.deepEqual(follows(userBy(email).id), [team.id]);
  assert.ok(lastEmail(email, 'reset'));
  assert.equal(db.getVersion(), v0);
});

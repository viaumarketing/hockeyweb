'use strict';
// Going live: the demo league comes off a site that started with it (REMOVE_DEMO_DATA=1 on the
// server, once). The league office keeps its accounts, people keep theirs, the demo's own
// scorekeeper and team manager go, and a copy of the database from before is kept.
process.env.MAIL_GAP_MS = '0';
for (const k of ['RESEND_API_KEY', 'MAIL_FROM', 'RAILWAY_PUBLIC_DOMAIN', 'STRIPE_SECRET_KEY', 'DEMO_SIMULATOR', 'REMOVE_DEMO_DATA', 'ADMIN_EMAIL', 'ADMIN_PASSWORD']) delete process.env[k];
require('./_env');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { DatabaseSync } = require('node:sqlite');
const app = require('../server');
const db = require('../src/db');
const seed = require('../src/seed');
const passes = require('../src/lib/passes');
const { hashPassword } = require('../src/lib/auth');
const { getSettings, setSettings, demoMode, DEFAULTS } = require('../src/lib/settings');

let base, server;
test.before(async () => {
  await new Promise(r => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => { server.closeAllConnections(); server.close(); delete process.env.DEMO_SIMULATOR; });

let addr = 10;
function request(p, { cookie, headers, ...opt } = {}) {
  return fetch(base + p, { redirect: 'manual', ...opt, headers: { Origin: base, 'X-Forwarded-For': `198.51.100.${addr++ % 250}`, ...(cookie ? { Cookie: cookie } : {}), ...(headers || {}) } });
}
const form = (p, body, cookie) => request(p, { method: 'POST', cookie, headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString() });
const cookieOf = (r, name) => (r.headers.getSetCookie().find(c => c.startsWith(`${name}=`)) || '').split(';')[0];
const signIn = async (email, password) => cookieOf(await form('/login', { email, password }), 'hw_sid');

const count = t => db.get(`SELECT COUNT(*) AS n FROM ${t}`).n;
const tables = () => db.all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").map(r => r.name);
// what stays when the demo comes off: accounts and their sign-ins, the server's keys, the penalty
// rules, and the new league's season, division and settings
const STAYS = ['users', 'sessions', 'user_tokens', 'push_subs', 'secrets', 'penalty_classes', 'penalty_types', 'seasons', 'divisions', 'settings'];

test('the demo league comes off once: the league office keeps its accounts, and a copy from before is kept', async () => {
  // before: the demo league, its admin signed in, a fan who signed up and follows a team, staff the
  // office added (a team manager), another league office account, and the demo's scorekeeper and
  // team manager
  const team = db.get('SELECT id FROM teams ORDER BY id LIMIT 1').id;
  const admin = await signIn('admin@example.com', 'admin123');
  assert.ok(admin, 'the demo admin signs in');
  const fan = db.insert('users', { email: 'a.fan@mail.test', name: 'A Fan', password_hash: hashPassword('fan-password-1'), role: 'fan', email_verified: 1 });
  db.run('INSERT INTO user_follows (user_id, team_id) VALUES (?, ?)', fan, team);
  const helper = db.insert('users', { email: 'helper@mail.test', name: 'Team Helper', password_hash: hashPassword('helper-password-1'), role: 'team', team_id: team });
  db.insert('users', { email: 'second.admin@mail.test', name: 'Second Admin', password_hash: hashPassword('admin-password-2'), role: 'admin' });
  const before = { teams: count('teams'), players: count('players'), games: count('games'), news: count('news') };
  assert.ok(before.teams > 0 && before.players > 0 && before.games > 0 && before.news > 0, 'the demo is there');
  assert.ok(count('suspensions') && count('trades') && count('waivers') && count('sponsors') && count('cameras') && count('officials'), 'and the rest of it');
  const rules = count('penalty_types');
  process.env.DEMO_SIMULATOR = '1';
  assert.equal(demoMode(), true, 'the demo runs');
  assert.equal(passes.demo(), true, 'with its free checkout');

  const r = seed.removeDemo();
  assert.deepEqual(r.removed, { ...before, accounts: 2 });
  assert.deepEqual(r.kept, { admins: 2, others: 2 });
  assert.equal(r.created, null, 'the site has its league office account');
  assert.equal(r.demoPassword, true, "the demo admin's password is the README's");

  // nothing of the demo is left; a new league's season, division and name
  const left = tables().filter(t => !STAYS.includes(t) && count(t) > 0);
  assert.deepEqual(left, [], 'every other table is empty');
  assert.deepEqual(db.all('SELECT name, is_current FROM seasons').map(x => [x.name.length, x.is_current]), [[7, 1]], 'one season, the current one');
  assert.deepEqual(db.all('SELECT name FROM divisions').map(x => x.name), ['League']);
  const s = getSettings();
  assert.equal(s.league_name, 'My Junior Hockey League');
  assert.equal(s.contact_email, DEFAULTS.contact_email, "the demo's contact details are gone");
  assert.equal(s.waivers_on, '0', "the demo's waiver rule is gone");
  assert.ok(s.demo_removed_at);
  assert.equal(count('penalty_types'), rules, 'the penalty rules stay');

  // accounts: the league office's and people's stay; the demo's scorekeeper and team manager go
  assert.deepEqual(db.all('SELECT email FROM users ORDER BY email').map(u => u.email), ['a.fan@mail.test', 'admin@example.com', 'helper@mail.test', 'second.admin@mail.test']);
  assert.equal(db.get('SELECT team_id FROM users WHERE id = ?', helper).team_id, null, "the helper's team is gone");
  assert.equal(count('user_follows'), 0, "the fan's followed team is gone");
  assert.equal((await request('/admin', { cookie: admin })).status, 200, 'the league office is still signed in');
  assert.equal(await signIn('manager@example.com', 'team123'), '', "the demo's team manager can't sign in");
  assert.equal(await signIn('scorekeeper@example.com', 'score123'), '', "nor its scorekeeper");
  assert.ok(await signIn('second.admin@mail.test', 'admin-password-2'), 'another league office account signs in');

  // the demo stops for good, though DEMO_SIMULATOR is still set: no live games, no free passes
  assert.equal(demoMode(), false);
  assert.equal(passes.demo(), false);
  assert.equal((await request('/passes/demo?kind=month', { cookie: admin })).headers.get('location'), '/passes');

  // the site works with nothing in it
  for (const p of ['/', '/scores', '/schedule', '/standings', '/stats', '/teams', '/news', '/transactions', '/suspensions', '/awards', '/records', '/watch']) {
    assert.equal((await request(p)).status, 200, p);
  }
  for (const p of ['/admin/teams', '/admin/schedule', '/admin/players', '/admin/waivers', '/admin/alerts/daily-report', '/admin/users']) {
    assert.equal((await request(p, { cookie: admin })).status, 200, p);
  }

  // the copy from before has all of it
  assert.match(path.relative(db.DATA_DIR, r.backup), /^backups[/\\]before-removing-demo-\d{8}-\d{4}\.db$/);
  const copy = new DatabaseSync(r.backup, { readOnly: true });
  try {
    assert.equal(copy.prepare('SELECT COUNT(*) AS n FROM teams').get().n, before.teams);
    assert.equal(copy.prepare('SELECT COUNT(*) AS n FROM games').get().n, before.games);
    assert.equal(copy.prepare('SELECT COUNT(*) AS n FROM users').get().n, 6);
  } finally { copy.close(); }

  // the log says what happened, with counts and no one's address or password
  const lines = seed.removalLines(r).join('\n');
  assert.match(lines, new RegExp(`Removed the demo league: ${before.teams} teams, ${before.players} players, ${before.games} games, ${before.news} news stories and 2 demo accounts`));
  assert.match(lines, /Kept 2 league office accounts and 2 other accounts\. A copy of the database from before is in backups.before-removing-demo-/);
  assert.match(lines, /still has the demo password \(admin123\): change it in My Account/);
  assert.doesNotMatch(lines, /mail\.test|admin-password|Admin login/);

  // once: a second time changes nothing
  const users = count('users');
  assert.equal(seed.removeDemo(), null);
  assert.deepEqual(seed.removalLines(null), ['The demo league was removed before: nothing to do.']);
  assert.equal(count('users'), users);
  assert.equal(fs.readdirSync(path.dirname(r.backup)).filter(f => f.startsWith('before-removing-demo-')).length, 1, 'one copy');
});

test('a site left with no league office account gets one, from ADMIN_EMAIL and ADMIN_PASSWORD', async () => {
  // as if the demo had lost its admins: the account named by ADMIN_EMAIL becomes the league office's
  setSettings({ demo_removed_at: '' });
  db.run("DELETE FROM users WHERE role = 'admin'");
  Object.assign(process.env, { ADMIN_EMAIL: 'helper@mail.test', ADMIN_PASSWORD: 'new-office-password-1' });
  try {
    const r = seed.removeDemo();
    assert.deepEqual(r.created, { email: 'helper@mail.test', password: 'new-office-password-1' });
    assert.deepEqual(r.kept, { admins: 1, others: 1 });
    assert.equal(db.get("SELECT role FROM users WHERE email = 'helper@mail.test'").role, 'admin');
    assert.ok(await signIn('helper@mail.test', 'new-office-password-1'), 'it signs in with the new password');
    assert.match(seed.removalLines(r).join('\n'), /Admin login: helper@mail\.test \/ new-office-password-1/);
  } finally {
    delete process.env.ADMIN_EMAIL;
    delete process.env.ADMIN_PASSWORD;
  }
});

test('on the server: REMOVE_DEMO_DATA=1 removes the demo at start, and DEMO_SIMULATOR no longer starts it', async () => {
  // a new site started with both: the demo is made, then removed, and its live games don't start
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hockeyweb-remove-'));
  const env = { ...process.env, DATA_DIR: dir, PORT: '0', REMOVE_DEMO_DATA: '1', DEMO_SIMULATOR: '1' };
  delete env.NODE_TEST_CONTEXT;
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(__dirname, '..', 'server.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  try {
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`the server didn't start:\n${out}`)), 90000);
      const read = d => { out += d; if (/running on/.test(out)) { clearTimeout(t); resolve(); } };
      child.stdout.on('data', read);
      child.stderr.on('data', read);
      child.on('exit', code => { clearTimeout(t); reject(new Error(`the server stopped (${code}):\n${out}`)); });
    });
  } finally {
    child.kill();
  }
  assert.match(out, /Seeded demo league/);
  assert.match(out, /Removed the demo league: 12 teams, \d+ players, \d+ games/);
  assert.match(out, /\[simulator\] not started: the demo league was removed/);
  assert.match(out, /My Junior Hockey League running on/);
  assert.doesNotMatch(out, /demo games running/);
  fs.rmSync(dir, { recursive: true, force: true });
});

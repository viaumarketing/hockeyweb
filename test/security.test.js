'use strict';
// Sign-in, sessions, permissions, uploads, backups and what the public site shows about players.
require('./_env');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const app = require('../server');
const db = require('../src/db');
const { hashPassword } = require('../src/lib/auth');
const { safeNext } = require('../src/routes/auth');
const backup = require('../src/lib/backup');
const fmt = require('../src/lib/format');

let base, server;
test.before(async () => {
  await new Promise(r => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

// each test signs in from its own made-up address, so the sign-in limits of one don't reach another
let addr = 10;
const nextAddr = () => `198.51.100.${addr++}`;
function request(path, { cookie, ip, headers, ...opt } = {}) {
  return fetch(base + path, { redirect: 'manual', ...opt, headers: { Origin: base, ...(cookie ? { Cookie: cookie } : {}), ...(ip ? { 'X-Forwarded-For': ip } : {}), ...(headers || {}) } });
}
const form = (path, body, opt = {}) => request(path, { method: 'POST', ...opt, headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...(opt.headers || {}) }, body: new URLSearchParams(body).toString() });
const cookieOf = (r, name) => (r.headers.getSetCookie().find(c => c.startsWith(name + '=')) || '').split(';')[0];
async function login(email, password, ip = nextAddr()) {
  const r = await form('/login', { email, password }, { ip });
  assert.equal(r.status, 302, `sign in as ${email}`);
  return cookieOf(r, 'hw_sid');
}
// the message a change left for the next page
async function flash(r, cookie) {
  const f = cookieOf(r, 'hw_flash');
  assert.ok(f, 'a message was left');
  const page = await request(r.headers.get('location'), { cookie: `${cookie}; ${f}` });
  const html = await page.text();
  const m = html.match(/class="(?:alert|flash)[^"]*"[^>]*>([\s\S]*?)<\/div>/);
  return { html, text: m ? m[1].replace(/<[^>]+>/g, '').trim() : decodeURIComponent(f.split('=')[1]).slice(1), cleared: cookieOf(page, 'hw_flash') === 'hw_flash=' };
}
const newUser = (email, password, role = 'team', team_id = null) => db.insert('users', { email, name: email.split('@')[0], password_hash: hashPassword(password), role, team_id });
const today = () => fmt.todayISO(require('../src/lib/settings').getSettings().timezone);
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

test('after signing in, only a path on this site is followed', () => {
  for (const ok of ['/admin', '/admin/games/4?x=1', '/standings']) assert.equal(safeNext(ok), ok);
  for (const bad of ['//evil.example', '/\\evil.example', 'https://evil.example', 'javascript:alert(1)', '/ad min', '/admin\t', '/\x00', '', null, undefined, ['/admin'], '/' + 'a'.repeat(600)]) {
    assert.equal(safeNext(bad), '/admin', JSON.stringify(bad));
  }
});

test('sessions: the database keeps a hash of the token, emails sign in in any case, old sessions still work', async () => {
  const cookie = await login('ADMIN@Example.com', 'admin123');
  const token = cookie.split('=')[1];
  assert.equal(db.get('SELECT 1 FROM sessions WHERE token = ?', token), undefined);
  assert.ok(db.get('SELECT 1 FROM sessions WHERE token = ?', crypto.createHash('sha256').update(token).digest('hex')));
  assert.equal((await request('/admin', { cookie })).status, 200);

  // a session saved before tokens were hashed
  const raw = crypto.randomBytes(32).toString('hex');
  db.run('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)', raw, db.get("SELECT id FROM users WHERE email = 'admin@example.com'").id, Date.now() + 3600e3);
  assert.equal((await request('/admin', { cookie: `hw_sid=${raw}` })).status, 200);
  // signing out ends it
  await request('/logout', { method: 'POST', cookie: `hw_sid=${raw}` });
  assert.equal((await request('/admin', { cookie: `hw_sid=${raw}` })).status, 302);
});

test('repeated failed sign-ins pause signing in to that account, and from that address', async () => {
  newUser('guarded@example.test', 'right-password-1');
  const ip = nextAddr();
  for (let i = 0; i < 8; i++) assert.equal((await form('/login', { email: 'guarded@example.test', password: 'wrong' + i }, { ip: nextAddr() })).status, 401);
  // the right password is refused for a while too, from any address
  const blocked = await form('/login', { email: 'Guarded@Example.test', password: 'right-password-1' }, { ip });
  assert.equal(blocked.status, 429);
  assert.match(await blocked.text(), /Too many sign-in attempts/);
  // other accounts aren't affected
  await login('admin@example.com', 'admin123', ip);

  // 20 failures from one address, whatever the accounts, pause that address
  const busy = nextAddr();
  for (let i = 0; i < 20; i++) await form('/login', { email: `nobody${i}@example.test`, password: 'x' }, { ip: busy });
  assert.equal((await form('/login', { email: 'admin@example.com', password: 'admin123' }, { ip: busy })).status, 429);
  // an address put in front of the real one by the visitor doesn't help
  assert.equal((await form('/login', { email: 'admin@example.com', password: 'admin123' }, { ip: `203.0.113.99, ${busy}` })).status, 429);
  await login('admin@example.com', 'admin123', nextAddr());
});

test('messages after a change come in a cookie read once, not in the address', async () => {
  const cookie = await login('admin@example.com', 'admin123');
  const r = await form('/admin/sponsors', { name: '' }, { cookie });
  assert.equal(r.status, 302);
  assert.doesNotMatch(r.headers.get('location'), /[?&](ok|err)=/);
  const f = await flash(r, cookie);
  assert.match(f.html, /Sponsor name is required/);
  assert.ok(f.cleared, 'the message is shown once');
  // words put in the address aren't shown
  const page = await (await request('/admin/sponsors?err=Call%20555-0100%20to%20verify', { cookie })).text();
  assert.doesNotMatch(page, /555-0100/);
});

test('changing a password signs that account out on its other devices', async () => {
  newUser('twodevices@example.test', 'first-password', 'scorekeeper');
  const phone = await login('twodevices@example.test', 'first-password');
  const laptop = await login('twodevices@example.test', 'first-password');
  const r = await form('/admin/account', { current: 'first-password', password: 'second-password', name: 'Two Devices' }, { cookie: laptop });
  assert.equal(r.status, 302);
  assert.equal((await request('/admin', { cookie: laptop })).status, 200, 'the device that changed it stays signed in');
  assert.equal((await request('/admin', { cookie: phone })).status, 302, 'the other device is signed out');
  await login('twodevices@example.test', 'second-password');

  // a password set by the league office ends every session of that account
  const admin = await login('admin@example.com', 'admin123');
  const tablet = await login('twodevices@example.test', 'second-password');
  const id = db.get("SELECT id FROM users WHERE email = 'twodevices@example.test'").id;
  await form('/admin/users', { id, role: 'scorekeeper', password: 'third-password' }, { cookie: admin });
  assert.equal((await request('/admin', { cookie: tablet })).status, 302);
  assert.equal((await request('/admin', { cookie: laptop })).status, 302);
});

test("a team manager's account that isn't linked to a team can only reach its account page", async () => {
  newUser('noteam@example.test', 'no-team-yet', 'team', null);
  const cookie = await login('noteam@example.test', 'no-team-yet');
  const r = await request('/admin', { cookie });
  assert.equal(r.status, 403);
  assert.match(await r.text(), /not linked to a team/);
  assert.equal((await request('/admin/account', { cookie })).status, 200);
  assert.equal((await request('/admin/games', { cookie })).status, 403);
});

test("team managers can't take another team's players or change a final game", async () => {
  const cookie = await login('manager@example.com', 'team123');
  const me = db.get("SELECT team_id FROM users WHERE email = 'manager@example.com'").team_id;
  const season = db.get('SELECT id FROM seasons WHERE is_current = 1').id;
  const theirs = db.get(`SELECT player_id FROM roster WHERE season_id = ? AND team_id != ? AND status = 'active'
    AND player_id NOT IN (SELECT player_id FROM roster WHERE season_id = ? AND team_id = ?) LIMIT 1`, season, me, season, me).player_id;
  const r = await form(`/admin/teams/${me}/roster`, { player_id: theirs, number: '99' }, { cookie });
  assert.match((await flash(r, cookie)).html, /Ask the league office to move them/);
  assert.equal(db.get('SELECT 1 FROM roster WHERE season_id = ? AND team_id = ? AND player_id = ?', season, me, theirs), undefined);
  // nor change a past season's roster
  const past = db.get('SELECT id FROM seasons WHERE is_current = 0 LIMIT 1');
  if (past) assert.equal((await form(`/admin/teams/${me}/roster?season=${past.id}`, { first_name: 'Late', last_name: 'Addition' }, { cookie })).status, 403);

  // a final game the referee hasn't signed (a signed one has its own lock: officials.test.js)
  const fin = db.get(`SELECT * FROM games WHERE status = 'final' AND season_id = ? AND (home_team_id = ? OR away_team_id = ?)
    ORDER BY official_at IS NOT NULL, date DESC, id LIMIT 1`, season, me, me);
  assert.equal(fin.official_at, null);
  const api = (p, body) => request(`/admin/api/games/${fin.id}${p}`, { method: 'POST', cookie, headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body) });
  const goal = await api('/events', { type: 'goal', team_id: me, period: 1, elapsed: 60, player_id: db.get('SELECT player_id FROM roster WHERE season_id = ? AND team_id = ? LIMIT 1', fin.season_id, me).player_id });
  assert.equal(goal.status, 403);
  assert.match((await goal.json()).error, /final/);
  assert.equal((await api('/reopen', {})).status, 403);
  assert.equal((await form(`/admin/games/${fin.id}`, { action: 'result', home_score: 9, away_score: 0 }, { cookie })).status, 403);
  assert.equal(db.get('SELECT home_score FROM games WHERE id = ?', fin.id).home_score, fin.home_score);
});

test("only the league office changes a past season's games", async () => {
  const cookie = await login('scorekeeper@example.com', 'score123');
  const old = db.get("SELECT g.* FROM games g JOIN seasons s ON s.id = g.season_id AND s.is_current = 0 WHERE g.status = 'final' LIMIT 1");
  const r = await request(`/admin/api/games/${old.id}/reopen`, { method: 'POST', cookie, headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: '{}' });
  assert.equal(r.status, 403);
  assert.match((await r.json()).error, /past season/);
  assert.equal((await form(`/admin/games/${old.id}`, { action: 'result', home_score: 1, away_score: 0 }, { cookie })).status, 403);
  assert.equal(db.get('SELECT status FROM games WHERE id = ?', old.id).status, 'final');
  // the scoresheet can still be read
  assert.equal((await request(`/admin/games/${old.id}`, { cookie })).status, 200);
});

test('a final score entered by hand: played games only, not over a scoresheet, overtime by one goal', async () => {
  const cookie = await login('admin@example.com', 'admin123');
  const g0 = db.get("SELECT * FROM games WHERE status = 'final' LIMIT 1");
  const mk = date => db.insert('games', { season_id: g0.season_id, date, time: '19:00', home_team_id: g0.home_team_id, away_team_id: g0.away_team_id, status: 'scheduled' });
  const result = async (id, body) => (await flash(await form(`/admin/games/${id}`, { action: 'result', ...body }, { cookie }), cookie)).html;

  const future = mk(fmt.addDays(today(), 30));
  assert.match(await result(future, { home_score: 3, away_score: 2 }), /hasn(&#39;|')t been played yet/);
  assert.equal(db.get('SELECT status FROM games WHERE id = ?', future).status, 'scheduled');

  const played = mk(fmt.addDays(today(), -1));
  assert.match(await result(played, { home_score: 5, away_score: 2, final_type: 'OT' }), /won by one goal/);
  assert.match(await result(played, { home_score: 3, away_score: 2, final_type: 'OT' }), /Final score saved/);
  assert.deepEqual({ ...db.get('SELECT status, home_score, away_score, final_type FROM games WHERE id = ?', played) }, { status: 'final', home_score: 3, away_score: 2, final_type: 'OT' });

  const scored = db.get("SELECT g.* FROM games g WHERE g.status = 'final' AND EXISTS (SELECT 1 FROM game_events e WHERE e.game_id = g.id AND e.type = 'goal') LIMIT 1");
  assert.match(await result(scored.id, { home_score: 0, away_score: 0 }), /has a scoresheet/);
  assert.equal(db.get('SELECT home_score FROM games WHERE id = ?', scored.id).home_score, scored.home_score);
});

test('uploads: images are checked by their content and served so they cannot run scripts', async () => {
  const cookie = await login('admin@example.com', 'admin123');
  const files = () => new Set(fs.readdirSync(db.UPLOAD_DIR));
  const before = files();
  const send = (name, type, bytes, extra = {}) => {
    const fd = new FormData();
    fd.append('name', extra.name || 'Upload Test');
    if (extra.url) fd.append('url', extra.url);
    fd.append('logo_url', new Blob([bytes], { type }), name);
    return request('/admin/sponsors', { method: 'POST', cookie, body: fd });
  };
  // a web page dressed up as a PNG is refused, and nothing is left behind
  const fake = await send('logo.png', 'image/png', '<html><script>alert(1)</script></html>', { name: 'Fake Logo Co' });
  assert.match((await flash(fake, cookie)).html, /The image wasn(&#39;|')t saved/);
  assert.equal(db.get("SELECT logo_url FROM sponsors WHERE name = 'Fake Logo Co'").logo_url, null);
  // a file type that isn't an image
  await send('notes.html', 'text/html', '<p>hi</p>', { name: 'Html Co' });
  assert.equal(db.get("SELECT logo_url FROM sponsors WHERE name = 'Html Co'").logo_url, null);

  // a real PNG is kept
  await send('logo.png', 'image/png', PNG, { name: 'Real Logo Co' });
  const url = db.get("SELECT logo_url FROM sponsors WHERE name = 'Real Logo Co'").logo_url;
  assert.match(url, /^\/uploads\/[a-f0-9]+\.png$/);
  const img = await request(url);
  assert.equal(img.status, 200);
  assert.match(img.headers.get('content-security-policy'), /sandbox/);

  // an SVG is accepted, and served where its scripts can't run
  await send('mark.svg', 'image/svg+xml', '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><rect width="4" height="4"/></svg>', { name: 'Svg Co' });
  const svg = await request(db.get("SELECT logo_url FROM sponsors WHERE name = 'Svg Co'").logo_url);
  assert.match(svg.headers.get('content-security-policy'), /default-src 'none'.*sandbox/);

  for (let i = 0; i < 20 && files().size !== before.size + 2; i++) await new Promise(r => setTimeout(r, 25));
  assert.equal(files().size, before.size + 2, 'only the two accepted images are kept');
});

test('sponsor links must be web addresses', async () => {
  const cookie = await login('admin@example.com', 'admin123');
  await form('/admin/sponsors', { name: 'Script Link Co', url: 'javascript:alert(document.cookie)' }, { cookie });
  assert.equal(db.get("SELECT url FROM sponsors WHERE name = 'Script Link Co'").url, null);
  await form('/admin/sponsors', { name: 'Bare Link Co', url: 'www.example.com/deals' }, { cookie });
  assert.equal(db.get("SELECT url FROM sponsors WHERE name = 'Bare Link Co'").url, 'https://www.example.com/deals');
});

test('pages can only be framed by this site, except the widgets', async () => {
  const home = await request('/');
  assert.equal(home.headers.get('x-frame-options'), 'SAMEORIGIN');
  assert.match(home.headers.get('content-security-policy'), /frame-ancestors 'self'/);
  const widget = await request('/embed/scoreboard');
  assert.equal(widget.headers.get('x-frame-options'), null);
});

test('backups: a copy every day, the last 7 kept, downloads for the league office only', async () => {
  const admin = await login('admin@example.com', 'admin123');
  const r = await request('/admin/backups/download', { method: 'POST', cookie: admin });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-disposition'), /attachment; filename="?league-\d{4}-\d{2}-\d{2}-\d{4}\.db"?$/);
  const bytes = Buffer.from(await r.arrayBuffer());
  assert.equal(bytes.subarray(0, 16).toString('latin1'), 'SQLite format 3\0');
  // the copy is a working database with the league in it
  const copy = path.join(process.env.DATA_DIR, 'copy-check.db');
  fs.writeFileSync(copy, bytes);
  const { DatabaseSync } = require('node:sqlite');
  const c = new DatabaseSync(copy);
  assert.equal(c.prepare('SELECT COUNT(*) AS n FROM teams').get().n, db.get('SELECT COUNT(*) AS n FROM teams').n);
  c.close();
  for (let i = 0; i < 20 && fs.readdirSync(backup.DIR).some(f => f.startsWith('download-')); i++) await new Promise(res => setTimeout(res, 25));
  assert.ok(!fs.readdirSync(backup.DIR).some(f => f.startsWith('download-')), 'the download copy is removed once sent');

  // the nightly copy: once a day, older ones beyond the last 7 removed
  for (let d = 1; d <= 9; d++) fs.writeFileSync(path.join(backup.DIR, `league-2020-01-0${d}.db`), 'old');
  const made = backup.daily();
  assert.ok(made && fs.existsSync(made));
  assert.equal(backup.daily(), null, 'one copy a day');
  const names = backup.list().map(b => b.name);
  assert.equal(names.length, 7);
  assert.equal(names[0], `league-${today()}.db`);
  assert.ok(!names.includes('league-2020-01-03.db') && names.includes('league-2020-01-04.db'));

  const dl = await request(`/admin/backups/${names[0]}`, { cookie: admin });
  assert.equal(dl.status, 200);
  assert.equal((await request('/admin/backups/..%2Fleague.db', { cookie: admin })).status, 404);
  assert.equal((await request('/admin/backups/league.db', { cookie: admin })).status, 404);
  assert.match(await (await request('/admin/settings', { cookie: admin })).text(), new RegExp(names[0].replace(/\./g, '\\.')));

  const manager = await login('manager@example.com', 'team123');
  assert.equal((await request(`/admin/backups/${names[0]}`, { cookie: manager })).status, 403);
  assert.equal((await request('/admin/backups/download', { method: 'POST', cookie: manager })).status, 403);
});

test("players' birthdates show only the year on the public site and in the API", async () => {
  const p = db.get("SELECT p.* FROM players p JOIN roster r ON r.player_id = p.id JOIN seasons s ON s.id = r.season_id AND s.is_current = 1 WHERE p.birthdate LIKE '____-__-__' LIMIT 1");
  const full = fmt.fmtDate(p.birthdate, 'medium').replace(/^\w+, /, '');
  const page = await (await request(`/players/${p.id}`)).text();
  assert.ok(!page.includes(full) && !page.includes(p.birthdate), 'no full birthdate on the player page');
  assert.match(page, new RegExp(`<dt>Born</dt><dd>${p.birthdate.slice(0, 4)}</dd>`));
  const api = await (await request(`/api/v1/players/${p.id}`)).json();
  assert.equal(api.birthdate, undefined);
  assert.equal(api.birth_year, Number(p.birthdate.slice(0, 4)));
  const team = db.get('SELECT t.slug FROM roster r JOIN teams t ON t.id = r.team_id JOIN seasons s ON s.id = r.season_id AND s.is_current = 1 WHERE r.player_id = ?', p.id);
  const roster = await (await request(`/teams/${team.slug}?tab=roster`)).text();
  assert.ok(!roster.includes(p.birthdate));
  const teamApi = await (await request(`/api/v1/teams/${team.slug}`)).json();
  assert.ok(teamApi.roster.every(x => !('birthdate' in x)));
});

test('a transaction that cannot start leaves later transactions working', () => {
  db.db.exec('BEGIN');
  assert.throws(() => db.tx(() => 1), /transaction/);
  db.db.exec('ROLLBACK');
  // a failing transaction is still undone as a whole
  const name = 'Rolled Back ' + Date.now();
  assert.throws(() => db.tx(() => { db.insert('sponsors', { name }); throw new Error('stop'); }), /stop/);
  assert.equal(db.get('SELECT 1 FROM sponsors WHERE name = ?', name), undefined);
});

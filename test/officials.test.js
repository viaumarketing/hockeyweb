'use strict';
// Officials: the league's referees and linesmen, the crew of each game, the game sheet a coach of each
// team and the referee sign in the scorekeeper console (the referee's signature makes the result
// official), and the incident reports officials send to the league's discipline review.
require('./_env');
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const crypto = require('crypto');
const app = require('../server');
const db = require('../src/db');
const fmt = require('../src/lib/format');
const off = require('../src/lib/officials');
const notify = require('../src/lib/notify');
const { consoleState } = require('../src/routes/admin');
const { getSettings, currentSeason } = require('../src/lib/settings');

// ---------- a stand-in push service, so the league office's phone hears about a report ----------
const b64u = b => Buffer.from(b).toString('base64url');
const hkdf = (ikm, salt, info, n) => Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from(info), n));
const phones = new Map();   // endpoint -> the browser's keys
const pushed = [];          // { endpoint, msg }
function decrypt(body, b) {
  const salt = body.subarray(0, 16), n = body[20];
  const asPublic = body.subarray(21, 21 + n), data = body.subarray(21 + n);
  const ikm = hkdf(b.ecdh.computeSecret(asPublic), b.auth, Buffer.concat([Buffer.from('WebPush: info\0'), b.ecdh.getPublicKey(), asPublic]), 32);
  const d = crypto.createDecipheriv('aes-128-gcm', hkdf(ikm, salt, 'Content-Encoding: aes128gcm\0', 16), hkdf(ikm, salt, 'Content-Encoding: nonce\0', 12));
  d.setAuthTag(data.subarray(data.length - 16));
  const plain = Buffer.concat([d.update(data.subarray(0, data.length - 16)), d.final()]);
  return JSON.parse(plain.subarray(0, plain.length - 1).toString());
}

let base, server, svc, svcOrigin;
const cookies = {};
test.before(async () => {
  svc = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const endpoint = svcOrigin + req.url;
      pushed.push({ endpoint, msg: decrypt(Buffer.concat(chunks), phones.get(endpoint)) });
      res.writeHead(201);
      res.end();
    });
  });
  await new Promise(r => svc.listen(0, '127.0.0.1', r));
  svcOrigin = `http://127.0.0.1:${svc.address().port}`;
  process.env.PUSH_TEST_ENDPOINT = `${svcOrigin}/push/`;
  await new Promise(r => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
  for (const [k, email, pw] of [['admin', 'admin@example.com', 'admin123'], ['scorer', 'scorekeeper@example.com', 'score123'], ['team', 'manager@example.com', 'team123']]) {
    const r = await form('/login', { email, password: pw });
    assert.equal(r.status, 302, `sign in as ${k}`);
    cookies[k] = cookieOf(r, 'hw_sid');
  }
});
test.after(() => {
  server.closeAllConnections(); server.close();
  svc.closeAllConnections(); svc.close();
});

let addr = 20;
function request(path, { cookie, headers, ...opt } = {}) {
  return fetch(base + path, { redirect: 'manual', ...opt, headers: { Origin: base, 'X-Forwarded-For': `198.51.100.${addr++ % 250}`, ...(cookie ? { Cookie: cookie } : {}), ...(headers || {}) } });
}
const form = (path, body, opt = {}) => request(path, { method: 'POST', ...opt, headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...(opt.headers || {}) }, body: new URLSearchParams(body).toString() });
const cookieOf = (r, name) => (r.headers.getSetCookie().find(c => c.startsWith(name + '=')) || '').split(';')[0];
const page = async (path, who = 'admin') => { const r = await request(path, { cookie: cookies[who] }); assert.equal(r.status, 200, path); return r.text(); };
// the message a change left for the next page
async function flash(r, who = 'admin') {
  assert.equal(r.status, 302);
  const f = cookieOf(r, 'hw_flash');
  return (await request(r.headers.get('location'), { cookie: `${cookies[who]}; ${f}` })).text();
}
// one scorekeeper console call: { status, body }
async function call(who, gid, path, body, requestId) {
  const headers = { Cookie: cookies[who], Origin: base, 'Content-Type': 'application/json', Accept: 'application/json' };
  if (requestId) headers['X-Request-Id'] = requestId;
  const r = await fetch(`${base}/admin/api/games/${gid}${path}`, { method: 'POST', headers, body: JSON.stringify(body || {}) });
  return { status: r.status, body: await r.json() };
}

const season = () => currentSeason().id;
const today = () => fmt.todayISO(getSettings().timezone);
const user = email => db.get('SELECT id, role, team_id FROM users WHERE email = ?', email);
const row = id => db.get('SELECT * FROM games WHERE id = ?', id);
const staffOf = tid => db.all('SELECT * FROM staff WHERE team_id = ? ORDER BY sort_order, id', tid);
// a final game of this season nobody has signed yet
const unsignedFinal = (extra = '', ...p) => db.get(`SELECT * FROM games WHERE season_id = ? AND status = 'final' AND official_at IS NULL
  AND id NOT IN (SELECT game_id FROM game_signoffs) ${extra} ORDER BY date DESC, id LIMIT 1`, season(), ...p);
const SIG = 'M40 120L60 60L80 130L100 70L120 125M50 150L300 140';

// ---------------------------------------------------------------------------
test('the demo league has its officials, a crew for every game, and sheets still to sign after the last games', () => {
  assert.ok(db.get('SELECT COUNT(*) AS n FROM officials WHERE active = 1').n >= 20);
  const short = db.all(`SELECT g.id FROM games g LEFT JOIN game_officials x ON x.game_id = g.id WHERE g.season_id = ? AND g.status != 'cancelled'
    GROUP BY g.id HAVING COUNT(x.official_id) < 4`, season());
  assert.deepEqual(short, [], 'two referees and two linesmen on every game');
  const signed = db.get("SELECT COUNT(*) AS n FROM games WHERE season_id = ? AND status = 'final' AND official_at IS NOT NULL", season()).n;
  assert.ok(signed > 50, 'most games are official');
  assert.ok(off.awaitingSignoff({ days: 14 }).length > 0, 'the latest ones are still to sign');
  assert.ok(off.openCount() >= 2, 'reports waiting for the league');
  // a referee's signature, as a scribble of the name, is the path data a drawn one would be
  const sig = db.get("SELECT signature FROM game_signoffs WHERE side = 'referee' LIMIT 1").signature;
  assert.equal(off.signature(sig), sig);
});

test('the league office adds, edits and removes officials; someone who worked games stays on the list', async () => {
  let html = await flash(await form('/admin/officials', { first_name: 'Robin', last_name: 'Tester', role: 'linesman', number: '#7', email: 'not-an-email' }, { cookie: cookies.admin }));
  assert.match(html, /email address doesn(&#39;|')t look right/);
  html = await flash(await form('/admin/officials', { first_name: 'Robin', last_name: 'Tester', role: 'linesman', number: '#7', level: 'Level 2' }, { cookie: cookies.admin }));
  assert.match(html, /Robin Tester added/);
  const robin = db.get("SELECT * FROM officials WHERE last_name = 'Tester'");
  assert.equal(robin.number, '7');
  assert.equal(robin.role, 'linesman');
  assert.equal(robin.active, 1);
  // a second Robin Tester needs a different sweater number
  assert.throws(() => off.create({ first_name: 'robin', last_name: 'TESTER', number: '7' }), /already an official named/);
  assert.ok(off.create({ first_name: 'Robin', last_name: 'Tester', number: '17' }));
  assert.throws(() => off.create({ first_name: 'Robin', last_name: '' }), /first and last name/);
  assert.throws(() => off.create({ first_name: 'Robin', last_name: 'Ten', number: '1234' }), /1 to 3 digits/);

  // made inactive: kept, but not put on a new crew
  html = await flash(await form(`/admin/officials/${robin.id}`, { first_name: 'Robin', last_name: 'Tester', role: 'linesman', number: '7', active_shown: '1' }, { cookie: cookies.admin }));
  assert.match(html, /Saved/);
  assert.equal(db.get('SELECT active FROM officials WHERE id = ?', robin.id).active, 0);
  const later = db.get("SELECT * FROM games WHERE season_id = ? AND status = 'scheduled' AND date > ? ORDER BY date DESC LIMIT 1", season(), today());
  assert.throws(() => off.setCrew(later.id, { linesman: [robin.id] }), /inactive/i);

  // removed: someone who never worked a game goes; the others stay for the record
  const veteran = db.get("SELECT o.* FROM officials o JOIN game_signoffs s ON s.official_id = o.id LIMIT 1");
  assert.match(await flash(await form(`/admin/officials/${veteran.id}`, { action: 'delete' }, { cookie: cookies.admin })), /stay on the list for the record/);
  assert.match(await flash(await form(`/admin/officials/${robin.id}`, { action: 'delete' }, { cookie: cookies.admin })), /Robin Tester removed/);
  assert.equal(db.get('SELECT 1 AS x FROM officials WHERE id = ?', robin.id), undefined);

  html = await page('/admin/officials');
  assert.match(html, /Game sheets not signed yet/);
  assert.match(html, new RegExp(veteran.last_name));
  // the league office's alone: no scorekeeper or team sees officials' contact details
  for (const who of ['scorer', 'team']) assert.notEqual((await request('/admin/officials', { cookie: cookies[who] })).status, 200);
});

test('crews: each game gets its own, with a warning for an official on two games close together', async () => {
  const day = db.get("SELECT date FROM games WHERE season_id = ? AND status = 'scheduled' AND date > ? GROUP BY date HAVING COUNT(*) >= 2 ORDER BY date LIMIT 1", season(), today()).date;
  const [g1, g2] = db.all("SELECT * FROM games WHERE date = ? AND status = 'scheduled' ORDER BY time, id LIMIT 2", day);
  const ref = off.crew(g1.id).find(o => o.crew_role === 'referee');
  const keep = off.places(off.crew(g2.id));
  // the same referee on a second game a few hours apart (or less)
  const warn = off.setCrew(g2.id, { referee: [ref.id, keep.referee[1]], linesman: keep.linesman });
  assert.equal(warn.length, 1);
  assert.match(warn[0], new RegExp(`${ref.name} also works`));
  assert.ok(off.clashes([{ ...g1, places: off.places(off.crew(g1.id)) }, { ...g2, places: off.places(off.crew(g2.id)) }]).has(`${g2.id}:${ref.id}`));
  // a game that was cancelled is no clash
  db.run("UPDATE games SET status = 'cancelled' WHERE id = ?", g1.id);
  assert.deepEqual(off.conflicts(g2.id), []);
  db.run('UPDATE games SET status = ? WHERE id = ?', g1.status, g1.id);
  assert.throws(() => off.setCrew(g2.id, { referee: [ref.id], linesman: [ref.id] }), /two places/);
  off.setCrew(g2.id, keep);
  assert.deepEqual(off.places(off.crew(g2.id)), keep, 'put back');

  // the office's page for many games: Suggest fills the empty places with officials free that day (nothing saved yet)
  db.run('DELETE FROM game_officials WHERE game_id = ?', g2.id);
  const range = { from: day, days: '7' };
  let html = await (await form('/admin/officials/assign', { ...range, action: 'suggest' }, { cookie: cookies.admin })).text();
  assert.match(html, /4 places filled in/);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM game_officials WHERE game_id = ?', g2.id).n, 0, 'not saved');
  const picked = [...html.matchAll(new RegExp(`name="g${g2.id}_(referee|linesman)_(\\d)"[^>]*>[\\s\\S]*?<option value="(\\d+)" selected`, 'g'))].map(m => [m[1], m[2], m[3]]);
  assert.equal(picked.length, 4);
  const busy = new Set(db.all('SELECT x.official_id FROM game_officials x JOIN games g ON g.id = x.game_id WHERE g.date = ?', day).map(r => r.official_id));
  for (const [, , oid] of picked) assert.ok(!busy.has(Number(oid)), 'nobody already working that day');
  // saved as shown
  const body = { ...range, action: 'save' };
  for (const [role, i, oid] of picked) body[`g${g2.id}_${role}_${i}`] = oid;
  html = await flash(await form('/admin/officials/assign', body, { cookie: cookies.admin }));
  assert.match(html, /Crews saved for 1 game/);
  assert.equal(off.crew(g2.id).length, 4);

  // one game's crew from its page in the office
  const crewNow = off.places(off.crew(g2.id));
  const f = { referee_0: crewNow.referee[1], referee_1: crewNow.referee[0], linesman_0: crewNow.linesman[0], linesman_1: '' };
  assert.match(await flash(await form(`/admin/games/${g2.id}/crew`, f, { cookie: cookies.admin })), /Crew saved/);
  assert.deepEqual(off.crew(g2.id).map(o => [o.crew_role, o.id]), [['referee', crewNow.referee[1]], ['referee', crewNow.referee[0]], ['linesman', crewNow.linesman[0]]]);
});

test('the game sheet: a coach of each team signs, then the referee, which makes the result official', async () => {
  const g = unsignedFinal();
  const awayCoach = staffOf(g.away_team_id)[1], homeStaff = staffOf(g.home_team_id);
  const ref = off.crew(g.id).find(o => o.crew_role === 'referee');
  const bad = async (body, re) => { const r = await call('scorer', g.id, '/signoff', body); assert.equal(r.status, 400, JSON.stringify(body)); assert.match(r.body.error, re); };
  await bad({ side: 'bench', name: 'Someone', signature: SIG }, /who is signing/);
  await bad({ side: 'away', staff_id: homeStaff[0].id, signature: SIG }, /isn't on the team's staff/);
  await bad({ side: 'away', staff_id: awayCoach.id }, /Sign in the box/);
  await bad({ side: 'away', staff_id: awayCoach.id, signature: 'M1 1<script>' }, /didn't come through/);
  await bad({ side: 'away', staff_id: awayCoach.id, signature: 'M10 10' }, /didn't come through/);
  await bad({ side: 'away', staff_id: awayCoach.id, signature: 'M1 1L2 2"/><script>' }, /didn't come through/);
  await bad({ side: 'away', staff_id: awayCoach.id, signature: 'M1 1L1000 2' }, /didn't come through/);
  await bad({ side: 'away', staff_id: awayCoach.id, signature: 'M1 1' + 'L22 33'.repeat(7000) }, /didn't come through/);
  await bad({ side: 'referee', official_id: 999999, signature: SIG }, /official was not found/);
  await bad({ side: 'home', name: 'X', typed: 1 }, /Type the name/);

  let r = await call('scorer', g.id, '/signoff', { side: 'away', staff_id: awayCoach.id, signature: SIG });
  assert.equal(r.status, 200);
  assert.deepEqual({ ...r.body.state.signoffs.away, at: 0 }, { name: awayCoach.name, title: awayCoach.role, signature: SIG, at: 0 });
  // someone not on the staff list signs with their typed name, then takes it back
  r = await call('scorer', g.id, '/signoff', { side: 'home', name: 'Pat Volunteer', title: 'Assistant coach', typed: 1 });
  assert.deepEqual([r.body.state.signoffs.home.name, r.body.state.signoffs.home.title, r.body.state.signoffs.home.signature], ['Pat Volunteer', 'Assistant coach', null]);
  r = await call('scorer', g.id, '/signoff/remove', { side: 'home' });
  assert.equal(r.body.state.signoffs.home, undefined);
  r = await call('scorer', g.id, '/signoff', { side: 'home', staff_id: homeStaff[1].id, signature: SIG }, 'sign-home-1');
  // sent twice by a device that lost its connection: saved once
  const again = await call('scorer', g.id, '/signoff', { side: 'home', staff_id: homeStaff[1].id, signature: SIG }, 'sign-home-1');
  assert.equal(again.body.repeat, true);
  assert.equal(db.get("SELECT COUNT(*) AS n FROM game_signoffs WHERE game_id = ? AND side = 'home'", g.id).n, 1);
  assert.equal(r.body.state.game.official, false);
  assert.equal(r.body.state.lock, null, 'a scorekeeper can still fix the game sheet');

  r = await call('scorer', g.id, '/signoff', { side: 'referee', official_id: ref.id, signature: SIG });
  assert.equal(r.status, 200);
  const st = r.body.state;
  assert.equal(st.game.official, true);
  assert.equal(st.signoffs.referee.name, ref.name);
  assert.equal(st.signoffs.referee.title, 'Referee');
  assert.match(st.lock, /signed and official/);
  assert.equal(row(g.id).official_by, user('scorekeeper@example.com').id);

  // official: only the league office changes the game now
  const scorer = db.get('SELECT player_id FROM game_lineups WHERE game_id = ? AND team_id = ? LIMIT 1', g.id, g.home_team_id).player_id;
  r = await call('scorer', g.id, '/events', { type: 'goal', team_id: g.home_team_id, period: 1, elapsed: 30, player_id: scorer });
  assert.equal(r.status, 403);
  assert.match(r.body.error, /signed and official/);
  assert.equal((await call('scorer', g.id, '/reopen')).status, 403);
  assert.equal((await form(`/admin/games/${g.id}`, { action: 'result', home_score: 9, away_score: 0 }, { cookie: cookies.scorer })).status, 403);
  assert.match((await call('scorer', g.id, '/signoff', { side: 'away', staff_id: awayCoach.id, signature: SIG })).body.error, /already signed and official/);
  assert.match((await call('scorer', g.id, '/signoff/remove', { side: 'away' })).body.error, /Only the league office/);
  assert.equal((await call('scorer', g.id, '/meta', { attendance: 812 })).status, 200, 'the attendance and three stars are not the result');

  // the office sees it signed, with the signatures; reopening the game takes them off
  const html = await page(`/admin/games/${g.id}`);
  assert.match(html, /✔ Official/);
  assert.ok(html.includes(`<path d="${SIG}"`), 'the signatures, in the office');
  r = await call('admin', g.id, '/reopen');
  assert.equal(r.status, 200);
  assert.deepEqual([row(g.id).status, row(g.id).official_at, row(g.id).official_by], ['live', null, null]);
  assert.deepEqual(r.body.state.signoffs, {});
  assert.equal(db.get('SELECT COUNT(*) AS n FROM game_signoffs WHERE game_id = ?', g.id).n, 0);
  assert.match((await call('admin', g.id, '/signoff', { side: 'away', staff_id: awayCoach.id, signature: SIG })).body.error, /once the game is final/);
  assert.match(await flash(await form(`/admin/games/${g.id}/sheet`, { action: 'official' }, { cookie: cookies.admin })), /Only a final game/);
  assert.equal(row(g.id).official_at, null);
  await call('admin', g.id, '/final', { final_type: g.final_type, so_winner_team_id: g.so_winner_team_id });
  assert.equal(row(g.id).status, 'final');

  // the office: official without signatures (a paper game sheet), then cleared to sign again
  assert.match(await flash(await form(`/admin/games/${g.id}/sheet`, { action: 'official' }, { cookie: cookies.admin })), /The result is official/);
  assert.ok(row(g.id).official_at);
  assert.match(await page(`/admin/games/${g.id}`), /Made official by the league office/);
  assert.match(await flash(await form(`/admin/games/${g.id}/sheet`, { action: 'clear' }, { cookie: cookies.admin })), /Signatures cleared/);
  assert.equal(row(g.id).official_at, null);

  // signed, then cancelled after all: the signatures go with the result
  await call('scorer', g.id, '/signoff', { side: 'away', staff_id: awayCoach.id, signature: SIG });
  await call('scorer', g.id, '/signoff', { side: 'referee', official_id: ref.id, signature: SIG });
  assert.ok(row(g.id).official_at);
  require('../src/lib/games').setStatus(g.id, 'cancelled');
  assert.deepEqual([row(g.id).official_at, db.get('SELECT COUNT(*) AS n FROM game_signoffs WHERE game_id = ?', g.id).n], [null, 0]);
  db.run("UPDATE games SET status = 'final' WHERE id = ?", g.id);
});

test("a team signs its own game sheet, but changes nothing once the game is final", async () => {
  const me = user('manager@example.com');
  const g = db.get("SELECT * FROM games WHERE season_id = ? AND status = 'final' AND official_at IS NULL AND (home_team_id = ? OR away_team_id = ?) ORDER BY date DESC LIMIT 1",
    season(), me.team_id, me.team_id);
  db.run('DELETE FROM game_signoffs WHERE game_id = ?', g.id);
  const side = g.home_team_id === me.team_id ? 'home' : 'away';
  let r = await call('team', g.id, '/signoff', { side, staff_id: staffOf(me.team_id)[1].id, signature: SIG });
  assert.equal(r.status, 200);
  assert.ok(r.body.state.signoffs[side]);
  assert.equal(r.body.state.signLock, null);
  assert.match(r.body.state.lock, /final/);
  r = await call('team', g.id, '/events', { type: 'goal', team_id: me.team_id, period: 1, elapsed: 30 });
  assert.equal(r.status, 403);
  // another team's game: not theirs to score or sign
  const theirs = unsignedFinal('AND home_team_id != ? AND away_team_id != ?', me.team_id, me.team_id);
  assert.equal((await call('team', theirs.id, '/signoff', { side: 'home', name: 'Pat Volunteer', typed: 1 })).status, 403);
  // a past season's game: the league office's
  const old = db.get("SELECT * FROM games WHERE season_id != ? AND status = 'final' LIMIT 1", season());
  r = await call('scorer', old.id, '/signoff', { side: 'home', name: 'Pat Volunteer', typed: 1 });
  assert.equal(r.status, 403);
  assert.match(r.body.error, /past season/);
});

test('an incident report goes straight to the discipline review, and the league office hears about it', async () => {
  const admin = user('admin@example.com');
  const phone = crypto.createECDH('prime256v1');
  phone.generateKeys();
  const auth = crypto.randomBytes(16), endpoint = `${svcOrigin}/push/office-1`;
  phones.set(endpoint, { ecdh: phone, auth });
  db.insert('push_subs', { user_id: admin.id, endpoint, p256dh: b64u(phone.getPublicKey()), auth: b64u(auth), device: 'Office phone', created_at: Date.now() });

  const g = db.get("SELECT * FROM games WHERE status = 'live' AND date = ? ORDER BY id LIMIT 1", today());
  const crew = off.crew(g.id), ref = crew.find(o => o.crew_role === 'referee'), lines = crew.find(o => o.crew_role === 'linesman');
  const [p1, p2] = db.all('SELECT l.player_id, p.first_name, p.last_name FROM game_lineups l JOIN players p ON p.id = l.player_id WHERE l.game_id = ? AND l.team_id = ? LIMIT 2', g.id, g.home_team_id);
  const pen = db.insert('game_events', { game_id: g.id, type: 'penalty', team_id: g.home_team_id, period: 2, elapsed: 400, player_id: p1.player_id, pim: 5, infraction: 'Fighting' });
  const stranger = db.get('SELECT player_id FROM roster WHERE season_id = ? AND team_id NOT IN (?, ?) LIMIT 1', season(), g.home_team_id, g.away_team_id).player_id;
  const text = 'Dropped the gloves at the faceoff and threw several punches before the linesmen stepped in.';
  const bad = async (body, re) => { const r = await call('scorer', g.id, '/incident', body); assert.equal(r.status, 400, JSON.stringify(body)); assert.match(r.body.error, re); };
  await bad({ body: text, official_id: ref.id }, /Choose what the report is about/);
  await bad({ kind: 'Fight', body: 'Short', official_id: ref.id }, /Write what happened/);
  await bad({ kind: 'Fight', body: text, player_id: stranger, official_id: ref.id }, /not on either team/);
  await bad({ kind: 'Fight', body: text, player_id: p2.player_id, event_id: pen, official_id: ref.id }, /someone else's/);
  await bad({ kind: 'Fight', body: text, player_id: p1.player_id, reporter: 'X' }, /Who is writing/);
  await bad({ kind: 'Fight', body: text, official_id: 999999 }, /official was not found/);
  const other = db.get('SELECT id FROM teams WHERE id NOT IN (?, ?) LIMIT 1', g.home_team_id, g.away_team_id).id;
  await bad({ kind: 'Fight', body: text, team_id: other, official_id: ref.id }, /That team is not in this game/);
  await bad({ kind: 'Fight', body: text, staff_id: staffOf(other)[0].id, official_id: ref.id }, /isn't on either team's staff/);
  const elsewhere = db.get("SELECT id FROM game_events WHERE type = 'penalty' AND game_id != ? LIMIT 1", g.id).id;
  await bad({ kind: 'Fight', body: text, event_id: elsewhere, official_id: ref.id }, /That penalty is not in this game/);
  // not before the game starts
  const coming = db.get("SELECT id FROM games WHERE season_id = ? AND status = 'scheduled' AND date >= ? ORDER BY date LIMIT 1", season(), today());
  const early = await call('scorer', coming.id, '/incident', { kind: 'Fight', body: text, official_id: ref.id });
  assert.equal(early.status, 400);
  assert.match(early.body.error, /once the game has started/);
  const before = pushed.length;

  let r = await call('scorer', g.id, '/incident', { kind: 'Fight', body: text, player_id: p1.player_id, event_id: pen, official_id: ref.id });
  assert.equal(r.status, 200);
  const id = r.body.id;
  const rep = off.getReport(id);
  assert.deepEqual([rep.status, rep.team_id, rep.person_name, rep.reporter, rep.event_id, rep.created_by], ['open', g.home_team_id, `${p1.first_name} ${p1.last_name}`, ref.name, pen, user('scorekeeper@example.com').id]);
  // the console lists what was sent (never what it says)
  const listed = r.body.state.reports.find(x => x.id === id);
  assert.deepEqual([listed.kind, listed.about, listed.reporter, listed.body], ['Fight', rep.person_name, ref.name, undefined]);

  await notify.settled();
  const got = pushed.slice(before).filter(x => x.endpoint === endpoint);
  assert.equal(got.length, 1, "the league office's phone");
  assert.equal(got[0].msg.title, 'Incident report');
  assert.match(got[0].msg.body, new RegExp(`Fight: ${rep.person_name}`));
  assert.match(got[0].msg.body, new RegExp(`From ${ref.name}`));
  assert.equal(got[0].msg.url, `/admin/reports/${id}`);
  // once per report
  notify.report(id, null);
  await notify.settled();
  assert.equal(pushed.filter(x => x.msg.url === `/admin/reports/${id}`).length, 1);

  // a linesman's report about someone in the stands, typed in by name
  r = await call('scorer', g.id, '/incident', { kind: 'Spectators', body: 'A fan threw a cup onto the ice in the third period.', person_name: 'A spectator', reporter: lines.name });
  const fan = off.getReport(r.body.id);
  assert.deepEqual([fan.team_id, fan.about, fan.official_id], [null, 'A spectator', lines.id], 'the typed name matches the official');

  // in the review, and on the dashboard's count
  const html = await page('/admin/suspensions');
  assert.match(html, /Incident reports to review/);
  assert.ok(html.includes(`/admin/reports/${id}`));
  assert.match(await page(`/admin/reports/${id}`), new RegExp(text.slice(0, 30)));
  // a team's console shows only the reports sent from its own account
  const mgr = user('manager@example.com');
  assert.deepEqual(consoleState(g.id, mgr).reports, []);
  db.run('UPDATE incident_reports SET created_by = ? WHERE id = ?', mgr.id, fan.id);
  assert.deepEqual(consoleState(g.id, mgr).reports.map(x => x.id), [fan.id]);
  assert.ok(consoleState(g.id, user('scorekeeper@example.com')).reports.length >= 2);
  // not for the scorekeeper to read
  assert.notEqual((await request(`/admin/reports/${id}`, { cookie: cookies.scorer })).status, 200);
});

test('reports about older games go to the league office, which can add one', async () => {
  const old = db.get("SELECT * FROM games WHERE season_id = ? AND status = 'final' AND date < ? ORDER BY date DESC LIMIT 1", season(), fmt.addDays(today(), -3));
  const r = await call('scorer', old.id, '/incident', { kind: 'Fight', body: 'Something that happened a while ago.', reporter: 'Somebody Else' });
  assert.equal(r.status, 403);
  assert.match(r.body.error, /older games go to the league office/);
  assert.match(await page(`/admin/games/${old.id}/report`), /New Incident Report/);
  const coach = staffOf(old.away_team_id)[1], ref = off.crew(old.id).find(o => o.crew_role === 'referee');
  // a mistake shows on the form again, with what was typed
  let res = await form(`/admin/games/${old.id}/report`, { kind: 'Team staff or bench', about: `staff:${coach.id}`, body: 'Too short', reporter_id: ref.id }, { cookie: cookies.admin });
  assert.equal(res.status, 200);
  assert.match(await res.text(), /Write what happened/);
  res = await form(`/admin/games/${old.id}/report`, { kind: 'Team staff or bench', about: `staff:${coach.id}`, body: 'Came onto the ice to argue a call after the final buzzer.', reporter_id: ref.id }, { cookie: cookies.admin });
  assert.match(await flash(res), /waiting in the discipline review/);
  const rep = db.get('SELECT * FROM incident_reports WHERE game_id = ? ORDER BY id DESC LIMIT 1', old.id);
  await notify.settled();
  assert.equal(pushed.filter(x => x.msg.url === `/admin/reports/${rep.id}`).length, 0, 'no alert to the one who wrote it');
  assert.deepEqual([rep.staff_id, rep.team_id, rep.person_name, rep.official_id, rep.reporter], [coach.id, old.away_team_id, coach.name, ref.id, ref.name]);
});

test('the league decides: a suspension closes the report; no suspension clears its penalty from the review too', async () => {
  const admin = user('admin@example.com');
  const g = db.get("SELECT * FROM games WHERE season_id = ? AND status = 'final' ORDER BY date DESC LIMIT 1", season());
  const ref = off.crew(g.id).find(o => o.crew_role === 'referee');
  const [p1, p2] = db.all('SELECT player_id FROM game_lineups WHERE game_id = ? AND team_id = ? LIMIT 2', g.id, g.away_team_id).map(x => x.player_id);
  const pen = db.insert('game_events', { game_id: g.id, type: 'penalty', team_id: g.away_team_id, period: 3, elapsed: 900, player_id: p1, pim: 10, infraction: 'Gross misconduct' });
  const inReview = () => require('../src/lib/suspensions').reviewQueue().some(x => x.id === pen);
  assert.ok(inReview(), 'the penalty waits for review');
  const a = off.fileReport(g.id, { kind: 'Gross misconduct', body: 'Spat toward the opposing bench on the way off.', player_id: p1, event_id: pen, official_id: ref.id }, admin);

  // no suspension: the report and its penalty leave the review
  assert.match(await flash(await form(`/admin/reports/${a}`, { action: 'close', note: 'Video shows no contact.' }, { cookie: cookies.admin })), /no suspension/);
  let r = off.getReport(a);
  assert.deepEqual([r.open, r.decision, r.decision_note], [false, 'none', 'Video shows no contact.']);
  assert.ok(!inReview(), 'the penalty was reviewed with the report');
  notify.report(a, null);
  await notify.settled();
  assert.equal(pushed.filter(x => x.msg.url === `/admin/reports/${a}`).length, 0, 'no alert for a report already decided');
  assert.match(await flash(await form(`/admin/reports/${a}`, { action: 'reopen' }, { cookie: cookies.admin })), /back in the discipline review/);
  assert.equal(off.getReport(a).open, true);

  // a suspension made from the report
  const b = off.fileReport(g.id, { kind: 'Fight', body: 'Started a fight after the whistle and kept going.', player_id: p2, official_id: ref.id }, admin);
  const form1 = await page(`/admin/suspensions/new?report=${b}`);
  assert.ok(form1.includes(`name="report_id" value="${b}"`));
  const res = await form('/admin/suspensions', { report_id: b, team_id: g.away_team_id, person: `player:${p2}`, game_id: g.id, infraction: 'Fighting', kind: 'games', games: 2, public: 1 }, { cookie: cookies.admin });
  assert.match(await flash(res), /suspended \(2 games\)/);
  r = off.getReport(b);
  const sid = db.get('SELECT id FROM suspensions WHERE player_id = ? ORDER BY id DESC LIMIT 1', p2).id;
  assert.deepEqual([r.open, r.decision, r.suspension_id, r.decided_by], [false, 'suspension', sid, admin.id]);
  assert.match(await page(`/admin/reports/${b}`), /Suspended:/);
  // the suspension deleted: the report waits again
  await form(`/admin/suspensions/${sid}`, { action: 'delete' }, { cookie: cookies.admin });
  assert.equal(off.getReport(b).open, true);
  assert.ok(off.reports({ open: true }).some(x => x.id === b));
  // a report closed while its penalty has a suspension leaves the penalty as it is: if that suspension goes, the penalty is reviewed again
  const pen2 = db.insert('game_events', { game_id: g.id, type: 'penalty', team_id: g.away_team_id, period: 3, elapsed: 950, player_id: p2, pim: 10, infraction: 'Gross misconduct' });
  const res2 = await form('/admin/suspensions', { event_id: pen2, team_id: g.away_team_id, person: `player:${p2}`, game_id: g.id, infraction: 'Gross misconduct', kind: 'games', games: 1, public: 1 }, { cookie: cookies.admin });
  assert.match(await flash(res2), /suspended/);
  const sid2 = db.get('SELECT id FROM suspensions WHERE event_id = ?', pen2).id;
  const c = off.fileReport(g.id, { kind: 'Gross misconduct', body: 'Swore at the linesman on the way off.', player_id: p2, event_id: pen2, official_id: ref.id }, admin);
  off.closeReport(c, '', admin);
  assert.equal(db.get('SELECT 1 AS x FROM penalty_reviews WHERE event_id = ?', pen2), undefined);
  await form(`/admin/suspensions/${sid2}`, { action: 'delete' }, { cookie: cookies.admin });
  assert.ok(require('../src/lib/suspensions').reviewQueue().some(x => x.id === pen2), 'back in the review');
  // deleted
  assert.match(await flash(await form(`/admin/reports/${b}`, { action: 'delete' }, { cookie: cookies.admin })), /Report deleted/);
  assert.equal(db.get('SELECT 1 AS x FROM incident_reports WHERE id = ?', b), undefined);
});

test('the game page and the API show the crew and that the result is official, never the signatures', async () => {
  const g = db.get(`SELECT g.* FROM games g JOIN game_signoffs s ON s.game_id = g.id AND s.side = 'referee'
    WHERE g.season_id = ? AND g.status = 'final' ORDER BY g.date DESC LIMIT 1`, season());
  const crew = off.crew(g.id), refSig = db.get("SELECT * FROM game_signoffs WHERE game_id = ? AND side = 'referee'", g.id);
  const html = await (await request(`/games/${g.id}`)).text();
  assert.match(html, /<b>Referees<\/b>/);
  assert.match(html, /<b>Linesmen<\/b>/);
  for (const o of crew) assert.ok(html.includes(o.name), o.name);
  assert.match(html, new RegExp(`✔ Official</span> · signed by referee ${refSig.name}`));
  assert.ok(!html.includes(refSig.signature.slice(0, 40)), 'no signature on the public page');
  const api = await (await request(`/api/v1/games/${g.id}`)).json();
  assert.equal(api.official, true);
  assert.deepEqual(api.referees.map(o => o.name).sort(), crew.filter(o => o.crew_role === 'referee').map(o => o.name).sort());
  assert.equal(api.linesmen.length, 2);
  assert.ok(!JSON.stringify(api).includes(refSig.signature.slice(0, 40)));
  // each official's name and number, never their contact details
  for (const o of [...api.referees, ...api.linesmen]) assert.deepEqual(Object.keys(o).sort(), ['name', 'number']);

  // final, but not signed yet: not official
  const open = unsignedFinal();
  assert.ok(!(await (await request(`/games/${open.id}`)).text()).includes('✔ Official'));
  assert.equal((await (await request(`/api/v1/games/${open.id}`)).json()).official, false);

  // made official by the office, without signatures
  const paper = db.get(`SELECT * FROM games WHERE official_at IS NOT NULL AND season_id = ? AND id NOT IN (SELECT game_id FROM game_signoffs) LIMIT 1`, season());
  assert.match(await (await request(`/games/${paper.id}`)).text(), /✔ Official<\/span> · approved by the league office/);
  // before the game: the crew isn't published yet
  const next = db.get("SELECT * FROM games WHERE status = 'scheduled' AND date > ? ORDER BY date LIMIT 1", today());
  const later = await (await request(`/api/v1/games/${next.id}`)).json();
  assert.deepEqual([later.referees, later.linesmen, later.official], [[], [], false]);
  assert.ok(off.crew(next.id).length > 0);
  assert.doesNotMatch(await (await request(`/games/${next.id}`)).text(), /<b>(Referees?|Linesm[ae]n)<\/b>/);
});

test('the dashboard asks for the game sheets still to sign', async () => {
  assert.match(await page('/admin'), /game sheets? from the last week (isn(&#39;|')t|aren(&#39;|')t) signed by the referee yet/);
  const waiting = off.awaitingSignoff({ days: 14 });
  assert.ok(waiting.length > 0 && waiting.every(x => x.status === 'final' && !x.official_at));
  // a league that doesn't use officials isn't asked
  assert.throws(() => db.tx(() => {
    db.run('UPDATE officials SET active = 0');
    db.run('DELETE FROM game_signoffs');
    assert.deepEqual(off.awaitingSignoff({ days: 14 }), []);
    throw new Error('put back');
  }), /put back/);
  assert.ok(off.awaitingSignoff({ days: 14 }).length > 0);
  // the console offers signing and reports once the game is final
  const g = unsignedFinal();
  const st = consoleState(g.id, user('scorekeeper@example.com'));
  assert.equal(st.signLock, null);
  assert.equal(st.reportLock === null || /older games/.test(st.reportLock), true);
  assert.equal(st.crew.length, 4);
  assert.deepEqual(st.officials, [], 'the crew is known');
  assert.deepEqual(st.reportKinds, off.KINDS);
  assert.ok(st.home.staff.length > 0);
  assert.equal(st.office, false);
  assert.equal(consoleState(g.id, user('admin@example.com')).office, true);
  const old = db.get("SELECT * FROM games WHERE season_id != ? AND status = 'final' LIMIT 1", season());
  assert.match(consoleState(old.id, user('scorekeeper@example.com')).signLock, /past season/);
  assert.equal(consoleState(old.id, user('admin@example.com')).signLock, null);
});

test('crews: games within three hours of each other clash; Suggest picks the least busy officials who are free', () => {
  const day = '2031-01-10';
  const r = (id, date, time, referee) => ({ id, date, time, places: { referee: [...referee], linesman: [] } });
  // the same referee: two hours apart clash; three hours apart, or another day, don't; a game with no time clashes with any that day
  assert.deepEqual([...off.clashes([r(1, day, '19:00', [5]), r(2, day, '21:00', [5])])].sort(), ['1:5', '2:5']);
  assert.equal(off.clashes([r(1, day, '16:00', [5]), r(2, day, '19:00', [5])]).size, 0);
  assert.equal(off.clashes([r(1, day, '19:00', [5]), r(2, '2031-01-11', '19:00', [5])]).size, 0);
  assert.ok(off.clashes([r(1, day, null, [5]), r(2, day, '21:30', [5])]).has('1:5'));

  const ref = (id, active = 1) => ({ id, role: 'referee', active });
  // the fewest games first
  let rows = [r(1, day, '19:00', [null])];
  off.suggest(rows, [ref(101), ref(102)], new Map([[101, 5], [102, 1]]));
  assert.deepEqual(rows[0].places.referee, [102]);
  // not someone working another game close to it, nor someone inactive
  rows = [r(1, day, '19:00', [102]), r(2, day, '19:30', [null])];
  off.suggest(rows, [ref(101), ref(102), ref(103, 0)], new Map([[101, 9], [102, 0], [103, 0]]));
  assert.deepEqual(rows[1].places.referee, [101]);
  // games shared out: four games on four days between two referees, two each
  rows = [1, 2, 3, 4].map(i => r(i, `2031-01-1${i}`, '19:00', [null]));
  const load = new Map();
  const filled = off.suggest(rows, [ref(101), ref(102)], load);
  assert.equal(filled.length, 4);
  assert.deepEqual([load.get(101), load.get(102)], [2, 2]);
  assert.deepEqual(rows.map(x => x.places.referee[0]).filter(id => id === 101).length, 2);
});

test("the console's form fields never overwrite a sheet's own functions", () => {
  // a sheet copies what is typed into sh[<data-f>]: a field named like one of its functions (say "title")
  // would replace that function, and the sheet would stop drawing
  const src = require('fs').readFileSync(require('path').join(__dirname, '../public/js/scorekeeper.js'), 'utf8');
  const fns = new Set([...src.matchAll(/\bsh\.([A-Za-z_]\w*)\s*=\s*function\b/g)].map(m => m[1]));
  const fields = new Set([...src.matchAll(/data-f="([A-Za-z_]\w*)"/g)].map(m => m[1]));
  assert.ok(fns.has('title') && fns.has('body') && fields.has('name'), 'found the sheets and their fields');
  assert.deepEqual([...fields].filter(f => fns.has(f)), []);
});

test('a demo league from before officials existed gets them, once, when the demo games start', () => {
  const seed = require('../src/seed');
  assert.equal(seed.ensureOfficials(), 0, 'not while the league has officials');
  assert.throws(() => db.tx(() => {
    for (const t of ['incident_reports', 'game_signoffs', 'game_officials', 'officials']) db.run(`DELETE FROM ${t}`);
    db.run('UPDATE games SET official_at = NULL, official_by = NULL');
    assert.ok(seed.ensureOfficials() >= 20);
    const short = db.get(`SELECT COUNT(*) AS n FROM games g WHERE g.season_id = ? AND g.status != 'cancelled' AND g.auto_cancelled = 0
      AND (SELECT COUNT(*) FROM game_officials x WHERE x.game_id = g.id) < 4`, season()).n;
    assert.equal(short, 0, 'a full crew on every game');
    assert.ok(db.get("SELECT COUNT(*) AS n FROM games WHERE season_id = ? AND status = 'final' AND official_at IS NOT NULL", season()).n > 50);
    assert.ok(off.awaitingSignoff({ days: 14 }).length > 0);
    assert.ok(off.openCount() >= 1);
    assert.equal(seed.ensureOfficials(), 0, 'once');
    throw new Error('put back');
  }), /put back/);
});

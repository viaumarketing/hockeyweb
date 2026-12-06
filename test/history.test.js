'use strict';
// The change history: who changed a score, a roster or a suspension, and when, in sentences, for the
// league office. A save in the office is the person's who made it, the console's scoring the
// scorekeeper's, a file import or an upload still the person's. A fan's account, the demo's live
// games and the site's own jobs aren't in it, nor a clock running, nor a save that was undone.
require('./_env');
const test = require('node:test');
const assert = require('node:assert/strict');
const app = require('../server');
const db = require('../src/db');
const games = require('../src/lib/games');
const history = require('../src/lib/history');
const { setSettings, currentSeason, DEFAULTS } = require('../src/lib/settings');

let base, server;
const cookies = {}, ids = {};
test.before(async () => {
  await new Promise(r => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
  for (const [k, email, pw] of [['admin', 'admin@example.com', 'admin123'], ['scorer', 'scorekeeper@example.com', 'score123'], ['team', 'manager@example.com', 'team123']]) {
    const r = await form('/login', { email, password: pw });
    assert.equal(r.status, 302, `sign in as ${k}`);
    cookies[k] = cookieOf(r, 'hw_sid');
    ids[k] = db.get('SELECT id FROM users WHERE email = ?', email).id;
  }
});
test.after(() => { server.closeAllConnections(); server.close(); });

let addr = 20;
function request(path, { cookie, headers, ...opt } = {}) {
  return fetch(base + path, { redirect: 'manual', ...opt, headers: { Origin: base, 'X-Forwarded-For': `198.51.100.${addr++ % 250}`, ...(cookie ? { Cookie: cookie } : {}), ...(headers || {}) } });
}
const form = (path, body, opt = {}) => request(path, { method: 'POST', ...opt, headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...(opt.headers || {}) }, body: new URLSearchParams(body).toString() });
const cookieOf = (r, name) => (r.headers.getSetCookie().find(c => c.startsWith(name + '=')) || '').split(';')[0];
const page = async (path, who = 'admin') => { const r = await request(path, { cookie: cookies[who] }); assert.equal(r.status, 200, path); return r.text(); };
// one scorekeeper console call
async function call(who, gid, path, body) {
  const r = await request(`/admin/api/games/${gid}${path}`, { method: 'POST', cookie: cookies[who], headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body || {}) });
  assert.equal(r.status, 200, `${path}: ${await r.clone().text()}`);
  return r.json();
}
const count = () => db.get('SELECT COUNT(*) AS n FROM changes').n;
const lastId = () => db.get('SELECT COALESCE(MAX(id), 0) AS n FROM changes').n;
// the saves made since a point, newest first, as the history page tells them
const since = (id, f = {}) => history.list(f, 100).saves.filter(s => s.grp > id);
const said = s => s.lines.map(l => [l.text, ...l.details.map(d => `${d.label}: ${d.from ?? ''} > ${d.to ?? ''}`)].join(' | ')).join('\n');
const season = currentSeason();
const used = new Set();
// a game still to be played, from the end of the season (nothing else here is near it)
function fresh() {
  const g = db.get(`SELECT * FROM games WHERE season_id = ? AND status = 'scheduled' AND game_type = 'regular' AND id NOT IN (${[0, ...used].join(',')})
    ORDER BY date DESC, id DESC LIMIT 1`, season.id);
  used.add(g.id);
  return g;
}
const skater = tid => db.get(`SELECT r.player_id AS id, p.first_name || ' ' || p.last_name AS name FROM roster r JOIN players p ON p.id = r.player_id
  WHERE r.season_id = ? AND r.team_id = ? AND r.status = 'active' AND p.position != 'G' ORDER BY r.player_id LIMIT 1`, season.id, tid);
// a form with a file, sent the way a real-sized one arrives: in pieces, the rest a moment after the
// first, so the save finishes after the request's own turn (and must still be the person's)
async function slowly(fd) {
  const whole = new Request('http://localhost/', { method: 'POST', body: fd });
  const bytes = new Uint8Array(await whole.arrayBuffer());
  const body = new ReadableStream({
    async start(c) {
      c.enqueue(bytes.slice(0, 64));
      await new Promise(r => setTimeout(r, 40));
      c.enqueue(bytes.slice(64));
      c.close();
    },
  });
  return { method: 'POST', body, duplex: 'half', headers: { 'Content-Type': whole.headers.get('content-type') } };
}

test('the demo league has a few days of changes, told as sentences', () => {
  const { saves } = history.list({}, 50);
  const all = saves.map(s => `${s.who} (${s.role}): ${said(s)}`).join('\n');
  assert.ok(saves.length >= 5, all);
  // the scorekeeper's late assist, the office's shots correction, a new number, a game moved, a note
  assert.match(all, /Game Night Scorekeeper \(Scorekeeper\): Changed a goal by .+Second assist: none > \S+/);
  assert.match(all, /League Admin \(League office\): Changed \w+'s shots in the 3rd period of .+: \d+ → \d+/);
  assert.match(all, /\(Team manager\): Changed .+ on the .+ roster \| Number: \S+ > \S+/);
  assert.match(all, /Moved \w+ at \w+ on .+ from \d+:\d\d [AP]M to \d+:\d\d [AP]M/);
  assert.match(all, /suspension \| Office notes: none > Reviewed the video/);
  // newest first, and each one when it happened (hours apart, not all at the moment of seeding)
  for (let i = 1; i < saves.length; i++) assert.ok(saves[i - 1].at >= saves[i].at);
  assert.ok(saves[0].at - saves[saves.length - 1].at > 24 * 3600e3);
});

test("scoring in the console is the scorekeeper's: a goal and the score it changed are one save", async () => {
  const g = fresh(), home = skater(g.home_team_id);
  const from = lastId();
  await call('scorer', g.id, '/start', {});
  const started = since(from);
  assert.equal(started.length, 1);
  assert.equal(started[0].who, 'Game Night Scorekeeper');
  assert.equal(started[0].role, 'Scorekeeper');
  assert.equal(started[0].where, 'the scorekeeper console');
  assert.match(said(started[0]), /^Started \w+ at \w+/);

  // the clock running and stopping is the game being played, not a change to it
  let n = count();
  await call('scorer', g.id, '/clock', { action: 'start', value: 1200 });
  await call('scorer', g.id, '/clock', { action: 'stop', value: 1100 });
  assert.equal(count(), n, 'the clock is not in the history');

  const before = lastId();
  await call('scorer', g.id, '/events', { type: 'goal', team_id: g.home_team_id, period: 1, elapsed: 120, player_id: home.id, strength: 'EV' });
  const goal = since(before);
  assert.equal(goal.length, 1, 'one save');
  const rows = db.all('SELECT * FROM changes WHERE grp = ? ORDER BY id', goal[0].grp);
  assert.deepEqual(rows.map(r => `${r.tbl}:${r.op}`).sort(), ['game_events:add', 'games:change']);
  assert.ok(rows.every(r => r.user_id === ids.scorer && r.game_id === g.id && r.via === `POST /admin/api/games/${g.id}/events`));
  assert.match(said(goal[0]), new RegExp(`goal by ${home.name}`));

  // the game page's card and the game's own history show it; the scorekeeper sees neither
  const card = await page(`/admin/games/${g.id}`);
  assert.match(card, /id="history"/);
  assert.match(card, new RegExp(`goal by ${home.name}`));
  assert.match(await page(`/admin/history?game=${g.id}`), new RegExp(`goal by ${home.name}`));
  assert.doesNotMatch(await page(`/admin/games/${g.id}`, 'scorer'), /id="history"/);
  assert.equal((await request('/admin/history', { cookie: cookies.scorer })).status, 403);
  assert.equal((await request('/admin/history', { cookie: cookies.team })).status, 403);

  // the final score, in words
  const f = lastId();
  await call('scorer', g.id, '/final', { final_type: 'REG' });
  assert.match(said(since(f)[0]), /final/i);
});

test("a save in the office is the person's, with what each field was and is now", async () => {
  const p = db.get("SELECT * FROM players WHERE hometown IS NOT NULL AND id IN (SELECT player_id FROM roster WHERE season_id = ?) ORDER BY id LIMIT 1", season.id);
  const from = lastId();
  // a player's profile saved with a photo (an upload: the save is still theirs)
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');
  const fd = new FormData();
  const keep = { first_name: p.first_name, last_name: p.last_name, position: p.position, shoots: p.shoots || '', birthdate: p.birthdate || '', height: p.height || '', weight: p.weight || '', bio: p.bio || '' };
  for (const [k, v] of Object.entries({ ...keep, hometown: 'Lakeview' })) fd.append(k, v);
  fd.append('photo_url', new Blob([png], { type: 'image/png' }), 'face.png');
  const r = await request(`/admin/players/${p.id}`, { cookie: cookies.admin, ...(await slowly(fd)) });
  assert.equal(r.status, 302);
  const s = since(from);
  assert.equal(s.length, 1);
  assert.equal(s[0].who, 'League Admin');
  assert.equal(s[0].user_id, ids.admin);
  // what's kept is what changed, and the name to say whose it was: not the whole row each time
  const kept = db.get("SELECT old, new FROM changes WHERE id > ? AND tbl = 'players'", from);
  assert.deepEqual(Object.keys(JSON.parse(kept.new)).sort(), ['first_name', 'hometown', 'last_name', 'photo_url']);
  assert.deepEqual(Object.keys(JSON.parse(kept.old)).sort(), ['first_name', 'hometown', 'last_name', 'photo_url']);
  const text = said(s[0]);
  assert.match(text, new RegExp(`Changed ${p.first_name} ${p.last_name}'s profile`));
  assert.match(text, new RegExp(`Hometown: ${p.hometown} > Lakeview`));
  assert.match(text, /Photo: .* > a new picture/);
  // fields that didn't change aren't listed
  assert.doesNotMatch(text, /First name|Last name|Height|Weight/);
  // the player's page has it, and links to the rest
  const html = await page(`/admin/players/${p.id}`);
  assert.match(html, /id="history"/);
  assert.match(html, /Lakeview/);
  assert.match(html, new RegExp(`href="/admin/history\\?player=${p.id}"`));
});

test("a file import is the person's who sent it, and says so", async () => {
  const t = db.get('SELECT * FROM users WHERE id = ?', ids.team).team_id;
  const from = lastId();
  const fd = new FormData();
  fd.append('confirm', '1');
  fd.append('file', new Blob(['name,number,position\nCasey Importwell,61,C\n'], { type: 'text/csv' }), 'roster.csv');
  const r = await request(`/admin/teams/${t}/roster/import?season=${season.id}`, { cookie: cookies.team, ...(await slowly(fd)) });
  assert.equal(r.status, 302);
  const s = since(from);
  assert.equal(s.length, 1);
  assert.equal(s[0].role, 'Team manager');
  assert.equal(s[0].where, 'a file import');
  assert.match(said(s[0]), /Added the player Casey Importwell/);
  assert.match(said(s[0]), /Added Casey Importwell to the .+ roster/);
  // something added lists what was filled in, not each field left empty
  assert.match(said(s[0]), /Number: {2}> 61/);
  assert.doesNotMatch(said(s[0]), /> none/);
});

test("a suspension's history: its own card, and its changes in words", async () => {
  const s = db.get("SELECT * FROM suspensions WHERE status = 'active' AND kind = 'games' ORDER BY id LIMIT 1");
  const from = lastId();
  history.as(db.get('SELECT * FROM users WHERE id = ?', ids.admin), () => db.run('UPDATE suspensions SET games = ? WHERE id = ?', s.games + 2, s.id), { via: `POST /admin/suspensions/${s.id}` });
  const saved = since(from);
  assert.equal(saved.length, 1);
  assert.match(said(saved[0]), new RegExp(`Games: ${s.games} > ${s.games + 2}`));
  const html = await page(`/admin/suspensions/${s.id}`);
  assert.match(html, /id="history"/);
  assert.match(html, new RegExp(`${s.games}</span> <span aria-label="changed to">→</span> <b>${s.games + 2}</b>`));
  assert.match(await page(`/admin/history?area=suspensions`), new RegExp(`Games:</span> <span class="hist-was">${s.games}</span>`));
});

test("what isn't anyone's change stays out: fans, the site's own work, a clock, a save undone", async () => {
  let n = count();
  // a fan's own account
  const su = await form('/signup', { email: 'history-fan@example.com', password: 'fanpass123', name: 'Hist Fan' });
  assert.equal(su.status, 302);
  const fan = cookieOf(su, 'hw_sid');
  assert.equal((await form('/account/profile', { name: 'Hist Fan Two' }, { cookie: fan })).status, 302);
  assert.equal(db.get("SELECT name FROM users WHERE email = 'history-fan@example.com'").name, 'Hist Fan Two');
  assert.equal(count(), n, 'a fan account is not in the history');
  // the site's own writes (the demo's live games, jobs, scripts): no one signed in
  const g = fresh();
  games.startGame(g.id, {});
  const p = skater(g.away_team_id);
  games.addEvent(g.id, { type: 'goal', team_id: g.away_team_id, period: 1, elapsed: 300, player_id: p.id, strength: 'EV' });
  assert.equal(count(), n, 'no one, no history');
  // a save that failed part way is undone, and so is its history
  const admin = db.get('SELECT * FROM users WHERE id = ?', ids.admin);
  assert.throws(() => history.as(admin, () => db.tx(() => {
    db.run("UPDATE teams SET city = 'Nowhere' WHERE id = ?", g.home_team_id);
    throw new Error('something went wrong');
  })));
  assert.equal(count(), n, 'a rolled-back save leaves no history');
  // a fan's account deleted by the league office: their name and email don't stay on in the history
  const fanId = db.get("SELECT id FROM users WHERE email = 'history-fan@example.com'").id;
  assert.equal((await form(`/admin/fans/${fanId}/delete`, {}, { cookie: cookies.admin })).status, 302);
  assert.ok(!db.get('SELECT id FROM users WHERE id = ?', fanId), 'the account is gone');
  assert.equal(count(), n);
  assert.equal(db.get("SELECT COUNT(*) AS n FROM changes WHERE old LIKE '%history-fan%' OR new LIKE '%history-fan%' OR old LIKE '%Hist Fan%'").n, 0);
  // settings the site keeps for itself (that the starter awards were added), saved for the first time or changed
  const ready = db.get("SELECT value FROM settings WHERE key = 'awards_ready'");
  db.run("DELETE FROM settings WHERE key = 'awards_ready'");
  history.as(admin, () => { setSettings({ awards_ready: '1' }); setSettings({ awards_ready: '0' }); });
  setSettings({ awards_ready: ready ? ready.value : '1' });
  assert.equal(count(), n);
});

test('deleting a game is one line: its goals, lineups and shots went with it', async () => {
  const g = fresh(), p = skater(g.home_team_id);
  games.startGame(g.id, {});
  games.addEvent(g.id, { type: 'goal', team_id: g.home_team_id, period: 1, elapsed: 300, player_id: p.id, strength: 'EV' });
  const from = lastId();
  const r = await form(`/admin/games/${g.id}`, { action: 'delete' }, { cookie: cookies.admin });
  assert.equal(r.status, 302);
  const rows = db.all('SELECT tbl, op FROM changes WHERE id > ?', from).map(x => `${x.tbl}:${x.op}`);
  assert.deepEqual(rows, ['games:delete'], 'the game alone, not each thing that went with it');
  const s = since(from);
  // the game is gone, but the history still says which it was
  assert.match(said(s[0]), /^Deleted the game \w+ at \w+, \w{3}, \w{3} \d+$/);
  assert.doesNotMatch(said(s[0]), /since deleted/);
});

test('settings and accounts: from the default, and passwords without the password', async () => {
  const from = lastId();
  const admin = db.get('SELECT * FROM users WHERE id = ?', ids.admin);
  history.as(admin, () => setSettings({ ot_minutes: '4' }), { via: 'POST /admin/settings' });
  let s = since(from);
  assert.match(said(s[0]), /Overtime length \(minutes\): 5 > 4/);
  // the first save of the settings form keeps every field: the ones left at their defaults aren't changes
  const was = db.get("SELECT value FROM settings WHERE key = 'review_pim'");
  db.run("DELETE FROM settings WHERE key = 'review_pim'");
  const f1 = lastId();
  history.as(admin, () => setSettings({ review_pim: DEFAULTS.review_pim }), { via: 'POST /admin/settings' });
  assert.equal(lastId(), f1, 'a setting saved at its default is no change');
  if (was) setSettings({ review_pim: was.value });
  // a password changed under My Account
  const f2 = lastId();
  const r = await form('/admin/account', { current: 'team123', password: 'team12345', name: '' }, { cookie: cookies.team });
  assert.equal(r.status, 302);
  s = since(f2);
  assert.equal(s.length, 1);
  assert.match(said(s[0]), /^Changed their own password/);
  assert.equal(s[0].where, 'My Account');
  const raw = db.all('SELECT old, new FROM changes WHERE id > ?', f2).map(x => x.old + x.new).join(' ');
  assert.doesNotMatch(raw, /scrypt|\$|team12345/, 'no password, and no hash of one');
  // put it back, and keep the session the test signed in with
  await form('/admin/account', { current: 'team12345', password: 'team123', name: '' }, { cookie: cookies.team });
});

test('the history page: filters by area, person and date, and pages back', async () => {
  const html = await page('/admin/history');
  assert.match(html, /Change history/);
  assert.match(html, /<article class="hist">/);
  // the menu has it for admins only
  assert.match(html, /href="\/admin\/history"/);
  assert.doesNotMatch(await page('/admin', 'scorer'), /href="\/admin\/history"/);
  // a person: only theirs
  const mine = await page(`/admin/history?user=${ids.scorer}`);
  const whos = [...mine.matchAll(/title="Everything ([^"]+) changed"/g)].map(m => m[1]);
  assert.ok(whos.length);
  assert.ok(whos.every(w => w === 'Game Night Scorekeeper'), whos.join());
  // an area: rosters only
  const rosters = history.list({ area: 'rosters' }, 100).saves;
  assert.ok(rosters.length);
  assert.ok(rosters.every(s => s.lines.every(l => /roster|player|profile|staff/i.test(l.text))), rosters.map(said).join('\n'));
  // dates: nothing before the league existed, everything up to today
  assert.doesNotMatch(await page('/admin/history?to=2001-01-01'), /<article class="hist">/);
  // a page at a time: "Older changes" picks up where the page ended
  const first = history.list({}, 3);
  assert.equal(first.saves.length, 3);
  assert.ok(first.next);
  const second = history.list({ before: first.next }, 3);
  assert.ok(second.saves.length);
  assert.ok(second.saves.every(s => s.grp < first.saves[2].grp));
  // 25 saves to a page
  const admin = db.get('SELECT * FROM users WHERE id = ?', ids.admin);
  for (let i = 0; i < 26; i++) history.as(admin, () => setSettings({ review_pim: String(10 + (i % 2)) }));
  const top = await page('/admin/history');
  assert.equal((top.match(/<article class="hist">/g) || []).length, 25);
  const older = top.match(/href="(\/admin\/history\?before=\d+)"[^>]*>Older changes/);
  assert.ok(older, 'a link to the older changes');
  const next = await page(older[1].replace(/&amp;/g, '&'));
  assert.ok((next.match(/<article class="hist">/g) || []).length >= 1);
  // nonsense in the address is ignored
  assert.equal((await request('/admin/history?user=abc&game=1e9&from=yesterday&area=nope', { cookie: cookies.admin })).status, 200);
});

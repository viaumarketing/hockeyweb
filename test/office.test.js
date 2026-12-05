'use strict';
// League office pages: roster imports and saves, adding players, game details, statuses,
// news drafts and scheduling, the players list, seasons and error pages.
require('./_env');
const test = require('node:test');
const assert = require('node:assert/strict');
const app = require('../server');
const db = require('../src/db');
const fmt = require('../src/lib/format');
const ri = require('../src/lib/roster-import');

let base, server, admin;
test.before(async () => {
  await new Promise(r => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
  admin = await login('admin@example.com', 'admin123');
});
test.after(() => server.close());

const request = (path, { cookie, headers, ...opt } = {}) => fetch(base + path, { redirect: 'manual', ...opt, headers: { Origin: base, ...(cookie ? { Cookie: cookie } : {}), ...(headers || {}) } });
const form = (path, body, cookie = admin) => request(path, { method: 'POST', cookie, headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString() });
async function login(email, password) {
  const r = await fetch(base + '/login', { method: 'POST', redirect: 'manual', headers: { Origin: base, 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ email, password }).toString() });
  return r.headers.getSetCookie().find(c => c.startsWith('hw_sid=')).split(';')[0];
}
// the message a change left for the next page
const said = r => decodeURIComponent((r.headers.getSetCookie().find(c => c.startsWith('hw_flash=')) || 'hw_flash=').split(';')[0].slice(9)).slice(1);
const season = () => db.get('SELECT * FROM seasons WHERE is_current = 1');
const tz = () => require('../src/lib/settings').getSettings().timezone;

test('reading spreadsheet dates, numbers and positions', () => {
  assert.equal(ri.parseDate('2006-03-14'), '2006-03-14');
  assert.equal(ri.parseDate('14/03/2006'), '2006-03-14');
  assert.equal(ri.parseDate('3/14/2006'), '2006-03-14');
  assert.equal(ri.parseDate('Mar 14, 2006'), '2006-03-14');
  assert.equal(ri.parseDate('03/04/2006'), null, 'day and month could be either: not guessed');
  assert.equal(ri.parseDate('2006-02-30'), null);
  const { f, problems } = ri.readRow({ name: 'Morin, Alex', number: '#07', position: 'Defence', shoots: 'left', weight: '180 lbs', birthdate: 'soon' });
  assert.deepEqual(f, { last_name: 'Morin', first_name: 'Alex', number: '07', position: 'D', shoots: 'L', weight: 180 });
  assert.match(problems[0], /birthdate "soon"/);
});

test("a roster import shows a preview, changes only the cells filled in, and leaves other teams' players alone", async () => {
  const s = season();
  const t = db.get('SELECT * FROM teams ORDER BY id LIMIT 1');
  const p = db.get(`SELECT p.*, r.number FROM roster r JOIN players p ON p.id = r.player_id WHERE r.season_id = ? AND r.team_id = ? AND p.birthdate IS NOT NULL AND p.hometown IS NOT NULL LIMIT 1`, s.id, t.id);
  const other = db.get(`SELECT p.* FROM roster r JOIN players p ON p.id = r.player_id WHERE r.season_id = ? AND r.team_id != ? AND r.status = 'active' LIMIT 1`, s.id, t.id);
  const csv = `#,First Name,Last Name,Pos,Birth Date,Notes\n` +
    `55,${p.first_name},${p.last_name},,,ignored\n` +         // a new number; the blank cells keep what's saved
    `12,Brand,Newplayer,Defence,2008-01-02,\n` +
    `,${other.first_name},${other.last_name},,${other.birthdate || ''},\n` +
    `,,,,,\n`;
  const before = db.get('SELECT * FROM players WHERE id = ?', p.id);
  const preview = await form(`/admin/teams/${t.id}/roster/import?season=${s.id}`, { csv });
  assert.equal(preview.status, 200);
  const html = await preview.text();
  assert.match(html, /Nothing has been saved yet/);
  assert.match(html, /Columns not used: Notes/);
  assert.match(html, /number → #55/);
  assert.match(html, /New player/);
  assert.match(html, new RegExp(`roster this season`));
  assert.equal(db.get('SELECT number FROM roster WHERE season_id = ? AND team_id = ? AND player_id = ?', s.id, t.id, p.id).number, p.number, 'the preview changes nothing');

  const done = await form(`/admin/teams/${t.id}/roster/import?season=${s.id}`, { csv, confirm: '1' });
  assert.match(said(done), /Roster imported: 1 new player, 1 updated\. 1 line was skipped/);
  const after = db.get('SELECT * FROM players WHERE id = ?', p.id);
  assert.deepEqual([after.birthdate, after.hometown, after.position, after.shoots], [before.birthdate, before.hometown, before.position, before.shoots], 'blank cells erase nothing');
  assert.equal(db.get('SELECT number FROM roster WHERE season_id = ? AND team_id = ? AND player_id = ?', s.id, t.id, p.id).number, '55');
  const np = db.get("SELECT * FROM players WHERE first_name = 'Brand' AND last_name = 'Newplayer'");
  assert.deepEqual([np.position, np.birthdate], ['D', '2008-01-02']);
  assert.equal(db.get('SELECT 1 FROM roster WHERE season_id = ? AND team_id = ? AND player_id = ?', s.id, t.id, other.id), undefined, "another team's player isn't added");
  // importing the same sheet again finds everyone: no second Brand Newplayer
  await form(`/admin/teams/${t.id}/roster/import?season=${s.id}`, { csv, confirm: '1' });
  assert.equal(db.get("SELECT COUNT(*) AS n FROM players WHERE first_name = 'Brand' AND last_name = 'Newplayer'").n, 1);
  // a sheet without name columns is explained
  const bad = await form(`/admin/teams/${t.id}/roster/import?season=${s.id}`, { csv: 'Jersey,Team\n9,X\n' });
  assert.match(said(bad), /No column for the players' names/);
});

test('the roster saves every changed row at once and points out a number worn twice', async () => {
  const s = season();
  const t = db.get('SELECT * FROM teams ORDER BY id LIMIT 1 OFFSET 1');
  const rows = db.all(`SELECT r.* FROM roster r WHERE r.season_id = ? AND r.team_id = ? AND r.status = 'active' ORDER BY r.id LIMIT 3`, s.id, t.id);
  const body = {};
  for (const r of rows) Object.assign(body, { [`number_${r.id}`]: r.number || '', [`status_${r.id}`]: r.status, [`letter_${r.id}`]: r.letter || '' });
  body[`number_${rows[0].id}`] = '91';
  body[`number_${rows[1].id}`] = '91';
  body[`status_${rows[2].id}`] = 'injured';
  const r = await form(`/admin/teams/${t.id}/roster/save?season=${s.id}`, body);
  assert.match(said(r), /3 players updated\. Check this: #91 is worn by/);
  assert.deepEqual(db.all('SELECT number, status FROM roster WHERE id IN (?, ?, ?) ORDER BY id', rows[0].id, rows[1].id, rows[2].id).map(x => [x.number, x.status]), [['91', 'active'], ['91', 'active'], [rows[2].number, 'injured']]);
  // the remove button takes one player off and keeps the other edits
  body[`number_${rows[1].id}`] = '92';
  const rm = await form(`/admin/teams/${t.id}/roster/save?season=${s.id}`, { ...body, remove: String(rows[2].id) });
  assert.match(said(rm), /removed from the roster\. 1 player updated/);
  assert.equal(db.get('SELECT 1 FROM roster WHERE id = ?', rows[2].id), undefined);
  assert.equal(db.get('SELECT number FROM roster WHERE id = ?', rows[1].id).number, '92');
});

test('adding a player: one already in the system is picked, not made twice', async () => {
  const s = season();
  const t = db.get('SELECT * FROM teams ORDER BY id LIMIT 1 OFFSET 2');
  const free = db.get(`SELECT p.* FROM players p WHERE NOT EXISTS (SELECT 1 FROM roster r WHERE r.player_id = p.id AND r.season_id = ?) LIMIT 1`, s.id);
  const dup = await form(`/admin/teams/${t.id}/roster?season=${s.id}`, { first_name: free.first_name, last_name: free.last_name.toUpperCase(), position: 'C' });
  assert.match(said(dup), /is already in the system/);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM players WHERE lower(first_name) = lower(?) AND lower(last_name) = lower(?)', free.first_name, free.last_name).n, 1);
  // the search finds them, and adding by id puts them on the roster
  const found = await (await request(`/admin/players/search?team=${t.id}&season=${s.id}&q=${encodeURIComponent(free.first_name + ' ' + free.last_name)}`, { cookie: admin })).json();
  const hit = found.find(x => x.id === free.id);
  assert.ok(hit && !hit.here);
  await form(`/admin/teams/${t.id}/roster?season=${s.id}`, { player_id: free.id, number: '44' });
  assert.equal(db.get('SELECT number FROM roster WHERE season_id = ? AND team_id = ? AND player_id = ?', s.id, t.id, free.id).number, '44');
  const again = await (await request(`/admin/players/search?team=${t.id}&season=${s.id}&q=${encodeURIComponent(free.last_name)}`, { cookie: admin })).json();
  assert.equal(again.find(x => x.id === free.id).here, true);
  // someone else with the same name, on purpose
  await form(`/admin/teams/${t.id}/roster?season=${s.id}`, { first_name: free.first_name, last_name: free.last_name, position: 'D', new_person: '1' });
  assert.equal(db.get('SELECT COUNT(*) AS n FROM players WHERE first_name = ? AND last_name = ?', free.first_name, free.last_name).n, 2);
});

test('player search ignores accents and matches the start of a name', async () => {
  const s = season();
  const t = db.get('SELECT * FROM teams ORDER BY id LIMIT 1 OFFSET 3');
  const pid = db.insert('players', { first_name: 'Zoë-Anaïs', last_name: "D'Éon", position: 'D', birthdate: '2009-02-03' });
  const find = async q => (await (await request(`/admin/players/search?team=${t.id}&season=${s.id}&q=${encodeURIComponent(q)}`, { cookie: admin })).json()).map(x => x.id);
  for (const q of ['zoe', 'ANAIS', 'eon', 'Zoë Éon', 'zo d']) assert.ok((await find(q)).includes(pid), q);
  for (const q of ['oe', 'nais', 'z', '%', '_e']) assert.ok(!(await find(q)).includes(pid), q);
  // the players list filters the same way
  const html = await (await request(`/admin/players?q=${encodeURIComponent('anais')}`, { cookie: admin })).text();
  assert.ok(html.includes(`href="/admin/players/${pid}"`));
  // typing the name without its accents is still caught as someone already in the system
  const dup = await form(`/admin/teams/${t.id}/roster?season=${s.id}`, { first_name: 'Zoe-Anais', last_name: "d'Eon", position: 'D' });
  assert.match(said(dup), /is already in the system/);
  assert.equal(db.get("SELECT COUNT(*) AS n FROM players WHERE fold(last_name) = fold(?)", "D'Éon").n, 1);
});

test("a game's teams stay put: an inactive team stays chosen, and a scoresheet fixes them", async () => {
  const g = db.get("SELECT g.* FROM games g WHERE g.status = 'final' AND EXISTS (SELECT 1 FROM game_events e WHERE e.game_id = g.id) ORDER BY g.id DESC LIMIT 1");
  const third = db.get('SELECT id FROM teams WHERE id NOT IN (?, ?) LIMIT 1', g.home_team_id, g.away_team_id).id;
  const r = await form(`/admin/games/${g.id}`, { home_team_id: third, away_team_id: g.away_team_id, date: g.date, time: g.time || '', notes: 'x' });
  assert.match(said(r), /has a scoresheet, so its teams can't be changed/);
  assert.equal(db.get('SELECT home_team_id FROM games WHERE id = ?', g.id).home_team_id, g.home_team_id);

  // a team made inactive is still the game's team on its page
  db.run('UPDATE teams SET active = 0 WHERE id = ?', g.home_team_id);
  try {
    const html = await (await request(`/admin/games/${g.id}`, { cookie: admin })).text();
    assert.match(html, new RegExp(`<option value="${g.home_team_id}" selected>[^<]*\\(inactive\\)`));
  } finally { db.run('UPDATE teams SET active = 1 WHERE id = ?', g.home_team_id); }
});

test('adding a game points out a team playing twice that day, and links to the new game', async () => {
  const s = season();
  const g = db.get("SELECT * FROM games WHERE season_id = ? AND status = 'scheduled' AND date > ? ORDER BY date LIMIT 1", s.id, fmt.todayISO(tz()));
  const third = db.get('SELECT id FROM teams WHERE id NOT IN (?, ?) AND active = 1 LIMIT 1', g.home_team_id, g.away_team_id).id;
  const r = await form(`/admin/games?season=${s.id}`, { home_team_id: g.home_team_id, away_team_id: third, date: g.date, time: '21:00' });
  assert.match(r.headers.get('location'), /#g\d+$/);
  assert.match(said(r), /Game added .*Check this: .* already plays that day/);
  const same = await form(`/admin/games?season=${s.id}`, { home_team_id: third, away_team_id: third, date: g.date });
  assert.match(said(same), /Choose two different teams/);
});

test('marking a game scheduled clears a typed-in score, but not a scoresheet; playoff games need a winner', async () => {
  const s = season();
  const g0 = db.get("SELECT * FROM games WHERE season_id = ? LIMIT 1", s.id);
  const yesterday = fmt.addDays(fmt.todayISO(tz()), -1);
  const id = db.insert('games', { season_id: s.id, date: yesterday, home_team_id: g0.home_team_id, away_team_id: g0.away_team_id, status: 'scheduled' });
  await form(`/admin/games/${id}`, { action: 'result', home_score: 4, away_score: 2 });
  assert.equal(db.get('SELECT status FROM games WHERE id = ?', id).status, 'final');
  await form(`/admin/games/${id}`, { action: 'scheduled' });
  assert.deepEqual({ ...db.get('SELECT status, home_score, away_score, final_type FROM games WHERE id = ?', id) }, { status: 'scheduled', home_score: 0, away_score: 0, final_type: null });

  const sheet = db.get("SELECT g.id FROM games g WHERE g.status = 'final' AND EXISTS (SELECT 1 FROM game_events e WHERE e.game_id = g.id) LIMIT 1");
  const r = await form(`/admin/games/${sheet.id}`, { action: 'postponed' });
  assert.match(said(r), /has a scoresheet/);
  assert.equal(db.get('SELECT status FROM games WHERE id = ?', sheet.id).status, 'final');

  const po = db.insert('games', { season_id: s.id, date: yesterday, home_team_id: g0.home_team_id, away_team_id: g0.away_team_id, status: 'scheduled', game_type: 'playoff' });
  assert.match(said(await form(`/admin/games/${po}`, { action: 'result', home_score: 2, away_score: 2 })), /playoff game needs a winner/);
});

test('news: drafts and scheduled stories stay off the site until their time, and can be previewed', async () => {
  const now = fmt.nowLocal(tz());
  const later = fmt.addDays(now.slice(0, 10), 3) + 'T09:30';
  const draft = await form('/admin/news', { title: 'Secret Draft Story', body: 'Hello', publish: '0' });
  assert.match(said(draft), /Draft saved/);
  const sched = await form('/admin/news', { title: 'Future Story Here', body: 'Soon', publish: '1', published_at: later });
  assert.match(said(sched), /Story scheduled: it appears on the site/);
  const pub = await form('/admin/news', { title: 'Out Now Story', body: 'Now', publish: '1', published_at: now.slice(0, 16).replace(' ', 'T') });
  assert.match(said(pub), /Story published/);

  const home = await (await request('/news')).text();
  assert.ok(home.includes('Out Now Story'));
  assert.ok(!home.includes('Secret Draft Story') && !home.includes('Future Story Here'));
  const api = await (await request('/api/v1/news')).json();
  assert.ok(!JSON.stringify(api).includes('Future Story Here'));
  const slug = db.get("SELECT slug FROM news WHERE title = 'Future Story Here'").slug;
  assert.equal((await request(`/news/${slug}`)).status, 404, 'not on the site yet');
  const preview = await request(`/news/${slug}`, { cookie: admin });
  assert.equal(preview.status, 200);
  assert.match(await preview.text(), /Preview\.<\/b> Scheduled: this story appears on the site/);
  const manager = await login('manager@example.com', 'team123');
  assert.equal((await request(`/news/${slug}`, { cookie: manager })).status, 404, "a league story isn't a team manager's to preview");
});

test('the players list has one row per player, filters and pages; scorekeepers do not see it', async () => {
  const s = season();
  // a player traded during the season has two roster rows
  const traded = db.get("SELECT player_id FROM roster WHERE season_id = ? AND status = 'traded' LIMIT 1", s.id);
  const p = db.get('SELECT * FROM players WHERE id = ?', traded.player_id);
  const html = await (await request(`/admin/players?q=${encodeURIComponent(p.first_name + ' ' + p.last_name)}`, { cookie: admin })).text();
  assert.equal(html.split(`href="/admin/players/${p.id}"`).length - 1, 1, 'listed once');
  const all = await (await request('/admin/players', { cookie: admin })).text();
  const total = db.get('SELECT COUNT(*) AS n FROM players').n;
  assert.match(all, new RegExp(`Showing 1–100 of ${total}`));
  assert.match(all, /Page 1 of \d+/);
  const goalies = await (await request('/admin/players?pos=G', { cookie: admin })).text();
  assert.ok(!/<td>(C|LW|RW|D)<\/td>/.test(goalies));
  const sk = await login('scorekeeper@example.com', 'score123');
  assert.equal((await request('/admin/players', { cookie: sk })).status, 403);
});

test('a new season copies rosters without traded rows, and errors keep the office menu', async () => {
  const s = season();
  const r = await form('/admin/seasons', { name: 'Next Season Test', copy_from: s.id });
  assert.equal(r.status, 302);
  const next = db.get("SELECT id FROM seasons WHERE name = 'Next Season Test'").id;
  assert.equal(db.get("SELECT COUNT(*) AS n FROM roster WHERE season_id = ? AND status = 'traded'", next).n, 0);
  const tradedAway = db.get("SELECT player_id, team_id FROM roster WHERE season_id = ? AND status = 'traded' LIMIT 1", s.id);
  assert.equal(db.get('SELECT 1 FROM roster WHERE season_id = ? AND player_id = ? AND team_id = ?', next, tradedAway.player_id, tradedAway.team_id), undefined);

  const manager = await login('manager@example.com', 'team123');
  const denied = await request('/admin/settings', { cookie: manager });
  assert.equal(denied.status, 403);
  const page = await denied.text();
  assert.match(page, /class="adm-nav"/);
  assert.match(page, /Back to the dashboard/);
  const missing = await request('/admin/no-such-page', { cookie: admin });
  assert.equal(missing.status, 404);
  assert.match(await missing.text(), /class="adm-nav"/);
});

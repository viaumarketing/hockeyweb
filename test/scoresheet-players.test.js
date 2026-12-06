'use strict';
// The scoresheet's own roster changes: a player added to a team for a game (someone already in the
// system, or someone new to the league), jersey numbers changed, and who may do either.
require('./_env');
const test = require('node:test');
const assert = require('node:assert/strict');
const app = require('../server');
const db = require('../src/db');
const st = require('../src/lib/stats');
const { currentSeason } = require('../src/lib/settings');

let base, server, admin, scorer, manager;
async function login(email, password) {
  const r = await fetch(base + '/login', { method: 'POST', redirect: 'manual', headers: { Origin: base, 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ email, password }).toString() });
  assert.equal(r.status, 302, 'sign in as ' + email);
  return r.headers.getSetCookie().find(c => c.startsWith('hw_sid=')).split(';')[0];
}
test.before(async () => {
  await new Promise(r => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
  admin = await login('admin@example.com', 'admin123');
  scorer = await login('scorekeeper@example.com', 'score123');
  manager = await login('manager@example.com', 'team123');
});
test.after(() => server.close());

// one console call, answered with { status, body }
async function call(who, gid, path, body, requestId) {
  const headers = { Cookie: who, Origin: base, 'Content-Type': 'application/json', Accept: 'application/json' };
  if (requestId) headers['X-Request-Id'] = requestId;
  const r = await fetch(`${base}/admin/api/games/${gid}${path}`, { method: 'POST', headers, body: JSON.stringify(body || {}) });
  return { status: r.status, body: await r.json() };
}
async function search(who, gid, team, q) {
  const r = await fetch(`${base}/admin/api/games/${gid}/players?team=${team}&q=${encodeURIComponent(q)}`, { headers: { Cookie: who, Accept: 'application/json' } });
  return { status: r.status, body: await r.json() };
}
const season = () => currentSeason().id;
const managerTeam = () => db.get("SELECT team_id FROM users WHERE email = 'manager@example.com'").team_id;
const games = () => db.all("SELECT * FROM games WHERE season_id = ? AND status = 'scheduled' ORDER BY date, id", season());
const managerGames = () => games().filter(g => g.home_team_id === managerTeam() || g.away_team_id === managerTeam());
const otherGames = () => games().filter(g => g.home_team_id !== managerTeam() && g.away_team_id !== managerTeam());
const rosterRow = (tid, pid) => db.get('SELECT * FROM roster WHERE season_id = ? AND team_id = ? AND player_id = ?', season(), tid, pid);
const dressedFor = (gid, pid) => (db.get('SELECT team_id FROM game_lineups WHERE game_id = ? AND player_id = ?', gid, pid) || {}).team_id;
const nameOf = pid => { const p = db.get('SELECT first_name, last_name FROM players WHERE id = ?', pid); return `${p.first_name} ${p.last_name}`; };
// a player in the system who is on no roster this season
const freeAgent = (first, last) => db.insert('players', { first_name: first, last_name: last, position: 'LW', birthdate: '2008-04-02' });

test('the office adds a player from the system: on the roster, dressed, and a roster move', async () => {
  const g = otherGames()[0];
  const pid = freeAgent('Quinn', 'Ostrander');
  const s = await search(admin, g.id, g.away_team_id, 'quinn ostr');
  assert.equal(s.status, 200);
  const hit = s.body.players.find(x => x.id === pid);
  assert.deepEqual([hit.here, hit.blocked, hit.team, hit.born], [false, null, null, '2008']);

  const r = await call(admin, g.id, '/players/add', { team_id: g.away_team_id, player_id: pid, number: '#44', status: 'active' }, 'add-quinn');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.id, pid);
  const ro = rosterRow(g.away_team_id, pid);
  assert.deepEqual([ro.status, ro.number], ['active', '44']);
  assert.equal(dressedFor(g.id, pid), g.away_team_id);
  // the team's usual lineup is dressed too, not only the player added
  assert.ok(db.get('SELECT COUNT(*) AS n FROM game_lineups WHERE game_id = ? AND team_id = ?', g.id, g.away_team_id).n > 10);
  const p = r.body.state.away.roster.find(x => x.id === pid);
  assert.equal(p.number, '44');
  assert.ok(r.body.state.away.lineup.includes(pid));
  assert.equal(r.body.state.away.canRoster, true);
  assert.ok(db.get("SELECT 1 FROM roster_moves WHERE player_id = ? AND team_id = ? AND kind = 'added'", pid, g.away_team_id));
  // recorded in the change history, as a change made from the scoresheet
  const ch = db.get("SELECT * FROM changes WHERE tbl = 'roster' AND op = 'add' AND player_id = ?", pid);
  assert.ok(ch && /\/admin\/api\/games\/\d+\/players\/add/.test(ch.via), 'history of the roster change');

  // sent again after a dropped connection: the same answer, nothing added twice
  const again = await call(admin, g.id, '/players/add', { team_id: g.away_team_id, player_id: pid, number: '44', status: 'active' }, 'add-quinn');
  assert.equal(again.body.repeat, true);
  assert.equal(again.body.id, pid);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM roster_moves WHERE player_id = ?', pid).n, 1);
  // now they're on the team: found as such
  const s2 = await search(admin, g.id, g.away_team_id, 'Ostrander');
  const hit2 = s2.body.players.find(x => x.id === pid);
  assert.deepEqual([hit2.here, hit2.status, hit2.number], [true, 'active', '44']);
});

test('someone new to the league is added once, as an affiliate player, and a namesake needs a yes', async () => {
  const g = otherGames()[1];
  const body = { team_id: g.home_team_id, first_name: '  Avery ', last_name: 'Brightwater', position: 'G', number: '35', status: 'AP' };
  const r = await call(admin, g.id, '/players/add', body, 'new-avery');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const pl = db.get('SELECT * FROM players WHERE id = ?', r.body.id);
  assert.deepEqual([pl.first_name, pl.last_name, pl.position], ['Avery', 'Brightwater', 'G']);
  assert.deepEqual([rosterRow(g.home_team_id, pl.id).status, rosterRow(g.home_team_id, pl.id).number], ['AP', '35']);
  assert.equal(dressedFor(g.id, pl.id), g.home_team_id);
  assert.ok(db.get("SELECT 1 FROM roster_moves WHERE player_id = ? AND kind = 'ap'", pl.id));
  assert.equal(r.body.state.home.roster.find(x => x.id === pl.id).status, 'AP');

  const again = await call(admin, g.id, '/players/add', body, 'new-avery');
  assert.equal(again.body.id, pl.id);
  assert.equal(db.get("SELECT COUNT(*) AS n FROM players WHERE last_name = 'Brightwater'").n, 1);

  // the same name again is the player already in the system, unless it's someone else
  const dup = await call(admin, g.id, '/players/add', { ...body, team_id: g.away_team_id, first_name: 'avery', last_name: 'BRIGHTWATER' });
  assert.equal(dup.status, 400);
  assert.match(dup.body.error, /already in the system/);
  const other = await call(admin, g.id, '/players/add', { ...body, team_id: g.away_team_id, new_person: 1 });
  assert.equal(other.status, 200);
  assert.notEqual(other.body.id, pl.id);

  // what's sent is checked
  assert.equal((await call(admin, g.id, '/players/add', { team_id: g.home_team_id, first_name: 'Solo', last_name: ' ' })).status, 400);
  assert.match((await call(admin, g.id, '/players/add', { team_id: g.home_team_id, first_name: 'Solo', last_name: 'Name', number: '1234' })).body.error, /one to three digits/);
  assert.equal((await call(admin, g.id, '/players/add', { team_id: g.home_team_id, player_id: 99999999 })).status, 400);
  assert.equal((await call(admin, g.id, '/players/add', { team_id: 99999, first_name: 'Solo', last_name: 'Name' })).status, 400);
  assert.equal(db.get("SELECT COUNT(*) AS n FROM players WHERE first_name = 'Solo'").n, 0);
});

test("a player of the other team in the game is never added, and the search says why", async () => {
  const g = otherGames()[2];
  const opp = db.get("SELECT player_id FROM roster WHERE season_id = ? AND team_id = ? AND status = 'active' LIMIT 1", season(), g.home_team_id).player_id;
  const r = await call(admin, g.id, '/players/add', { team_id: g.away_team_id, player_id: opp, status: 'AP' });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /plays for the other team in this game/);
  assert.equal(rosterRow(g.away_team_id, opp), undefined);
  const s = await search(admin, g.id, g.away_team_id, nameOf(opp));
  assert.match(s.body.players.find(x => x.id === opp).blocked, /the other team in this game/);
});

test("a team manager adds players and numbers for their own team only, and asks the office for another team's player", async () => {
  const mt = managerTeam();
  const g = managerGames()[0];
  const opp = g.home_team_id === mt ? g.away_team_id : g.home_team_id;
  const pid = freeAgent('Rowan', 'Kestrel');
  // the other team's roster isn't theirs to change
  assert.equal((await call(manager, g.id, '/players/add', { team_id: opp, player_id: pid })).status, 403);
  assert.equal((await call(manager, g.id, '/numbers', { team_id: opp, numbers: {} })).status, 403);
  assert.equal((await search(manager, g.id, opp, 'Kestrel')).status, 403);
  // their own team's: yes
  let r = await call(manager, g.id, '/players/add', { team_id: mt, player_id: pid, number: '61' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const side = id => (id === g.home_team_id ? r.body.state.home : r.body.state.away);
  assert.deepEqual([side(mt).canRoster, side(opp).canRoster], [true, false]);
  assert.equal(rosterRow(mt, pid).number, '61');

  // a player on a third team's roster this season is the league office's to move
  const third = db.get("SELECT player_id FROM roster WHERE season_id = ? AND team_id NOT IN (?, ?) AND status = 'active' LIMIT 1", season(), g.home_team_id, g.away_team_id).player_id;
  r = await call(manager, g.id, '/players/add', { team_id: mt, player_id: third, status: 'AP' });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /Ask the league office/);
  const s = await search(manager, g.id, mt, nameOf(third));
  assert.match(s.body.players.find(x => x.id === third).blocked, /Ask the league office/);
  // the office may, as a call-up
  r = await call(admin, g.id, '/players/add', { team_id: mt, player_id: third, status: 'AP' });
  assert.equal(r.status, 200);
  assert.equal(rosterRow(mt, third).status, 'AP');
});

test('a scorekeeper adds to either team and changes numbers, which the season stats show at once', async () => {
  const g = otherGames()[3];
  const pid = freeAgent('Sasha', 'Fenwick');
  let r = await call(scorer, g.id, '/players/add', { team_id: g.home_team_id, player_id: pid });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.state.home.canRoster, r.body.state.away.canRoster], [true, true]);

  // the game is under way, and a player with games this season is wearing another number
  await call(scorer, g.id, '/start', {});
  const who = st.skaterStats(season()).find(x => x.team_id === g.away_team_id && x.gp > 0 && x.number && x.number !== '97');
  assert.ok(who, 'a player of the visitors with games this season');
  r = await call(scorer, g.id, '/numbers', { team_id: g.away_team_id, numbers: { [who.player_id]: '#97' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(rosterRow(g.away_team_id, who.player_id).number, '97');
  assert.equal(r.body.state.away.roster.find(p => p.id === who.player_id).number, '97');
  assert.equal(st.skaterStats(season()).find(x => x.player_id === who.player_id && x.team_id === g.away_team_id).number, '97');
  const box = await (await fetch(`${base}/api/v1/games/${g.id}`)).json();
  assert.ok(JSON.stringify(box).includes('"number":"97"'), 'the game page has the new number');

  // cleared, and checked
  r = await call(scorer, g.id, '/numbers', { team_id: g.away_team_id, numbers: { [who.player_id]: '' } });
  assert.equal(rosterRow(g.away_team_id, who.player_id).number, null);
  assert.match((await call(scorer, g.id, '/numbers', { team_id: g.away_team_id, numbers: { [who.player_id]: 'A1' } })).body.error, /one to three digits/);
  assert.equal((await call(scorer, g.id, '/numbers', { team_id: g.away_team_id, numbers: { [pid]: '5' } })).status, 400);   // on the other team's roster
  assert.equal(rosterRow(g.home_team_id, pid).number, null);
});

test('a lineup saved before a new player had an id keeps them', async () => {
  const g = otherGames()[4];
  const add = await call(admin, g.id, '/players/add', { team_id: g.home_team_id, first_name: 'Indigo', last_name: 'Marchetti' }, 'req-indigo');
  assert.equal(add.status, 200);
  const pid = add.body.id;
  const others = add.body.state.home.lineup.filter(id => id !== pid);
  // the console didn't know the new player's id when the lineup was saved: it names the request that added them
  let r = await call(admin, g.id, '/lineup', { team_id: g.home_team_id, player_ids: others, added: ['req-indigo'] });
  assert.equal(r.status, 200);
  assert.equal(dressedFor(g.id, pid), g.home_team_id);
  // without it, the lineup saved is the lineup: they're scratched
  await call(admin, g.id, '/lineup', { team_id: g.home_team_id, player_ids: others });
  assert.equal(dressedFor(g.id, pid), undefined);
  // a request that added nobody adds nobody
  await call(admin, g.id, '/lineup', { team_id: g.home_team_id, player_ids: others, added: ['nope', 42, null] });
  assert.equal(dressedFor(g.id, pid), undefined);
});

test("once their game is final, a team manager can't add players; the office still can", async () => {
  const mt = managerTeam();
  const g = managerGames()[1];
  db.run("UPDATE games SET status = 'final', final_type = 'REG' WHERE id = ?", g.id);
  const pid = freeAgent('Ellis', 'Vantongeren');
  let r = await call(manager, g.id, '/players/add', { team_id: mt, player_id: pid });
  assert.equal(r.status, 403);
  assert.match(r.body.error, /final/);
  assert.equal((await call(manager, g.id, '/numbers', { team_id: mt, numbers: {} })).status, 403);
  r = await call(admin, g.id, '/players/add', { team_id: mt, player_id: pid });
  assert.equal(r.status, 200);
  assert.equal(dressedFor(g.id, pid), mt);
});

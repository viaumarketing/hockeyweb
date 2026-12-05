'use strict';
// The scorekeeper console's API: clock modes, the clock, lineups, penalties served by a
// teammate, and changes sent twice by a device that lost its connection.
require('./_env');
const test = require('node:test');
const assert = require('node:assert/strict');
const app = require('../server');
const db = require('../src/db');

let base, server, cookie = '', sched;
test.before(async () => {
  await new Promise(r => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(base + '/login', { method: 'POST', redirect: 'manual', headers: { Origin: base, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'email=admin@example.com&password=admin123' });
  cookie = login.headers.get('set-cookie').split(';')[0];
  sched = await (await fetch(base + '/api/v1/schedule?status=scheduled')).json();
});
test.after(() => server.close());

// one console call, answered with { status, body }
async function call(gid, path, body, requestId) {
  const headers = { Cookie: cookie, Origin: base, 'Content-Type': 'application/json', Accept: 'application/json' };
  if (requestId) headers['X-Request-Id'] = requestId;
  const r = await fetch(`${base}/admin/api/games/${gid}${path}`, { method: 'POST', headers, body: JSON.stringify(body || {}) });
  return { status: r.status, body: await r.json() };
}
const row = id => db.get('SELECT * FROM games WHERE id = ?', id);

test('a game timed on the arena clock shows no clock, and switching keeps the stored time', async () => {
  const gid = sched[0].id;
  let r = await call(gid, '/start', { clock_mode: 'arena' });
  assert.equal(r.status, 200);
  assert.equal(r.body.state.game.clockMode, 'arena');
  assert.equal(r.body.state.game.clockRemaining, null);
  r = await call(gid, '/clock', { action: 'start' });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /arena clock/);

  r = await call(gid, '/meta', { clock_mode: 'run' });
  assert.equal(r.body.state.game.clockMode, 'run');
  // start and stop carry the time the scorekeeper saw (a queued change keeps its time)
  await call(gid, '/clock', { action: 'start', value: 1100 });
  assert.equal(row(gid).clock_running, 1);
  assert.equal(row(gid).clock_remaining, 1100);
  await call(gid, '/clock', { action: 'stop', value: 1000 });
  assert.equal(row(gid).clock_running, 0);
  assert.equal(row(gid).clock_remaining, 1000);

  // a stop while on the arena clock doesn't reset the clock to a full period
  await call(gid, '/meta', { clock_mode: 'arena' });
  await call(gid, '/clock', { action: 'stop' });
  assert.equal(row(gid).clock_remaining, 1000);
  r = await call(gid, '/meta', { clock_mode: 'run' });
  assert.equal(r.body.state.game.clockRemaining, 1000);
  assert.equal((await call(gid, '/meta', { clock_mode: 'sundial' })).status, 400);
});

test('a period ended too soon can be resumed at the right time', async () => {
  const gid = sched[1].id;
  await call(gid, '/start', {});
  await call(gid, '/clock', { action: 'end-period' });
  assert.equal(row(gid).intermission, 1);
  const r = await call(gid, '/clock', { action: 'resume', value: 750 });
  assert.equal(r.status, 200);
  const g = row(gid);
  assert.deepEqual([g.intermission, g.period, g.clock_remaining, g.clock_running], [0, 1, 750, 0]);
  assert.equal(r.body.state.game.intermission, false);
});

test('a change sent twice is saved once, and the new event id comes back', async () => {
  const gid = sched[2].id;
  const { state } = (await call(gid, '/start', {})).body;
  const scorer = state.home.roster.find(p => p.pos !== 'G');
  const goal = { type: 'goal', team_id: state.home.id, period: 1, elapsed: 75, player_id: scorer.id, strength: 'EV' };
  const a = await call(gid, '/events', goal, 'test-goal-1');
  assert.equal(a.status, 200);
  assert.ok(Number.isInteger(a.body.id));
  const b = await call(gid, '/events', goal, 'test-goal-1');
  assert.equal(b.body.repeat, true);
  assert.equal(b.body.id, a.body.id);
  assert.equal(b.body.state.events.filter(e => e.type === 'goal').length, 1);
  assert.equal(row(gid).home_score, 1);
  // kept in the database, so a restart between the two doesn't count the goal twice
  assert.ok(db.get('SELECT 1 FROM console_requests WHERE game_id = ? AND request_id = ?', gid, 'test-goal-1'));
  // the same id sent for another game is a different change
  const other = sched[3].id;
  const os = (await call(other, '/start', {})).body.state;
  const c = await call(other, '/events', { ...goal, team_id: os.home.id, player_id: os.home.roster.find(p => p.pos !== 'G').id }, 'test-goal-1');
  assert.equal(c.body.repeat, undefined);
  assert.equal(row(other).home_score, 1);

  // a refused change isn't remembered: corrected and sent again with its id, it is saved
  const visitor = state.away.roster.find(p => p.pos !== 'G');
  const bad = await call(gid, '/events', { ...goal, player_id: visitor.id }, 'test-goal-2');
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /not on that team/);
  const fixed = await call(gid, '/events', goal, 'test-goal-2');
  assert.equal(fixed.status, 200);
  assert.equal(fixed.body.state.events.filter(e => e.type === 'goal').length, 2);
  assert.equal((await call(gid, '/events', { ...goal, player_id: 99999999 })).status, 400);
  assert.equal((await call(gid, '/events', { ...goal, assist1_id: visitor.id })).status, 400);
});

test('lineups only take the team\'s own players; adding one keeps the usual lineup', async () => {
  const gid = sched[4].id;
  let { state } = (await call(gid, '/start', {})).body;
  const away = state.away, home = state.home;
  assert.ok(away.lineup.length > 10, 'a started game has its usual lineups');
  const [p1, p2] = away.roster.filter(p => p.pos !== 'G');
  ({ state } = (await call(gid, '/lineup', { team_id: away.id, player_ids: [p1.id] })).body);
  assert.deepEqual(state.away.lineup, [p1.id]);
  ({ state } = (await call(gid, '/lineup/add', { team_id: away.id, player_id: p2.id })).body);
  assert.deepEqual([...state.away.lineup].sort((a, b) => a - b), [p1.id, p2.id].sort((a, b) => a - b));
  assert.equal((await call(gid, '/lineup', { team_id: away.id, player_ids: [p1.id, home.roster[0].id] })).status, 400);
  assert.equal((await call(gid, '/starter', { team_id: away.id, player_id: home.roster.find(p => p.pos === 'G').id })).status, 400);

  // a game with no lineups yet: adding one player first fills in the team's usual lineup
  const fresh = sched[5].id;
  assert.equal(db.get('SELECT COUNT(*) AS n FROM game_lineups WHERE game_id = ?', fresh).n, 0);
  const t = row(fresh).home_team_id;
  const someone = db.get('SELECT player_id FROM roster WHERE team_id = ? AND season_id = ? LIMIT 1', t, row(fresh).season_id).player_id;
  const r = await call(fresh, '/lineup/add', { team_id: t, player_id: someone });
  assert.equal(r.status, 200);
  const side = r.body.state.home.id === t ? r.body.state.home : r.body.state.away;
  assert.ok(side.lineup.length > 10 && side.lineup.includes(someone));
});

test('a bench penalty is served by a teammate and the game page says so', async () => {
  const gid = sched[6].id;
  const { state } = (await call(gid, '/start', {})).body;
  const bench = { type: 'penalty', team_id: state.home.id, period: 1, elapsed: 30, pim: 2, infraction: 'Too Many Men' };
  const wrong = await call(gid, '/events', { ...bench, served_by_id: state.away.roster[0].id });
  assert.equal(wrong.status, 400);
  const sitter = state.home.roster.find(p => p.pos !== 'G');
  const r = await call(gid, '/events', { ...bench, served_by_id: sitter.id });
  assert.equal(r.status, 200);
  const ev = r.body.state.events.find(e => e.id === r.body.id);
  assert.equal(ev.player_id, null);
  assert.equal(ev.served_by_id, sitter.id);
  const html = await (await fetch(`${base}/games/${gid}`)).text();
  assert.match(html, new RegExp(`served by[^<]*${sitter.last}`));
});

test('three stars must be players in the game', async () => {
  const gid = sched[2].id;
  const outsider = db.get('SELECT r.player_id FROM roster r JOIN games g ON g.id = ? WHERE r.season_id = g.season_id AND r.team_id NOT IN (g.home_team_id, g.away_team_id) LIMIT 1', gid).player_id;
  assert.equal((await call(gid, '/meta', { star1_id: outsider })).status, 400);
});

test('a league with data is never re-seeded, and its current or last season can\'t be deleted', async () => {
  const seed = require('../src/seed');
  assert.equal(seed.isEmpty(), false);
  // even with every season gone, users and teams keep the league from being wiped on restart
  db.db.exec('BEGIN');
  try {
    db.db.exec('PRAGMA defer_foreign_keys = ON');
    db.db.exec('DELETE FROM seasons');
    assert.equal(seed.isEmpty(), false);
  } finally { db.db.exec('ROLLBACK'); }
  assert.ok(db.get('SELECT 1 FROM seasons LIMIT 1'));

  const form = (path, body) => fetch(base + path, { method: 'POST', redirect: 'manual', headers: { Cookie: cookie, Origin: base, 'Content-Type': 'application/x-www-form-urlencoded' }, body });
  const cur = db.get('SELECT id FROM seasons WHERE is_current = 1');
  await form(`/admin/seasons/${cur.id}`, 'action=delete');
  assert.ok(db.get('SELECT 1 FROM seasons WHERE id = ?', cur.id), 'the current season stays');
});

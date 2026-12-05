'use strict';
// Records, milestones and awards. The records book counts the final games on the site; milestones (a
// first goal, a 25th, a hat trick) show on the game page as they happen; the season awards fill
// themselves in from the stats, or the league office names the winners.
require('./_env');
const test = require('node:test');
const assert = require('node:assert/strict');
const app = require('../server');
const db = require('../src/db');
const fmt = require('../src/lib/format');
const games = require('../src/lib/games');
const records = require('../src/lib/records');
const ms = require('../src/lib/milestones');
const aw = require('../src/lib/awards');
const st = require('../src/lib/stats');
const playoffs = require('../src/lib/playoffs');
const recap = require('../src/lib/recap');
const { getSettings, setSettings, currentSeason } = require('../src/lib/settings');

let base, server;
const cookies = {};
test.before(async () => {
  await new Promise(r => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
  for (const [k, email, pw] of [['admin', 'admin@example.com', 'admin123'], ['scorer', 'scorekeeper@example.com', 'score123'], ['team', 'manager@example.com', 'team123']]) {
    const r = await form('/login', { email, password: pw });
    assert.equal(r.status, 302, `sign in as ${k}`);
    cookies[k] = cookieOf(r, 'hw_sid');
  }
});
test.after(() => { server.closeAllConnections(); server.close(); });

let addr = 40;
function request(path, { cookie, headers, ...opt } = {}) {
  return fetch(base + path, { redirect: 'manual', ...opt, headers: { Origin: base, 'X-Forwarded-For': `198.51.100.${addr++ % 250}`, ...(cookie ? { Cookie: cookie } : {}), ...(headers || {}) } });
}
const form = (path, body, opt = {}) => request(path, { method: 'POST', ...opt, headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...(opt.headers || {}) }, body: new URLSearchParams(body).toString() });
const cookieOf = (r, name) => (r.headers.getSetCookie().find(c => c.startsWith(name + '=')) || '').split(';')[0];
const page = async (path, who = 'admin') => { const r = await request(path, { cookie: cookies[who] }); assert.equal(r.status, 200, path); return r.text(); };
const html = async path => { const r = await request(path); assert.equal(r.status, 200, path); return r.text(); };
// the message a change left for the next page
async function flash(r, who = 'admin') {
  assert.equal(r.status, 302);
  const f = cookieOf(r, 'hw_flash');
  return (await request(r.headers.get('location'), { cookie: `${cookies[who]}; ${f}` })).text();
}
const office = (path, body, who = 'admin') => form(path, body, { cookie: cookies[who] });
const esc = s => s.replace(/&/g, '&amp;').replace(/'/g, '&#39;');

// ---------- the league and games to play ----------
const season = currentSeason();
const prev = db.get('SELECT * FROM seasons WHERE is_current = 0 ORDER BY start_date DESC, id DESC LIMIT 1');
const admin = db.get("SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1");
const used = new Set();
// a game still to be played, from the end of the season (nothing else in these tests is near it)
function fresh() {
  const g = db.get(`SELECT * FROM games WHERE season_id = ? AND status = 'scheduled' AND game_type = 'regular' AND id NOT IN (${[0, ...used].join(',')})
    ORDER BY date DESC, id DESC LIMIT 1`, season.id);
  used.add(g.id);
  return g;
}
const skaters = (sid, tid) => db.all(`SELECT r.player_id AS id, p.first_name, p.last_name FROM roster r JOIN players p ON p.id = r.player_id
  WHERE r.season_id = ? AND r.team_id = ? AND r.status NOT IN ('released', 'traded') AND p.position NOT IN ('G', 'D') ORDER BY r.player_id`, sid, tid);
const at = (period, m, s = 0) => ({ period, elapsed: m * 60 + s });
// a goal in a game being played: the team, when, the scorer, an assist and anything else
const goal = (g, tid, when, pid, a1 = null, more = {}) => games.addEvent(g.id, { type: 'goal', team_id: tid, ...when, player_id: pid, assist1_id: a1, strength: 'EV', ...more });
const game = id => db.get('SELECT * FROM games WHERE id = ?', id);
const teamOf = id => st.teamsMap().map.get(id);
const sumUp = (type, f) => {
  const tot = new Map();
  for (const s of records.seasonsInOrder()) for (const r of records.seasonPlayers(s.id, type).skaters) tot.set(r.player.id, (tot.get(r.player.id) || 0) + f(r));
  return tot;
};

// ---------------------------------------------------------------------------
// The records book
// ---------------------------------------------------------------------------
test('the best rows: ties share a rank, whoever got there first leads, and ties past the last place are counted', () => {
  const rows = [{ k: 'a', v: 5 }, { k: 'b', v: 9 }, { k: 'c', v: 5 }, { k: 'd', v: 7 }, { k: 'e', v: 5 }, { k: 'f', v: null }];
  const three = records.best(rows, 3);
  assert.deepEqual(three.rows.map(r => [r.k, r.rank]), [['b', 1], ['d', 2], ['a', 3]]);
  assert.equal(three.more, 2, 'c and e tie a for third');
  const four = records.best(rows, 4);
  assert.deepEqual(four.rows.map(r => [r.k, r.rank]), [['b', 1], ['d', 2], ['a', 3], ['c', 3]]);
  assert.equal(four.more, 1);
  const low = records.best(rows, 2, true);
  assert.deepEqual(low.rows.map(r => [r.k, r.rank]), [['a', 1], ['c', 1]]);
  assert.equal(low.more, 1);
  assert.deepEqual(records.best(rows, 9).rows.map(r => r.k), ['b', 'd', 'a', 'c', 'e'], 'no value, no row');
  assert.equal(records.best(rows, 9).more, 0);
  assert.equal(rows[0].rank, undefined, 'the rows given are left as they were');
});

test('the records book adds up every season on the site, the regular season and the playoffs apart', () => {
  const b = records.book('regular');
  assert.equal(b.since.id, prev.id, 'the demo league started on the site last season');
  assert.equal(b.complete, true);
  // career points: each player's points, every season added up
  const pts = sumUp('regular', r => r.pts);
  const career = b.career.find(r => r.key === 'points');
  assert.equal(career.rows.length, 10);
  assert.deepEqual(career.rows.map(r => r.v), [...pts.values()].sort((x, y) => y - x).slice(0, 10));
  for (const r of career.rows) assert.equal(r.v, pts.get(r.player.id));
  career.rows.forEach((r, i) => assert.equal(r.rank, i && career.rows[i - 1].v === r.v ? career.rows[i - 1].rank : i + 1));
  for (const r of career.rows) {
    const n = records.seasonsInOrder().filter(s => records.seasonPlayers(s.id, 'regular').skaters.some(x => x.player.id === r.player.id)).length;
    assert.match(r.sub, new RegExp(`^[A-Z]+( / [A-Z]+)* · ${n} ${n === 1 ? 'season' : 'seasons'}$`));
  }
  // one season: the best season anyone had
  const goals = b.season.find(r => r.key === 'goals');
  const best = Math.max(...records.seasonsInOrder().flatMap(s => records.seasonPlayers(s.id, 'regular').skaters.map(r => r.g)));
  assert.equal(goals.rows[0].v, best);
  // the playoffs have their own book
  const p = records.book('playoff');
  const ppts = sumUp('playoff', r => r.pts);
  assert.equal(p.career.find(r => r.key === 'points').rows[0].v, Math.max(...ppts.values()));
  assert.ok(!p.season.some(r => r.key === 'gaa'), 'no goals-against average record for a playoff year');
  const titles = p.team.find(r => r.key === 'titles');
  assert.deepEqual(titles.rows.map(r => [r.team.id, r.v, r.sub]), [[playoffs.champion(prev.id).id, 1, prev.name]]);
  assert.deepEqual(p.team.map(r => r.key), ['titles', 'pw']);
  assert.deepEqual(b.team.map(r => r.key), ['pts', 'w', 'gf', 'ga', 'streak']);
  assert.deepEqual(b.game.map(r => r.key), ['goals', 'assists', 'points', 'saves', 'teamgoals', 'margin']);
  const saves = b.game.find(r => r.key === 'saves').rows[0];
  assert.ok(saves.v > 20 && saves.player.position === 'G', 'the most saves in a game: a goalie');
  assert.equal(records.book('preseason').type, 'regular', 'anything else is the regular season');
});

test('goalies need 40% of the games for the goals-against average and save percentage records', () => {
  const b = records.book('regular');
  for (const key of ['gaa', 'svp']) {
    const rec = b.season.find(r => r.key === key);
    assert.ok(rec.rows.length > 0, key);
    for (const r of rec.rows) assert.ok(r.gp >= records.goalieMinGames(r.season.id), `${key}: ${r.player.last_name} played ${r.gp}`);
    assert.match(rec.note, /^At least 40% of the season's games$/);
  }
  const gaa = b.season.find(r => r.key === 'gaa').rows.map(r => r.v);
  assert.deepEqual(gaa, [...gaa].sort((x, y) => x - y), 'the lowest average first');
  // the season's length: the most games any team plays, played and still to play
  const left = require('../src/lib/clinch').status(season.id).left;
  const most = Math.max(...st.standings(season.id).rows.map(r => r.gp + (left.get(r.team.id) || 0)));
  assert.equal(records.seasonLength(season.id), most);
  assert.equal(records.goalieMinGames(season.id), Math.ceil(most * 0.4));
  // the best average of a goalie who didn't play enough isn't a record
  const all = records.seasonPlayers(prev.id, 'regular').goalies;
  const short = all.filter(r => r.gp < records.goalieMinGames(prev.id) && r.gaa != null);
  for (const r of short) assert.ok(!b.season.find(x => x.key === 'gaa').rows.some(x => x.player.id === r.player.id && x.season.id === prev.id));
  // the same averages as the stats pages
  const stats = st.goalieStats(prev.id, 'regular');
  for (const r of all.filter(x => x.teams.length === 1 && x.gaa != null)) {
    const x = stats.find(y => y.player_id === r.player.id);
    assert.ok(Math.abs(x.gaa - r.gaa) < 1e-9 && Math.abs(x.svp - r.svp) < 1e-9, r.player.last_name);
  }
  assert.equal(records.underway(season, 'regular'), true);
  assert.equal(records.underway(prev, 'regular'), false);
  assert.equal(records.underway(prev, 'playoff'), false);
});

test('a game counts once it is final: the most goals in a game, and the current season says so far', async () => {
  const g = fresh();
  const [x] = skaters(season.id, g.away_team_id);
  games.startGame(g.id);
  for (let k = 0; k < 8; k++) goal(g, g.away_team_id, at(1 + Math.floor(k / 3), 2 + 5 * (k % 3)), x.id, null, { strength: 'SH' });
  let b = records.book('regular');
  assert.ok(!b.game.find(r => r.key === 'goals').rows.some(r => r.game.id === g.id), 'not while it is being played');
  games.finalize(g.id, 'REG');
  b = records.book('regular');
  const top = b.game.find(r => r.key === 'goals').rows[0];
  assert.deepEqual([top.player.id, top.v, top.rank, top.game.id], [x.id, 8, 1, g.id]);
  assert.equal(top.sub, `at ${teamOf(g.home_team_id).abbr} · ${fmt.fmtDate(g.date, 'day')}, ${g.date.slice(0, 4)}`);
  const team = b.game.find(r => r.key === 'teamgoals').rows;
  assert.equal(team[0].v, db.get("SELECT MAX(MAX(home_score, away_score)) AS n FROM games WHERE status = 'final' AND game_type = 'regular'").n);
  for (const r of team) assert.match(r.sub, /^(vs|at) [A-Z]+ · [A-Z][a-z]{2} \d{1,2}, \d{4} · \d+-\d+( OT| SO)?$/);
  // the most short-handed goals in a season: this one, so far
  const shg = b.season.find(r => r.key === 'shg').rows[0];
  assert.equal(shg.player.id, x.id);
  assert.match(shg.sub, new RegExp(`^${season.name} · [A-Z]+ \\(so far\\)$`));
  for (const sec of [b.season, b.team]) {
    for (const rec of sec) for (const r of rec.rows) if (r.season) assert.equal(/\(so far\)$/.test(r.sub), r.season.id === season.id, `${rec.key}: ${r.sub}`);
  }
  assert.ok(!b.team.find(r => r.key === 'ga').rows.some(r => r.season.id === season.id), 'fewest goals against: whole seasons only');
  // the page
  const p = await html('/records');
  assert.match(p, /<h1>Records<\/h1>/);
  for (const h of ['Career', 'One season', 'One game', 'Teams', 'Latest milestones']) assert.ok(p.includes(`>${h}</h2>`), h);
  assert.ok(p.includes(`${x.first_name} ${x.last_name}`));
  const pp = await html('/records?type=playoff');
  assert.match(pp, /<title>Playoff Records/);
  assert.ok(pp.includes('>One playoff year</h2>') && pp.includes('>Championships<'));
  assert.match(await html('/records?type=bogus'), /<title>Records/);
});

test('exhibition games never count', async () => {
  const g0 = fresh();
  const id = db.insert('games', { season_id: season.id, game_type: 'exhibition', date: g0.date, time: '10:00', home_team_id: g0.home_team_id, away_team_id: g0.away_team_id, status: 'scheduled' });
  const before = JSON.stringify(records.book('regular').game);
  const [x] = skaters(season.id, g0.home_team_id);
  games.startGame(id);
  for (let k = 0; k < 9; k++) goal(game(id), g0.home_team_id, at(1, 1 + k), x.id);
  games.finalize(id, 'REG');
  assert.equal(JSON.stringify(records.book('regular').game), before);
  assert.deepEqual(ms.forGame(id), []);
  db.run('DELETE FROM games WHERE id = ?', id);
});

// ---------------------------------------------------------------------------
// Milestones
// ---------------------------------------------------------------------------
test('what milestones are called', () => {
  const L = (kind, stat, n, type = 'regular') => ms.label({ kind, stat, n }, type);
  assert.equal(L('night', 'goals', 3), 'Hat trick');
  assert.equal(L('night', 'goals', 4), 'Four-goal game');
  assert.equal(L('night', 'points', 5), 'Five-point game');
  assert.equal(L('night', 'points', 11), '11-point game');
  assert.equal(L('career', 'goals', 1), 'First career goal');
  assert.equal(L('career', 'points', 1, 'playoff'), 'First playoff point');
  assert.equal(L('career', 'goals', 25), '25th career goal');
  assert.equal(L('career', 'points', 100), '100th career point');
  assert.equal(L('career', 'gp', 200), '200th career game');
  assert.equal(L('career', 'wins', 1), 'First career win');
  assert.equal(L('career', 'shutouts', 10, 'playoff'), '10th career playoff shutout');
  assert.deepEqual(ms.STEPS.regular.goals, { first: true, every: 25 });
  assert.deepEqual(ms.NIGHT, { goals: 3, points: 5 });
});

test("a game's milestones: career totals at each step, a big night at each goal, the goalies once it is over", () => {
  const sk = db.all("SELECT id FROM players WHERE position NOT IN ('G') ORDER BY id LIMIT 5").map(r => r.id);
  const [A, B, C, D, E] = sk;
  const [G1, G2] = db.all("SELECT id FROM players WHERE position = 'G' ORDER BY id LIMIT 2").map(r => r.id);
  const name = new Map([[A, 'A'], [B, 'B'], [C, 'C'], [D, 'D'], [E, 'E'], [G1, 'G1'], [G2, 'G2']]);
  const gl = (id, period, elapsed, player_id, assist1_id = null, assist2_id = null) => ({ id, team_id: 1, period, elapsed, player_id, assist1_id, assist2_id });
  const game1 = status => ({
    g: { id: 1, status, game_type: 'regular' },
    an: {
      goals: [gl(11, 1, 100, A, B), gl(12, 2, 200, A, C), gl(13, 3, 300, A), gl(14, 3, 400, D)],
      goalies: [{ player_id: G1, team_id: 1, toi: 3600, decision: 'W', so: 1 }, { player_id: G2, team_id: 2, toi: 0, decision: null, so: 0 }],
    },
    lu: [A, B, C, D, G1].map(player_id => ({ player_id, team_id: 1 })).concat([{ player_id: G2, team_id: 2 }]),
    ev: [{ type: 'penalty', player_id: E, team_id: 2 }],
  });
  const totals = () => new Map([
    [A, { gp: 99, g: 24, a: 10, pts: 34, w: 0, so: 0 }], [E, { gp: 199, g: 0, a: 0, pts: 0, w: 0, so: 0 }],
    [G1, { gp: 10, g: 0, a: 0, pts: 0, w: 24, so: 4 }], [G2, { gp: 99, g: 0, a: 0, pts: 0, w: 0, so: 0 }],
  ]);
  const say = list => list.map(m => `${name.get(m.player_id)} ${m.kind} ${m.stat} ${m.n}${m.goal_id ? ` @${m.goal_id}` : ''}${m.end ? ' end' : ''}`);
  const tot = totals();
  assert.deepEqual(say(ms.detect(game1('final'), tot, 'regular', () => true)), [
    'A career gp 100', 'E career gp 200',   // a goalie who didn't play doesn't get a game; a penalty means you played
    'A career goals 25 @11', 'B career points 1 @11',   // a first assist: a first point
    'C career points 1 @12', 'A night goals 3 @13',
    'D career goals 1 @14',   // a first goal is the first point too: told once
    'G1 career wins 25 end', 'G1 career shutouts 5 end',
  ]);
  assert.deepEqual(tot.get(A), { gp: 100, g: 27, a: 10, pts: 37, w: 0, so: 0 });
  assert.equal(tot.get(G2).gp, 99);
  // being played: the goalies wait for the end
  assert.ok(!say(ms.detect(game1('live'), totals(), 'regular', () => true)).some(s => s.startsWith('G1')));
  // career milestones only for those eligible; big nights for everyone
  assert.deepEqual(say(ms.detect(game1('live'), totals(), 'regular', pid => pid !== A)).filter(s => s.startsWith('A ')), ['A night goals 3 @13']);
  // the playoffs count apart, with their own steps
  const pt = new Map([[A, { gp: 0, g: 9, a: 0, pts: 9, w: 0, so: 0 }]]);
  assert.ok(say(ms.detect(game1('live'), pt, 'playoff', () => true)).includes('A career goals 10 @11'));
  // a big night is told at its biggest
  const five = [{ kind: 'night', stat: 'goals', n: 3, player_id: A }, { kind: 'career', stat: 'goals', n: 25, player_id: A }, { kind: 'night', stat: 'goals', n: 4, player_id: A }, { kind: 'night', stat: 'points', n: 5, player_id: A }, { kind: 'night', stat: 'goals', n: 3, player_id: B }];
  assert.deepEqual(ms.collapse(five).map(m => `${m.kind} ${m.stat} ${m.n} ${name.get(m.player_id)}`), ['career goals 25 A', 'night goals 4 A', 'night points 5 A', 'night goals 3 B']);
});

test('career milestones are for everyone when the site has every game, and otherwise only for players who joined later', () => {
  assert.equal(getSettings().history_complete, '1', "the demo league's site has all its games");
  const first = db.all("SELECT * FROM games WHERE season_id = ? AND status = 'final' AND game_type = 'regular' ORDER BY date, time, id", prev.id);
  const of = kind => first.flatMap(g => ms.forGame(g)).filter(m => m.kind === kind);
  // the league's first game: whoever scored scored a first career goal
  const opener = ms.forGame(first[0]);
  const scorers = new Set(db.all("SELECT player_id FROM game_events WHERE game_id = ? AND type = 'goal' AND player_id IS NOT NULL", first[0].id).map(r => r.player_id));
  assert.ok(scorers.size > 0);
  for (const pid of scorers) assert.ok(opener.some(m => m.player_id === pid && m.label === 'First career goal'), `player ${pid}`);
  const career = of('career').length, nights = of('night').length;
  assert.ok(career > 100 && nights > 0, `${career} career, ${nights} nights`);
  setSettings({ history_complete: '0' });
  try {
    assert.equal(of('career').length, 0, "the site doesn't have the start of anyone's career in its first season");
    assert.equal(of('night').length, nights, 'a big night is a big night for anyone');
    assert.equal(records.book('regular').complete, false);
  } finally {
    setSettings({ history_complete: '1' });
  }
  assert.equal(of('career').length, career);
});

test("every player's career milestones add up with their career totals", () => {
  const goals = sumUp('regular', r => r.g), assists = sumUp('regular', r => r.a);
  let n = 0;
  for (const [pid, g] of goals) {
    const mine = ms.forPlayer(pid).filter(m => m.type === 'regular' && m.kind === 'career');
    const of = stat => mine.filter(m => m.stat === stat).map(m => m.n);
    assert.deepEqual(of('goals'), [...Array(Math.floor(g / 25)).keys()].map(k => 25 * (k + 1)).concat(g ? [1] : []).reverse().sort((x, y) => y - x), `player ${pid}: ${g} goals`);
    assert.equal(of('assists').length, Math.floor(assists.get(pid) / 50), `player ${pid}: ${assists.get(pid)} assists`);
    n += mine.length;
  }
  assert.ok(n > 300, `${n} milestones`);
  const wins = new Map(), so = new Map();
  for (const s of records.seasonsInOrder()) {
    for (const r of records.seasonPlayers(s.id, 'regular').goalies) {
      wins.set(r.player.id, (wins.get(r.player.id) || 0) + r.w);
      so.set(r.player.id, (so.get(r.player.id) || 0) + r.so);
    }
  }
  for (const [pid, w] of wins) {
    const mine = ms.forPlayer(pid).filter(m => m.type === 'regular' && m.kind === 'career');
    assert.equal(mine.filter(m => m.stat === 'wins').length, (w ? 1 : 0) + Math.floor(w / 25), `goalie ${pid}: ${w} wins`);
    assert.equal(mine.filter(m => m.stat === 'shutouts').length, (so.get(pid) ? 1 : 0) + Math.floor(so.get(pid) / 5), `goalie ${pid}: ${so.get(pid)} shutouts`);
  }
  // newest first, and only as many as asked
  const latest = ms.latest(8);
  assert.equal(latest.length, 8);
  const keys = latest.map(m => `${m.game.date}|${m.game.time || ''}`);
  assert.deepEqual(keys, [...keys].sort().reverse());
  assert.ok(latest.every(m => m.game.status === 'final'));
});

test('milestones show on the game page as they happen: a first career goal, a hat trick, then a four-goal game', async () => {
  // played after every game that is final (another test finished the season's last game)
  const last = db.get("SELECT MAX(date) AS d FROM games WHERE status = 'final' AND game_type = 'regular'").d;
  const g = { ...fresh(), date: new Date(Date.parse(`${last}T00:00:00Z`) + 86400000).toISOString().slice(0, 10) }, H = g.home_team_id;
  db.run('UPDATE games SET date = ? WHERE id = ?', g.date, g.id);
  // a player signed today: their first goal is their first career goal
  const pid = db.insert('players', { first_name: 'Tess', last_name: 'Newcomb', position: 'C' });
  db.insert('roster', { season_id: season.id, team_id: H, player_id: pid, number: '77', status: 'active' });
  const [s1, s2] = skaters(season.id, H).filter(p => p.id !== pid);
  games.startGame(g.id);
  goal(g, H, at(1, 5), pid, s1.id);
  let list = ms.forGame(game(g.id));
  const mine = list.filter(m => m.player_id === pid);
  assert.deepEqual(mine.map(m => [m.kind, m.label, m.time, m.team.id]), [['career', 'First career goal', '1st 5:00', H]], 'the first goal is the first point too: told once');
  assert.equal(mine[0].player.name, 'Tess Newcomb');
  let p = await html(`/games/${g.id}`);
  assert.ok(p.includes('<span class="ms-tag ms-career">★ First career goal</span>'), 'with the goal in the scoring summary');
  // the site's first season doesn't matter to a player who joined after it
  setSettings({ history_complete: '0' });
  try { assert.ok(ms.forGame(game(g.id)).some(m => m.player_id === pid && m.label === 'First career goal')); } finally { setSettings({ history_complete: '1' }); }

  // a hat trick at the third goal, a four-goal game at the fourth (entered as the console does:
  // the season's final results stay as they were while the game is played)
  const scored = (...a) => db.inSeason(season.id, () => goal(...a), () => true);
  const v = records.version();
  scored(g, H, at(1, 9), s2.id);
  scored(g, H, at(1, 12), s2.id);
  const third = scored(g, H, at(1, 15), s2.id);
  assert.equal(records.version(), v);
  const night = () => ms.forGame(game(g.id)).filter(m => m.player_id === s2.id && m.kind === 'night');
  assert.deepEqual(night().map(m => [m.label, m.goal_id, m.time]), [['Hat trick', third, '1st 15:00']]);
  const fourth = scored(g, H, at(1, 18), s2.id);
  assert.deepEqual(night().map(m => [m.label, m.goal_id]), [['Hat trick', third], ['Four-goal game', fourth]]);
  assert.deepEqual(ms.collapse(night()).map(m => m.label), ['Four-goal game']);
  p = await html(`/games/${g.id}`);
  assert.ok(p.includes('🔥 Hat trick</span>') && p.includes('🔥 Four-goal game</span>'), 'each goal shows what it made');
  const card = p.slice(p.indexOf('<h3>Milestones</h3>'), p.indexOf('<h3>Three Stars</h3>') > 0 ? p.indexOf('<h3>Three Stars</h3>') : undefined);
  assert.ok(card.includes('<b>Four-goal game</b>') && !card.includes('<b>Hat trick</b>'), 'the card tells the big night at its biggest');
  assert.ok(card.includes('<b>First career goal</b>') && card.includes('Tess Newcomb'));

  // once the game is over, the same
  const live = ms.collapse(ms.forGame(game(g.id))).map(m => `${m.player_id} ${m.label}`);
  games.finalize(g.id, 'REG');
  const done = ms.collapse(ms.forGame(game(g.id))).map(m => `${m.player_id} ${m.label}`);
  assert.deepEqual(done.filter(s => !/ win$| shutout$/.test(s)), live);
  assert.ok(ms.forPlayer(pid).some(m => m.label === 'First career goal' && m.game.id === g.id));
  // and the recap tells the career ones
  const f = recap.facts(g.id);
  assert.ok(f.milestones.some(m => m.label === 'First career goal' && m.player.name === 'Tess Newcomb' && m.side === 'home' && m.time === '5:00'));
  assert.ok(f.milestones.some(m => m.label === 'Four-goal game') && !f.milestones.some(m => m.label === 'Hat trick'));
  assert.match(recap.write(f).story, /Newcomb scored a first career goal\./);
  // the player's page
  const pl = await html(`/players/${pid}`);
  assert.ok(pl.includes('Awards &amp; Milestones') && pl.includes('<b>First career goal</b>'));
});

test('a game played after games later on the calendar counts the careers up to its own date', () => {
  // a player whose first career goal came in this season, after its first day
  let found = null;
  for (const g of db.all("SELECT * FROM games WHERE season_id = ? AND status = 'final' AND game_type = 'regular' AND date > ? ORDER BY date DESC, id DESC", season.id, season.start_date)) {
    const m = ms.forGame(g).find(x => x.label === 'First career goal');
    if (m) { found = { g, m }; break; }
  }
  assert.ok(found, 'a first career goal this season');
  const { g: later, m } = found;
  const T = m.team.id, O = later.home_team_id === T ? later.away_team_id : later.home_team_id;
  const day = new Date(Date.parse(`${later.date}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
  const id = db.insert('games', { season_id: season.id, game_type: 'regular', date: day, time: '23:30', home_team_id: T, away_team_id: O, status: 'scheduled' });
  games.startGame(id);
  goal(game(id), T, at(1, 4), m.player.id);
  assert.ok(ms.forGame(game(id)).some(x => x.player_id === m.player.id && x.label === 'First career goal'), 'while it is being played');
  games.finalize(id, 'REG');
  assert.ok(ms.forGame(game(id)).some(x => x.player_id === m.player.id && x.label === 'First career goal'));
  assert.ok(!ms.forGame(game(later.id)).some(x => x.player_id === m.player.id && x.label === 'First career goal'), 'the later goal is the second now');
  db.run('DELETE FROM games WHERE id = ?', id);
  assert.ok(ms.forGame(game(later.id)).some(x => x.player_id === m.player.id && x.label === 'First career goal'));
});

// ---------------------------------------------------------------------------
// Awards
// ---------------------------------------------------------------------------
test('a league starts with the usual awards, once', () => {
  const t = aw.types();
  assert.equal(t.length, aw.STARTERS.length);
  assert.deepEqual(t.slice(0, 4).map(x => [x.name, x.auto, x.winner]), [
    ['League Champion', 'champion', 'team'], ['Regular-Season Champion', 'first', 'team'], ['Most Valuable Player', null, 'player'], ['Scoring Champion', 'points', 'player'],
  ]);
  assert.equal(t.find(x => x.name === 'Coach of the Year').winner, 'person');
  assert.match(t.find(x => x.auto === 'gaa').how, /at least 40% of the games/);
  // deleted, a starter doesn't come back, and its winners go with it
  const s = t.find(x => x.name === 'Sportsmanship Award');
  assert.equal(db.get('SELECT COUNT(*) AS n FROM awards WHERE award_type_id = ?', s.id).n, 1, 'the demo named last season’s');
  aw.deleteType(s.id);
  aw.ensure();
  assert.ok(!aw.types().some(x => x.name === 'Sportsmanship Award'));
  assert.equal(db.get('SELECT COUNT(*) AS n FROM awards WHERE award_type_id = ?', s.id).n, 0);
  assert.throws(() => aw.deleteType(s.id), /gone/);
});

test('the awards the stats decide: the leaders now, the winners once that part of the season is over', () => {
  const sk = records.seasonPlayers(prev.id, 'regular').skaters;
  const most = Math.max(...sk.map(r => r.pts));
  const lead = sk.filter(r => r.pts === most), mostG = Math.max(...lead.map(r => r.g));
  const pts = aw.fromStats('points', prev.id);
  assert.equal(pts.decided, true);
  assert.deepEqual(pts.winners.map(w => w.player.id).sort(), lead.filter(r => r.g === mostG).map(r => r.player.id).sort());
  const w = pts.winners[0], r = sk.find(x => x.player.id === w.player.id);
  assert.equal(w.note, `${r.g} goals, ${r.a} assists, ${r.pts} points`);
  assert.equal(w.team.id, r.team.id);
  // the defence: defence players only
  const d = aw.fromStats('defence', prev.id);
  assert.ok(d.winners.length && d.winners.every(x => x.player.position === 'D'));
  assert.equal(d.winners[0].player.id !== undefined, true);
  // the top goaltender: the lowest average among goalies who played enough
  const min = records.goalieMinGames(prev.id);
  const gs = records.seasonPlayers(prev.id, 'regular').goalies.filter(x => x.gp >= min);
  const gaa = aw.fromStats('gaa', prev.id);
  assert.ok(gaa.winners.length >= 1);
  for (const x of gaa.winners) assert.equal(Math.round(gs.find(y => y.player.id === x.player.id).gaa * 100), Math.min(...gs.map(y => Math.round(y.gaa * 100))));
  const svp = aw.fromStats('svp', prev.id);
  for (const x of svp.winners) assert.equal(Math.round(gs.find(y => y.player.id === x.player.id).svp * 1000), Math.max(...gs.map(y => Math.round(y.svp * 1000))));
  // the teams
  assert.deepEqual(aw.fromStats('champion', prev.id).winners.map(x => x.team.id), [playoffs.champion(prev.id).id]);
  assert.deepEqual(aw.fromStats('first', prev.id).winners.map(x => x.team.id), [st.standings(prev.id).rows[0].team.id]);
  assert.match(aw.fromStats('first', prev.id).winners[0].note, /^\d+ points, \d+-\d+-\d+$/);
  // this season: leading only
  for (const key of ['points', 'goals', 'first', 'gaa']) assert.equal(aw.fromStats(key, season.id).decided, false, key);
  assert.ok(aw.fromStats('points', season.id).winners.length >= 1);
  assert.deepEqual(aw.fromStats('champion', season.id), { winners: [], decided: false });
  assert.deepEqual(aw.fromStats('playoff_points', season.id), { winners: [], decided: false });
  assert.deepEqual(aw.fromStats('nope', prev.id), { winners: [], decided: false });
});

test('a tie for an award the stats decide: everyone tied wins it', () => {
  // a short season of its own: one game
  const sid = db.insert('seasons', { name: 'Test Cup', start_date: '2099-01-01', end_date: '2099-01-31', is_current: 0 });
  const [H, A] = st.teamsMap().rows.slice(0, 2).map(t => t.id);
  const ros = (tid, from) => db.all("SELECT r.player_id AS id, p.position FROM roster r JOIN players p ON p.id = r.player_id WHERE r.season_id = ? AND r.team_id = ? AND r.status = 'active'", from, tid);
  for (const tid of [H, A]) for (const x of ros(tid, season.id)) db.insert('roster', { season_id: sid, team_id: tid, player_id: x.id, status: 'active' });
  const id = db.insert('games', { season_id: sid, game_type: 'regular', date: '2099-01-10', time: '19:00', home_team_id: H, away_team_id: A, status: 'scheduled' });
  try {
    const [h1, h2, h3] = ros(H, sid).filter(x => !['G', 'D'].includes(x.position)).map(x => x.id), [a1] = ros(A, sid).filter(x => !['G', 'D'].includes(x.position)).map(x => x.id);
    games.startGame(id);
    const g = game(id);
    goal(g, H, at(1, 2), h1, h2); goal(g, H, at(1, 9), h1);
    goal(g, A, at(2, 2), a1); goal(g, A, at(2, 9), a1);
    const keeper = db.get("SELECT player_id FROM game_events WHERE game_id = ? AND type = 'goalie' AND team_id = ?", id, H).player_id;
    goal(g, H, at(3, 2), h2, h3, { assist2_id: keeper });
    games.finalize(id, 'REG');
    // a game left unplayed: the season is still over (it isn't the current one)
    db.insert('games', { season_id: sid, game_type: 'regular', date: '2099-01-30', time: '19:00', home_team_id: H, away_team_id: A, status: 'scheduled' });
    const cup = db.get('SELECT * FROM seasons WHERE id = ?', sid);
    assert.equal(records.underway(cup, 'regular'), false);
    assert.ok(!records.seasonPlayers(sid, 'regular').skaters.some(r => r.player.id === keeper), 'a goalie with an assist is still a goalie');
    const ids = key => aw.fromStats(key, sid).winners.map(x => x.player.id).sort((x, y) => x - y);
    assert.deepEqual(ids('goals'), [h1, a1].sort((x, y) => x - y));
    assert.deepEqual(ids('points'), [h1, a1].sort((x, y) => x - y), 'two points each, and the tie goes to more goals: two, not one');
    assert.equal(aw.fromStats('goals', sid).decided, true);
    // one game is the whole season: both goalies played enough, and the one who let in fewer has the lower average
    const gaa = aw.fromStats('gaa', sid).winners;
    assert.equal(gaa.length, 1);
    assert.equal(gaa[0].team.id, H, 'two goals against, not three');
    assert.deepEqual(aw.fromStats('first', sid).winners.map(x => x.team.id), [H]);
    const page = aw.forSeason(sid).find(a => a.type.auto === 'goals');
    assert.equal(page.winners.length, 2);
    // traded during the season: the season added up, with the team they played the most games for
    db.run("UPDATE roster SET status = 'traded' WHERE season_id = ? AND team_id = ? AND player_id = ?", sid, H, h3);
    db.insert('roster', { season_id: sid, team_id: A, player_id: h3, status: 'active' });
    for (const day of ['2099-01-17', '2099-01-24']) {
      const gid = db.insert('games', { season_id: sid, game_type: 'regular', date: day, time: '19:00', home_team_id: A, away_team_id: H, status: 'scheduled' });
      games.startGame(gid);
      goal(game(gid), A, at(1, 5), h3);
      games.finalize(gid, 'REG');
    }
    const t = records.seasonPlayers(sid, 'regular').skaters.find(r => r.player.id === h3);
    assert.deepEqual([t.gp, t.g, t.a, t.pts, t.team.id, t.teams.map(x => x.id).sort((x, y) => x - y)], [3, 2, 1, 3, A, [H, A].sort((x, y) => x - y)]);
    const row = records.book('regular').career.find(r => r.key === 'points').rows.find(r => r.player.id === h3);
    if (row) assert.match(row.sub, / \/ /);
  } finally {
    db.run('DELETE FROM seasons WHERE id = ?', sid);
  }
  assert.ok(!db.get('SELECT 1 AS x FROM games WHERE id = ?', id));
});

test('a winner the league office names takes the place of the stats’ pick for that season', () => {
  const t = aw.types().find(x => x.auto === 'goals');
  assert.equal(aw.forSeason(prev.id).find(a => a.type.id === t.id).from, 'stats');
  // someone who wasn't the leader, with one team that season
  const leaders = aw.fromStats('goals', prev.id).winners.map(w => w.player.id);
  const pick = records.seasonPlayers(prev.id, 'regular').skaters.find(r => !leaders.includes(r.player.id) && r.teams.length === 1);
  const id = aw.name({ season_id: prev.id, award_type_id: t.id, player_id: pick.player.id, note: '  Shared    the lead  ' }, admin.id);
  const a = aw.forSeason(prev.id).find(x => x.type.id === t.id);
  assert.deepEqual([a.from, a.decided, a.winners.length], ['office', true, 1]);
  assert.deepEqual([a.winners[0].player.id, a.winners[0].team.id, a.winners[0].note], [pick.player.id, pick.team.id, 'Shared the lead']);
  assert.ok(aw.forPlayer(pick.player.id).some(h => h.type.id === t.id && h.season.id === prev.id));
  assert.throws(() => aw.name({ season_id: prev.id, award_type_id: t.id, player_id: pick.player.id }, admin.id), /already has this award/);
  assert.deepEqual(aw.unname(id).player_id, pick.player.id);
  assert.equal(aw.forSeason(prev.id).find(x => x.type.id === t.id).from, 'stats', 'the stats decide it again');
  assert.throws(() => aw.unname(id), /gone already/);
  // what each kind of award needs
  const coach = aw.types().find(x => x.winner === 'person');
  assert.throws(() => aw.name({ season_id: prev.id, award_type_id: coach.id, person_name: '   ' }), /name/);
  const cid = aw.name({ season_id: prev.id, award_type_id: coach.id, person_name: 'Pat   Rivers', team_id: 999999, note: 'x'.repeat(250) });
  const c = db.get('SELECT * FROM awards WHERE id = ?', cid);
  assert.deepEqual([c.person_name, c.team_id, c.note.length, c.player_id], ['Pat Rivers', null, 200, null]);
  aw.unname(cid);
  const champ = aw.types().find(x => x.auto === 'champion');
  assert.throws(() => aw.name({ season_id: prev.id, award_type_id: champ.id }), /Choose the team/);
  const mvp = aw.types().find(x => x.name === 'Most Valuable Player');
  assert.throws(() => aw.name({ season_id: prev.id, award_type_id: mvp.id, player_id: 999999 }), /Choose the player/);
  assert.throws(() => aw.name({ season_id: 999999, award_type_id: mvp.id, player_id: pick.player.id }), /season/);
  assert.throws(() => aw.name({ season_id: prev.id, award_type_id: 999999, player_id: pick.player.id }), /award/);
});

test("the award list: new awards, retired awards and awards still to be announced", () => {
  const max = Math.max(...aw.types({ retired: true }).map(t => t.sort_order));
  const mip = aw.saveType({ name: '  Most Improved  Player ', description: 'Came furthest.', winner: 'player' });
  assert.deepEqual((({ name, sort_order, auto, winner, active }) => ({ name, sort_order, auto, winner, active }))(aw.getType(mip)),
    { name: 'Most Improved Player', sort_order: max + 10, auto: null, winner: 'player', active: 1 });
  const svp = aw.saveType({ name: '', auto: 'svp', winner: 'team' });
  assert.deepEqual([aw.getType(svp).name, aw.getType(svp).winner, aw.getType(svp).auto], ['Best Save Percentage', 'player', 'svp']);
  const odd = aw.getType(aw.saveType({ name: 'Odd', auto: 'nope', winner: 'robot' }));
  assert.deepEqual([odd.auto, odd.winner], [null, 'player']);
  aw.deleteType(odd.id);
  assert.throws(() => aw.saveType({ name: '   ' }), /name/);
  // an award the office names with no winner yet: to be announced this season, not shown for past ones
  assert.deepEqual(aw.forSeason(season.id).find(a => a.type.id === mip).winners, []);
  assert.ok(!aw.forSeason(prev.id).some(a => a.type.id === mip));
  // retired: past winners stay, the award isn't given any more
  aw.name({ season_id: prev.id, award_type_id: mip, player_id: records.seasonPlayers(prev.id, 'regular').skaters[0].player.id });
  aw.saveType({ name: 'Most Improved Player', description: 'Came furthest.', sort_order: 5, active: false, auto: 'points' }, mip);
  const t = aw.getType(mip);
  assert.deepEqual([t.active, t.sort_order, t.auto], [0, 5, null], 'what decides it never changes');
  assert.ok(!aw.types().some(x => x.id === mip) && aw.types({ retired: true }).some(x => x.id === mip));
  assert.ok(aw.forSeason(prev.id).some(a => a.type.id === mip), 'its past winners stay');
  assert.ok(!aw.forSeason(season.id).some(a => a.type.id === mip));
  assert.equal(aw.history(mip).length, 1);
  aw.deleteType(svp);
});

test('the awards pages', async () => {
  const mvp = aw.types().find(x => x.name === 'Most Valuable Player');
  const won = db.get('SELECT a.*, p.first_name, p.last_name FROM awards a JOIN players p ON p.id = a.player_id WHERE a.award_type_id = ? AND a.season_id = ?', mvp.id, prev.id);
  assert.ok(won, 'the demo named last season’s most valuable player');
  // this season: the leaders, and the awards still to be announced
  const now = await html('/awards');
  assert.match(now, new RegExp(`<title>${season.name} Awards`));
  assert.ok(now.includes('Leading now') && now.includes('To be announced.') && now.includes('Decided in the playoffs.'));
  // last season: the winners
  const then = await html(`/awards?season=${prev.id}`);
  assert.ok(then.includes(esc(`${won.first_name} ${won.last_name}`)) && then.includes('Scoring Champion') && !then.includes('Leading now'));
  assert.ok(then.includes(esc(won.note)));
  // one award, season by season
  const one = await html(`/awards/${mvp.id}`);
  assert.ok(one.includes('Most Valuable Player') && one.includes(prev.name) && one.includes(esc(`${won.first_name} ${won.last_name}`)));
  for (const bad of ['/awards/999999', '/awards/abc']) assert.equal((await request(bad)).status, 404, bad);
  // the winner's page
  const pl = await html(`/players/${won.player_id}`);
  assert.ok(pl.includes('Awards &amp; Milestones') && pl.includes(`#award-${mvp.id}">Most Valuable Player</a>`));
  // and the way there
  const home = await html('/');
  assert.ok(home.includes('href="/records"') && home.includes('href="/awards"'));
  assert.ok((await html('/seasons')).includes('/awards?season='));
  const map = await (await request('/sitemap.xml')).text();
  for (const u of ['/records</loc>', '/records?type=playoff</loc>', '/awards</loc>']) assert.ok(map.includes(u), u);
});

test("the league office names the winners; only the league office", async () => {
  const p = await page(`/admin/awards?season=${season.id}`);
  assert.ok(p.includes(`${season.name} awards`) && p.includes('Name the winner') && p.includes('This site has every game the league has played'));
  for (const who of ['scorer', 'team']) {
    assert.equal((await request('/admin/awards', { cookie: cookies[who] })).status, 403, who);
    assert.equal((await office('/admin/awards/records', { history_complete: '' }, who)).status, 403, who);
  }
  assert.equal(getSettings().history_complete, '1');
  // a player, with their team that season
  const mvp = aw.types().find(x => x.name === 'Most Valuable Player');
  const r = db.get("SELECT player_id, team_id FROM roster WHERE season_id = ? AND status = 'active' ORDER BY id LIMIT 1", season.id);
  let out = await flash(await office('/admin/awards/winners', { season_id: season.id, award_type_id: mvp.id, player: `${r.player_id}:${r.team_id}`, note: 'Carried the team' }));
  assert.ok(out.includes('Most Valuable Player: winner named'));
  const row = db.get('SELECT * FROM awards WHERE season_id = ? AND award_type_id = ?', season.id, mvp.id);
  assert.deepEqual([row.player_id, row.team_id, row.note, row.created_by], [r.player_id, r.team_id, 'Carried the team', admin.id]);
  out = await flash(await office('/admin/awards/winners', { season_id: season.id, award_type_id: mvp.id, player: `${r.player_id}:${r.team_id}` }));
  assert.ok(out.includes('already has this award'));
  out = await flash(await office(`/admin/awards/winners/${row.id}/delete`, { season_id: season.id }));
  assert.ok(out.includes('Most Valuable Player: winner removed') && !out.includes('The stats decide it again'));
  // an award the stats decide, named by the office, then given back to the stats
  const top = aw.types().find(x => x.auto === 'points');
  await office('/admin/awards/winners', { season_id: season.id, award_type_id: top.id, player: `${r.player_id}:${r.team_id}` });
  const named = db.get('SELECT id FROM awards WHERE season_id = ? AND award_type_id = ?', season.id, top.id);
  out = await flash(await office(`/admin/awards/winners/${named.id}/delete`, { season_id: season.id }));
  assert.ok(out.includes('Scoring Champion: winner removed. The stats decide it again'));
  // the award list
  out = await flash(await office('/admin/awards/types', { season_id: season.id, name: '', by: 'auto:wins', description: '' }));
  assert.ok(out.includes('Most Wins added'));
  const wins = aw.types().find(x => x.auto === 'wins');
  out = await flash(await office('/admin/awards/types', { season_id: season.id, name: 'Volunteer of the Year', by: 'person' }));
  assert.ok(out.includes('Volunteer of the Year added'));
  assert.equal(aw.types().find(x => x.name === 'Volunteer of the Year').winner, 'person');
  out = await flash(await office(`/admin/awards/types/${wins.id}`, { season_id: season.id, name: 'Goalie Wins Leader', description: '', sort_order: '1' }));
  assert.ok(out.includes('Goalie Wins Leader saved'));
  assert.deepEqual([aw.getType(wins.id).active, aw.getType(wins.id).sort_order], [0, 1], 'Given unticked: not given any more');
  out = await flash(await office(`/admin/awards/types/${wins.id}`, { season_id: season.id, action: 'delete' }));
  assert.ok(out.includes('Goalie Wins Leader deleted, with its winners') && !aw.getType(wins.id));
  out = await flash(await office('/admin/awards/types', { season_id: season.id, name: '' }));
  assert.ok(out.includes('Give the award a name'));
  // how career totals count
  out = await flash(await office('/admin/awards/records', { season_id: season.id }));
  assert.ok(out.includes('milestones are for players who joined after the first season'));
  assert.equal(getSettings().history_complete, '0');
  out = await flash(await office('/admin/awards/records', { season_id: season.id, history_complete: '1' }));
  assert.ok(out.includes('every player gets milestones'));
  assert.equal(getSettings().history_complete, '1');
});

test('a league that deletes every award gets none back', async () => {
  for (const t of aw.types({ retired: true })) aw.deleteType(t.id);
  assert.deepEqual(aw.types({ retired: true }), []);
  assert.deepEqual(aw.forSeason(prev.id), []);
  assert.ok((await html(`/awards?season=${prev.id}`)).includes('No awards for this season.'));
  assert.deepEqual(aw.forPlayer(db.get('SELECT player_id FROM roster LIMIT 1').player_id), []);
});

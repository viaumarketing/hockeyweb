'use strict';
// Clinched and eliminated (src/lib/clinch.js): every mark holds whatever happens in the games left
// (checked against every way they can end, on small random leagues), the marks agree with the
// playoff picture, follow the final standings once the season is over and the bracket once the
// playoffs start, and show on the standings, the API, team pages and the playoff picture. The
// office can turn them off and give the games per team.
require('./_env');
const test = require('node:test');
const assert = require('node:assert/strict');
const { insert, get, all, run, update } = require('../src/db');
const seed = require('../src/seed');
const fmt = require('../src/lib/format');
const st = require('../src/lib/stats');
const po = require('../src/lib/playoffs');
const clinch = require('../src/lib/clinch');
const { currentSeason, setSettings, getSettings } = require('../src/lib/settings');

seed.seedBlank({ adminPassword: 'test-password' });
const app = require('../server');

// ---------------------------------------------------------------------------
// The rules, on their own
// ---------------------------------------------------------------------------
test('limits: the lowest and highest a team can finish on what ranks the standings', () => {
  const s = { points_win: 2, points_otl: 1, points_sol: 1, points_tie: 1 };
  const r = { pts: 10, gp: 8, w: 5, rw: 3, row: 4, l: 2 };
  assert.deepEqual(clinch.limits('pts', r, 3, s), [10, 16]);
  assert.deepEqual(clinch.limits('pts', r, 3, { ...s, points_tie: 3 }), [10, 19], 'a tie worth more than a win counts');
  assert.deepEqual(clinch.limits('w', r, 3, s), [5, 8]);
  assert.deepEqual(clinch.limits('rw', r, 3, s), [3, 6]);
  assert.deepEqual(clinch.limits('row', r, 3, s), [4, 7]);
  assert.deepEqual(clinch.limits('l', r, 3, s), [-5, -2], 'fewest regulation losses');
  assert.deepEqual(clinch.limits('pct', r, 2, s), [500000, 700000], '10 of 20 points to 14 of 20');
  assert.deepEqual(clinch.limits('pct', { ...r, pts: 0, gp: 0 }, 0, s), [0, 0]);
  for (const k of ['diff', 'gf', 'ga', 'gp', 'h2h', 'h2hgd', 'pim']) assert.equal(clinch.limits(k, r, 3, s), null, k);
});

// a small random number generator, so a failure can be run again
function prng(seed) {
  return () => {
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
// how a game can end: home or away win in regulation, overtime or a shootout, a tie, or cancelled
const RESULTS = ['HR', 'HO', 'HS', 'AR', 'AO', 'AS', 'T', 'X'];
function play(r, res, s, home) {
  if (res === 'X') return;
  r.gp++;
  if (res === 'T') { r.pts += s.points_tie; return; }
  const won = (res[0] === 'H') === home, how = res[1];
  if (won) { r.w++; r.pts += s.points_win; if (how !== 'S') { r.row++; if (how === 'R') r.rw++; } }
  else if (how === 'R') r.l++;
  else r.pts += how === 'O' ? s.points_otl : s.points_sol;
}
// a team's value on what ranks the standings, as the standings compare it
const value = (key, r, s) => st.TIEBREAKERS.find(t => t.key === key).val({ ...r, pct: r.gp ? r.pts / (r.gp * (s.points_win || 1)) : 0 });

// who makes the playoffs when the standings finish in this order (best first), counted the long way
function makesIt(order, f, teams, hasConf) {
  const at = new Map(order.map((id, i) => [id, i]));
  const T = id => teams.get(id);
  const sameConf = (a, b) => !hasConf || T(a).conf === T(b).conf;
  const ahead = (id, same) => order.filter(o => o !== id && at.get(o) < at.get(id) && same(o, id)).length;
  const inn = new Set(order.filter(id => (
    f.qualify === 'league' ? ahead(id, () => true) < f.total
      : f.qualify === 'conference' ? ahead(id, sameConf) < f.per_group
        : ahead(id, (a, b) => T(a).div === T(b).div) < f.per_group)));
  if (f.qualify === 'wildcard') {
    const leaders = new Set(inn);
    for (const id of order) if (!leaders.has(id) && ahead(id, (o, x) => !leaders.has(o) && sameConf(o, x)) < f.wildcards) inn.add(id);
  }
  return inn;
}
// the final order with the teams level with t ahead of it (worst) or behind it (best); teams level
// with each other in a random order
function orderFor(t, v, ids, worst, R) {
  const o = [...ids];
  for (let i = o.length - 1; i > 0; i--) { const j = Math.floor(R() * (i + 1)); [o[i], o[j]] = [o[j], o[i]]; }
  return o.sort((a, b) => v.get(b) - v.get(a) || (a === t ? (worst ? 1 : -1) : b === t ? (worst ? -1 : 1) : 0));
}

function randomLeague(R) {
  const int = (lo, hi) => lo + Math.floor(R() * (hi - lo + 1));
  const pick = a => a[Math.floor(R() * a.length)];
  const n = int(3, 6), nDiv = int(1, Math.min(3, n)), hasConf = nDiv > 1 && R() < 0.5;
  const s = { points_win: pick([2, 2, 3]), points_otl: pick([1, 0]), points_sol: pick([1, 0]), points_tie: pick([1, 0, 3]) };
  const teams = new Map();
  for (let id = 1; id <= n; id++) teams.set(id, { div: `d${id % nDiv}`, conf: hasConf ? `c${(id % nDiv) % 2}` : '' });
  const ids = [...teams.keys()];
  const rec = new Map(ids.map(id => [id, { team: { id }, gp: 0, w: 0, l: 0, pts: 0, rw: 0, row: 0 }]));
  const pair = () => { const a = pick(ids); let b; do b = pick(ids); while (b === a); return [a, b]; };
  for (let g = int(0, 3 * n); g > 0; g--) {
    const [h, a] = pair(), res = pick(RESULTS.slice(0, 7));
    play(rec.get(h), res, s, true); play(rec.get(a), res, s, false);
  }
  const games = [];
  for (let g = int(0, 3); g > 0; g--) games.push(pair());
  const f = { qualify: pick(['division', 'conference', 'league', 'wildcard']), per_group: int(1, 2), total: int(1, n - 1), wildcards: int(1, 2) };
  return { n, nDiv, hasConf, s, teams, ids, rec, games, f, key: pick(['pts', 'pts', 'pct', 'w', 'rw', 'row', 'l']) };
}

test('decide: a mark holds in every way the games left can end (brute force)', () => {
  const R = prng(43);
  const seen = { x: 0, y: 0, z: 0, e: 0, exact: 0 };
  for (let league = 0; league < 400; league++) {
    const L = randomLeague(R);
    const left = new Map(L.ids.map(id => [id, 0]));
    for (const [h, a] of L.games) { left.set(h, left.get(h) + 1); left.set(a, left.get(a) + 1); }
    const info = new Map(L.ids.map(id => [id, { div: L.teams.get(id).div, conf: L.teams.get(id).conf }]));
    const marks = clinch.decide({ rows: L.ids.map(id => L.rec.get(id)), left, info, hasConf: L.hasConf, oneDivision: L.nDiv < 2, f: L.f, s: L.s, key: L.key, over: false, inPlayoffs: null });
    const where = `league ${league}: ${JSON.stringify({ f: L.f, key: L.key, s: L.s, games: L.games })}`;

    // the long way agrees with clinch.qualifiers on any order
    const shuffled = orderFor(0, new Map(L.ids.map(id => [id, 0])), L.ids, true, R);
    assert.deepEqual(clinch.qualifiers(shuffled, L.f, info, L.hasConf), makesIt(shuffled, L.f, L.teams, L.hasConf), where);

    const allIn = makesIt(L.ids, L.f, L.teams, L.hasConf).size >= L.n;
    for (const [t, m] of marks) {
      seen[m.mark]++;
      assert.ok(!(allIn && (m.mark === 'x' || m.mark === 'e')), `no x or e when every team makes it, ${where}`);
      assert.equal(m.title, m.mark === 'y' && L.nDiv < 2 ? clinch.FIRST : clinch.TITLES[m.mark]);
    }
    const first = (order, t, group) => order.find(id => group(id) === group(t)) === t;
    for (let o = 0; o < RESULTS.length ** L.games.length; o++) {
      const fin = new Map(L.ids.map(id => [id, { ...L.rec.get(id) }]));
      let k = o;
      for (const [h, a] of L.games) {
        const res = RESULTS[k % RESULTS.length]; k = Math.floor(k / RESULTS.length);
        play(fin.get(h), res, L.s, true); play(fin.get(a), res, L.s, false);
      }
      const v = new Map(L.ids.map(id => [id, value(L.key, fin.get(id), L.s)]));
      for (const [t, m] of marks) {
        if (m.mark === 'e') {
          assert.ok(!makesIt(orderFor(t, v, L.ids, false, R), L.f, L.teams, L.hasConf).has(t), `team ${t} marked out makes it, outcome ${o}, ${where}`);
          continue;
        }
        const worst = orderFor(t, v, L.ids, true, R);
        if (!allIn) assert.ok(makesIt(worst, L.f, L.teams, L.hasConf).has(t), `team ${t} marked ${m.mark} misses, outcome ${o}, ${where}`);
        if (m.mark === 'y') assert.ok(first(worst, t, id => L.teams.get(id).div), `team ${t} marked y isn't first, outcome ${o}, ${where}`);
        if (m.mark === 'z') assert.ok(L.hasConf && first(worst, t, id => L.teams.get(id).conf), `team ${t} marked z isn't first, outcome ${o}, ${where}`);
      }
    }

    // with no games left, nothing is left in doubt: every team that's sure gets its mark
    if (!L.games.length) {
      seen.exact++;
      const v = new Map(L.ids.map(id => [id, value(L.key, L.rec.get(id), L.s)]));
      for (const t of L.ids) {
        const worst = orderFor(t, v, L.ids, true, R);
        const isIn = makesIt(worst, L.f, L.teams, L.hasConf).has(t);
        const isOut = !makesIt(orderFor(t, v, L.ids, false, R), L.f, L.teams, L.hasConf).has(t);
        const sure = isIn || allIn;
        const want = sure && L.hasConf && first(worst, t, id => L.teams.get(id).conf) ? 'z'
          : sure && first(worst, t, id => L.teams.get(id).div) ? 'y' : isIn && !allIn ? 'x' : isOut && !allIn ? 'e' : null;
        assert.equal((marks.get(t) || {}).mark || null, want, `team ${t}, ${where}`);
      }
    }
  }
  // the random leagues gave every kind of mark plenty of times
  for (const k of ['x', 'y', 'z', 'e']) assert.ok(seen[k] >= 25, `${k}: ${seen[k]}`);
  assert.ok(seen.exact >= 25, `leagues with no games left: ${seen.exact}`);
});

test('decide: fewer than two teams, ranking by goal differential, and a season that is over', () => {
  const s = getSettings();
  const f = { qualify: 'league', per_group: 1, total: 1, wildcards: 0 };
  const row = (id, pts, gp) => ({ team: { id }, pts, gp, w: 0, rw: 0, row: 0, l: 0 });
  const info = new Map([[1, { div: 'a', conf: '' }], [2, { div: 'a', conf: '' }]]);
  const left = new Map([[1, 1], [2, 1]]);
  const base = { info, left, hasConf: false, oneDivision: true, f, s, key: 'pts', over: false, inPlayoffs: null };
  assert.equal(clinch.decide({ ...base, rows: [row(1, 9, 3)] }).size, 0, 'a league of one team has no race');
  const two = [row(1, 9, 3), row(2, 0, 3)];
  assert.deepEqual([...clinch.decide({ ...base, rows: two })].map(([id, m]) => [id, m.mark]), [[1, 'y'], [2, 'e']]);
  assert.equal(clinch.decide({ ...base, rows: two }).get(1).title, 'Clinched first place');
  assert.equal(clinch.decide({ ...base, rows: two, key: 'diff' }).size, 0, 'goal differential: not until the season is over');
  // over: the final standings (first in the division) and the teams in the playoffs decide
  const over = clinch.decide({ ...base, rows: two, key: 'diff', over: true, left: new Map(), info: new Map([[1, { div: 'a', conf: '', divFirst: false }], [2, { div: 'a', conf: '', divFirst: true }]]), inPlayoffs: new Set([2]) });
  assert.deepEqual([...over].map(([id, m]) => [id, m.mark]), [[1, 'e'], [2, 'y']]);
});

// ---------------------------------------------------------------------------
// A league: West (AAA, BBB, CCC) and East (DDD, EEE, FFF), two games left each
// ---------------------------------------------------------------------------
const season = currentSeason();
const today = fmt.todayISO(getSettings().timezone);
const day = n => fmt.addDays(today, n);
const west = get('SELECT id FROM divisions ORDER BY id LIMIT 1').id;
update('divisions', west, { name: 'West Division' });
const east = insert('divisions', { name: 'East Division', sort_order: 2 });
const T = {};
for (const [abbr, div] of [['AAA', west], ['BBB', west], ['CCC', west], ['DDD', east], ['EEE', east], ['FFF', east]]) {
  const id = insert('teams', { slug: abbr.toLowerCase(), city: `${abbr} City`, name: 'Club', abbr, division_id: div, primary_color: '#123456', secondary_color: '#ffffff', active: 1 });
  const p = insert('players', { first_name: abbr, last_name: 'Skater', position: 'C' });
  insert('roster', { season_id: season.id, team_id: id, player_id: p, number: '9', status: 'active' });
  T[abbr] = id;
}
let n = 0;
const result = (win, lose, type = 'REG') => insert('games', { season_id: season.id, date: day(-40 + n++ % 35), time: '19:00', home_team_id: T[win], away_team_id: T[lose], game_type: 'regular', status: 'final', home_score: 3, away_score: type === 'REG' ? 1 : 2, final_type: type });
// AAA 20 points, BBB 14, CCC 4 · DDD 10, EEE 9, FFF 8
for (const [w, losers] of Object.entries({
  AAA: ['DDD', 'EEE', 'FFF', 'DDD', 'EEE', 'FFF', 'CCC', 'CCC', 'BBB', 'BBB'],
  BBB: ['DDD', 'EEE', 'FFF', 'DDD', 'EEE', 'FFF', 'CCC'],
  CCC: ['DDD', 'EEE'],
  DDD: ['FFF', 'CCC', 'CCC', 'BBB'],
  EEE: ['FFF', 'CCC', 'BBB', 'DDD'],
  FFF: ['CCC', 'BBB', 'DDD', 'EEE'],
})) for (const l of losers) result(w, l);
result('DDD', 'EEE', 'OT');
const LEFT = [['AAA', 'BBB'], ['BBB', 'CCC'], ['CCC', 'AAA'], ['DDD', 'EEE'], ['EEE', 'FFF'], ['FFF', 'DDD']]
  .map(([h, a], i) => insert('games', { season_id: season.id, date: day(3 + i), time: '19:00', home_team_id: T[h], away_team_id: T[a], game_type: 'regular', status: 'scheduled' }));
po.saveFormat({ qualify: 'division', per_group: 2, bracket: 'division' });

const marksNow = () => Object.fromEntries(Object.entries(T).map(([abbr, id]) => [abbr, (clinch.marks(season.id).get(id) || {}).mark || null]));

test('the league: the marks from the games left', () => {
  const pts = Object.fromEntries(st.standings(season.id).rows.map(r => [r.team.abbr, r.pts]));
  assert.deepEqual(pts, { AAA: 20, BBB: 14, DDD: 10, EEE: 9, FFF: 8, CCC: 4 });
  const race = clinch.status(season.id);
  assert.deepEqual(Object.values(T).map(id => race.left.get(id)), [2, 2, 2, 2, 2, 2]);
  assert.equal(race.over, false);
  assert.equal(race.exact, true);
  // AAA can't be caught (BBB tops out at 18); BBB can't fall below 14 and CCC tops out at 8;
  // the East is open
  assert.deepEqual(marksNow(), { AAA: 'y', BBB: 'x', CCC: 'e', DDD: null, EEE: null, FFF: null });
  // a postponed game is still to be played; a cancelled one isn't
  run("UPDATE games SET status = 'postponed' WHERE id = ?", LEFT[0]);
  assert.equal(clinch.status(season.id).left.get(T.AAA), 2);
  run("UPDATE games SET status = 'cancelled' WHERE id = ?", LEFT[0]);
  assert.equal(clinch.status(season.id).left.get(T.AAA), 1);
  run("UPDATE games SET status = 'scheduled' WHERE id = ?", LEFT[0]);
  // playoff and exhibition games don't count
  const ex = insert('games', { season_id: season.id, date: day(9), time: '19:00', home_team_id: T.CCC, away_team_id: T.FFF, game_type: 'exhibition', status: 'scheduled' });
  assert.equal(clinch.status(season.id).left.get(T.CCC), 2);
  run('DELETE FROM games WHERE id = ?', ex);
  // ranked by points percentage or wins: the same marks here
  setSettings({ tiebreakers: 'pct,pts' });
  assert.deepEqual(marksNow(), { AAA: 'y', BBB: 'x', CCC: 'e', DDD: null, EEE: null, FFF: null });
  setSettings({ tiebreakers: 'w,pts' });
  assert.deepEqual(marksNow(), { AAA: 'y', BBB: 'x', CCC: 'e', DDD: null, EEE: null, FFF: null });
  // ranked by goal differential: not knowable until the games are played
  setSettings({ tiebreakers: 'diff,pts' });
  assert.deepEqual(marksNow(), { AAA: null, BBB: null, CCC: null, DDD: null, EEE: null, FFF: null });
  assert.equal(clinch.status(season.id).exact, false);
  setSettings({ tiebreakers: '' });
  // three a division: every team makes it, so no x or e, and AAA's first place stands
  po.saveFormat({ qualify: 'division', per_group: 3, bracket: 'division' });
  assert.deepEqual(marksNow(), { AAA: 'y', BBB: null, CCC: null, DDD: null, EEE: null, FFF: null });
  // the top 4 in the league: AAA and BBB are in, CCC can still reach 8 but four teams are already past it
  po.saveFormat({ qualify: 'league', total: 4, bracket: 'league' });
  assert.deepEqual(marksNow(), { AAA: 'y', BBB: 'x', CCC: 'e', DDD: null, EEE: null, FFF: null });
  po.saveFormat({ qualify: 'division', per_group: 2, bracket: 'division' });
});

test('clinch.qualifiers picks the same teams as the playoff picture', () => {
  const formats = [
    { qualify: 'division', per_group: 1 }, { qualify: 'division', per_group: 2 },
    { qualify: 'conference', per_group: 2 }, { qualify: 'conference', per_group: 4 },
    { qualify: 'league', total: 3 }, { qualify: 'league', total: 5 },
    { qualify: 'wildcard', per_group: 1, wildcards: 1 }, { qualify: 'wildcard', per_group: 1, wildcards: 2 },
  ];
  const check = label => {
    const sd = st.standings(season.id);
    const info = new Map();
    for (const d of sd.byDivision) for (const r of d.rows) info.set(r.team.id, { div: d.key });
    for (const c of sd.byConference) for (const r of c.rows) info.get(r.team.id).conf = c.key;
    for (const f0 of formats) {
      const f = po.normalize({ ...f0, bracket: 'league' });
      const mine = [...clinch.qualifiers(sd.rows.map(r => r.team.id), f, info, sd.hasConferences)].sort((a, b) => a - b);
      const theirs = po.plan(season.id, f).groups.flatMap(g => g.teams.map(t => t.team.id)).sort((a, b) => a - b);
      assert.deepEqual(mine, theirs, `${label}: ${JSON.stringify(f0)}`);
    }
  };
  check('no conferences');
  update('divisions', west, { conference: 'Western' });
  update('divisions', east, { conference: 'Eastern' });
  assert.ok(st.standings(season.id).hasConferences);
  check('two conferences');
  update('divisions', west, { conference: null });
  update('divisions', east, { conference: null });
});

// ---------------------------------------------------------------------------
// The site
// ---------------------------------------------------------------------------
let base, server, admin;
test.before(async () => {
  await new Promise(r => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
  admin = await login('admin@example.com', 'test-password');
});
test.after(() => server.close());

const request = (path, { cookie, headers, ...opt } = {}) => fetch(base + path, { redirect: 'manual', ...opt, headers: { Origin: base, ...(cookie ? { Cookie: cookie } : {}), ...(headers || {}) } });
const page = async (path, cookie) => { const r = await request(path, { cookie }); assert.equal(r.status, 200, path); return r.text(); };
const form = (path, body, cookie = admin) => request(path, { method: 'POST', cookie, headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString() });
async function login(email, password) {
  const r = await fetch(base + '/login', { method: 'POST', redirect: 'manual', headers: { Origin: base, 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ email, password }).toString() });
  return r.headers.getSetCookie().find(c => c.startsWith('hw_sid=')).split(';')[0];
}
const said = r => decodeURIComponent((r.headers.getSetCookie().find(c => c.startsWith('hw_flash=')) || 'hw_flash=').split(';')[0].slice(9)).slice(1);
// the mark after each team in a standings table: { AAA: 'y', ... } (null: none)
const tableMarks = html => Object.fromEntries(Object.keys(T).map(a => {
  const m = html.match(new RegExp(`class="abbr">${a}</span>(<span class="clinch clinch-(\\w)")?`));
  assert.ok(m, `${a} is in the table`);
  return [a, m[2] || null];
}));
const apiMarks = async (q = '') => {
  const j = await (await request(`/api/v1/standings${q}`)).json();
  return [Object.fromEntries(j.league.map(r => [r.team.abbr, r.clinch])), j.clinch_marks, j];
};
const rulesForm = extra => ({ points_win: '2', points_otl: '1', points_sol: '1', points_tie: '1', tb1: 'pts', tb2: 'gp', tb3: 'rw', tb4: 'row', tb5: 'w', tb6: 'diff', tb7: 'gf', clinch_marks: '1', games_per_team: '', ...extra });
const MARKS = { AAA: 'y', BBB: 'x', CCC: 'e', DDD: null, EEE: null, FFF: null };
const NONE = { AAA: null, BBB: null, CCC: null, DDD: null, EEE: null, FFF: null };

test('standings, API, team pages and the playoff picture show the marks', async () => {
  const html = await page('/standings');
  assert.deepEqual(tableMarks(html), MARKS);
  assert.match(html, /<span class="clinch clinch-y" title="Clinched first place in the division"><span aria-hidden="true">y<\/span><span class="sr-only">, clinched first place in the division<\/span><\/span>/);
  // one key, in the legend, for the marks shown
  assert.equal(html.split('class="clinch-key"').length, 2);
  const key = html.split('class="clinch-key"')[1].split('</p>')[0];
  assert.deepEqual([...key.matchAll(/clinch-(\w)" aria-hidden="true">\w<\/span> ([^<]+)<\/span>/g)].map(m => [m[1], m[2]]),
    [['y', 'Clinched first place in the division'], ['x', 'Clinched a playoff spot'], ['e', 'Eliminated from the playoffs']]);
  assert.deepEqual(tableMarks(await page('/standings?view=league')), MARKS);

  const [api, legend] = await apiMarks();
  assert.deepEqual(api, MARKS);
  assert.deepEqual(legend, { y: 'Clinched first place in the division', x: 'Clinched a playoff spot', e: 'Eliminated from the playoffs' });

  // team pages: first place and a playoff spot; an elimination isn't shown on the team's own page
  assert.match(await page('/teams/aaa'), /<div class="hero-clinch" title="Clinched first place in the division"><b>Clinched<\/b>First in West Division<\/div>/);
  assert.match(await page('/teams/bbb'), /<b>Clinched<\/b>Playoff spot<\/div>/);
  assert.ok(!(await page('/teams/ccc')).includes('hero-clinch'));
  assert.ok(!(await page('/teams/ddd')).includes('hero-clinch'));
  assert.match(await page('/sites/aaa/'), /<b>Clinched<\/b>First in West Division/);
  // the team site's standings: marks, and one key under all the divisions
  const ts = await page('/sites/bbb/standings');
  assert.deepEqual(tableMarks(ts), MARKS);
  assert.equal(ts.split('class="clinch-key"').length, 2);
  // the home page and an embedded standings widget
  assert.match(await page('/'), /class="abbr">AAA<\/span><span class="clinch clinch-y"/);
  const embed = await page('/embed/standings');
  assert.deepEqual(tableMarks(embed), MARKS);
  assert.ok(embed.includes('class="clinch-key"'));

  // the playoff picture: marks on the seeds, and an eliminated team isn't chasing a spot
  const pl = await page('/playoffs');
  assert.match(pl, />AAA<span class="clinch clinch-y"/);
  assert.match(pl, />BBB<span class="clinch clinch-x"/);
  assert.match(pl, />DDD<\/a>/, 'DDD is in today, not clinched');
  const chasing = pl.split('Chasing a spot')[1].split('</table>')[0];
  assert.ok(chasing.includes('FFF City Club'));
  assert.ok(!chasing.includes('CCC City Club'));
});

test('the office: turn the marks off, games per team, the preview', async () => {
  let html = await page('/admin/rules/standings', admin);
  assert.ok(html.includes('Clinched and eliminated'));
  assert.match(html, /name="clinch_marks" value="1" checked/);
  assert.match(html, /name="games_per_team" min="1" max="999" value=""/);
  assert.match(html, /<th title="Games left">Left<\/th>/);
  assert.match(html, />AAA<span class="clinch clinch-y"/);
  assert.ok(!html.includes('otherwise once the season is over'));

  // off: gone from the public site and the API; the office preview still shows them
  let r = await form('/admin/rules/standings', rulesForm({ clinch_marks: '' }));
  assert.equal(r.status, 302);
  assert.equal(getSettings().clinch_marks, '0');
  html = await page('/standings');
  assert.deepEqual(tableMarks(html), NONE);
  assert.ok(!html.includes('class="clinch-key"'));
  let [api, legend] = await apiMarks();
  assert.deepEqual(api, NONE);
  assert.deepEqual(legend, {});
  assert.ok(!(await page('/teams/aaa')).includes('hero-clinch'));
  assert.ok((await page('/playoffs')).split('Chasing a spot')[1].includes('CCC City Club'));
  html = await page('/admin/rules/standings', admin);
  assert.match(html, /name="clinch_marks" value="1" >/);
  assert.match(html, />AAA<span class="clinch clinch-y"/);

  // on, with 20 games per team: plenty left to play, so nothing is decided
  r = await form('/admin/rules/standings', rulesForm({ games_per_team: '20' }));
  assert.equal(r.status, 302);
  assert.equal(get('SELECT games_per_team FROM seasons WHERE id = ?', season.id).games_per_team, 20);
  assert.deepEqual(clinch.status(season.id).left.get(T.AAA), 10, 'AAA has played 10');
  assert.deepEqual(tableMarks(await page('/standings')), NONE);
  html = await page('/admin/rules/standings', admin);
  assert.match(html, /name="games_per_team" min="1" max="999" value="20"/);
  // the preview's games left: 20 less the games played
  const leftCol = Object.fromEntries(Object.keys(T).map(a => [a, Number((html.match(new RegExp(`alt="">${a}</span></td>\\s*<td>\\d+</td><td class="muted">(\\d+)</td>`)) || [])[1])]));
  assert.deepEqual(leftCol, { AAA: 10, BBB: 8, CCC: 11, DDD: 8, EEE: 9, FFF: 10 });
  // not a number: refused, nothing saved
  r = await form('/admin/rules/standings', rulesForm({ games_per_team: 'ten', clinch_marks: '' }));
  assert.equal(said(r), 'Games per team: a whole number, or leave it empty');
  assert.equal(get('SELECT games_per_team FROM seasons WHERE id = ?', season.id).games_per_team, 20);
  assert.equal(getSettings().clinch_marks, '1');
  // fewer than are on the schedule: the schedule counts
  await form('/admin/rules/standings', rulesForm({ games_per_team: '5' }));
  assert.deepEqual(tableMarks(await page('/standings')), MARKS);
  // empty: back to the schedule alone
  await form('/admin/rules/standings', rulesForm({ games_per_team: '' }));
  assert.equal(get('SELECT games_per_team FROM seasons WHERE id = ?', season.id).games_per_team, null);
  assert.deepEqual((await apiMarks())[0], MARKS);

  // ranked by goal differential: the office says marks wait for the end of the season
  await form('/admin/rules/standings', rulesForm({ tb1: 'diff', tb2: 'pts', tb3: '', tb4: '', tb5: '', tb6: '', tb7: '' }));
  assert.ok((await page('/admin/rules/standings', admin)).includes('otherwise once the season is over'));
  assert.deepEqual(tableMarks(await page('/standings')), NONE);
  await form('/admin/rules/standings', rulesForm());
  assert.deepEqual(getSettings().tiebreakers, 'pts,gp,rw,row,w,diff,gf');
  assert.deepEqual(tableMarks(await page('/standings')), MARKS);
});

test('season over: the final standings decide; then the teams in the bracket', async () => {
  // the last games: AAA, BBB and CCC win one each in the West; DDD, EEE and FFF in the East
  const finish = (id, home) => run("UPDATE games SET status = 'final', home_score = ?, away_score = ?, final_type = 'REG' WHERE id = ?", home ? 4 : 1, home ? 1 : 4, id);
  LEFT.forEach(id => finish(id, true));
  const race = clinch.status(season.id);
  assert.equal(race.over, true);
  const pts = Object.fromEntries(st.standings(season.id).rows.map(r => [r.team.abbr, r.pts]));
  assert.deepEqual(pts, { AAA: 22, BBB: 16, DDD: 12, EEE: 11, FFF: 10, CCC: 6 });
  const FINAL = { AAA: 'y', BBB: 'x', CCC: 'e', DDD: 'y', EEE: 'x', FFF: 'e' };
  assert.deepEqual(tableMarks(await page('/standings')), FINAL);
  assert.match(await page('/teams/ddd'), /<b>Clinched<\/b>First in East Division/);

  // ranked by goal differential: known now that the season is over
  setSettings({ tiebreakers: 'diff,pts' });
  const plan = new Set(po.plan(season.id).groups.flatMap(g => g.teams.map(t => t.team.abbr)));
  const sd = st.standings(season.id);
  const firsts = new Set(sd.byDivision.map(d => d.rows[0].team.abbr));
  assert.deepEqual(marksNow(), Object.fromEntries(Object.keys(T).map(a => [a, firsts.has(a) ? 'y' : plan.has(a) ? 'x' : 'e'])));
  setSettings({ tiebreakers: '' });

  // one division: first place is just first place
  update('teams', T.DDD, { division_id: west }); update('teams', T.EEE, { division_id: west }); update('teams', T.FFF, { division_id: west });
  assert.deepEqual(marksNow(), { AAA: 'y', BBB: 'x', CCC: 'e', DDD: 'e', EEE: 'e', FFF: 'e' });
  assert.equal(clinch.marks(season.id).get(T.AAA).title, 'Clinched first place');
  assert.match(await page('/teams/aaa'), /<div class="hero-clinch" title="Clinched first place"><b>Clinched<\/b>First place<\/div>/);
  update('teams', T.DDD, { division_id: east }); update('teams', T.EEE, { division_id: east }); update('teams', T.FFF, { division_id: east });

  // conferences: first in the conference is z
  update('divisions', west, { conference: 'Western' });
  update('divisions', east, { conference: 'Eastern' });
  assert.deepEqual(marksNow(), { AAA: 'z', BBB: 'x', CCC: 'e', DDD: 'z', EEE: 'x', FFF: 'e' });
  assert.match(await page('/teams/aaa'), /<b>Clinched<\/b>First in Western<\/div>/);
  update('divisions', west, { conference: null });
  update('divisions', east, { conference: null });

  // the league starts the playoffs with CCC in BBB's place: the bracket decides from now on
  po.start(season.id, { schedule: false, overrides: { '0:2': T.CCC } });
  assert.deepEqual(marksNow(), { AAA: 'y', BBB: 'e', CCC: 'x', DDD: 'y', EEE: 'x', FFF: 'e' });
  assert.deepEqual((await apiMarks())[0], { AAA: 'y', BBB: 'e', CCC: 'x', DDD: 'y', EEE: 'x', FFF: 'e' });
  // a format where every team gets in (next season's, say) doesn't change who was in this bracket
  po.saveFormat({ qualify: 'division', per_group: 3, bracket: 'division' });
  assert.deepEqual(marksNow(), { AAA: 'y', BBB: 'e', CCC: 'x', DDD: 'y', EEE: 'x', FFF: 'e' });
  // a bracket with every team in it: first places only
  const inAll = all('SELECT team_id FROM playoff_teams WHERE season_id = ?', season.id).map(x => x.team_id);
  const missing = Object.values(T).filter(id => !inAll.includes(id));
  const one = get('SELECT * FROM playoff_teams WHERE season_id = ? LIMIT 1', season.id);
  for (const id of missing) insert('playoff_teams', { ...one, team_id: id });
  assert.deepEqual(marksNow(), { AAA: 'y', BBB: null, CCC: null, DDD: 'y', EEE: null, FFF: null });
  run(`DELETE FROM playoff_teams WHERE team_id IN (${missing.join(',')})`);
  po.saveFormat({ qualify: 'division', per_group: 2, bracket: 'division' });

  // a new season: nothing decided yet; last season keeps its marks
  run('UPDATE seasons SET is_current = 0');
  const next = insert('seasons', { name: 'Next', start_date: day(30), end_date: day(200), is_current: 1 });
  assert.deepEqual(tableMarks(await page('/standings')), NONE);
  assert.deepEqual((await apiMarks(`?season=${next}`))[0], NONE);
  assert.deepEqual(tableMarks(await page(`/standings?season=${season.id}`)), { AAA: 'y', BBB: 'e', CCC: 'x', DDD: 'y', EEE: 'x', FFF: 'e' });
  assert.equal(clinch.marks(next).size, 0);
  assert.equal(clinch.status(next).over, false, 'no games played is not over');
  assert.equal(all('SELECT 1 FROM games WHERE season_id = ?', next).length, 0);
});

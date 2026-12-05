'use strict';
require('./_env');
const test = require('node:test');
const assert = require('node:assert/strict');
const app = require('../server');

let base, server, cookie = '';
test.before(async () => {
  await new Promise(r => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

const req = (path, opt = {}) => fetch(base + path, { redirect: 'manual', ...opt, headers: { Cookie: cookie, Origin: base, ...(opt.headers || {}) } });

test('public league pages render', async () => {
  const live = await (await req('/api/v1/scoreboard')).json();
  const gid = live.games[0].id;
  const teams = await (await req('/api/v1/teams')).json();
  const t = teams[0].slug;
  for (const p of ['/', '/scores', '/schedule', '/standings', '/standings?view=league', '/stats', '/stats?tab=goalies', '/stats?tab=teams',
    '/teams', `/teams/${t}`, `/games/${gid}`, `/games/${gid}?fragment=1`, '/playoffs', '/playoffs?season=1', '/news', '/about', '/search?q=a',
    '/schedule.ics', `/teams/${t}/schedule.ics`, '/schedule?format=csv', '/logo/league.svg', `/logo/${t}.svg`]) {
    const r = await req(p);
    assert.equal(r.status, 200, p);
  }
  assert.equal((await req('/no-such-page')).status, 404);
});

test('team websites and widgets render', async () => {
  const teams = await (await req('/api/v1/teams')).json();
  const t = teams[1].slug;
  for (const p of ['', '/schedule', '/roster', '/stats', '/standings', '/news', '/about']) {
    const r = await req(`/sites/${t}${p}`);
    assert.equal(r.status, 200, `/sites/${t}${p}`);
  }
  for (const p of ['/embed/scoreboard', '/embed/standings', `/embed/schedule?team=${t}`, '/embed/leaders', '/embed/news']) {
    assert.equal((await req(p)).status, 200, p);
  }
});

test('JSON API', async () => {
  const st = await (await req('/api/v1/standings')).json();
  assert.ok(st.league.length >= 12);
  assert.ok(st.league[0].pts >= st.league[st.league.length - 1].pts);
  const sched = await (await req('/api/v1/schedule?status=final')).json();
  assert.ok(sched.length > 50);
  const game = await (await req(`/api/v1/games/${sched[0].id}`)).json();
  assert.equal(game.status, 'final');
  assert.ok(Array.isArray(game.goals));
  const prevPo = await (await req('/api/v1/playoffs?season=1')).json();
  assert.equal(prevPo.started, true);
  assert.ok(prevPo.champion && prevPo.champion.abbr, 'last season has a champion');
  assert.equal(prevPo.rounds.length, 3);
  const curPo = await (await req('/api/v1/playoffs')).json();
  assert.equal(curPo.started, false);
  assert.equal(curPo.first_round.length, 4, 'top 4 in each of the two divisions');
  const r = await req('/api/v1/teams');
  assert.equal(r.headers.get('access-control-allow-origin'), '*');
});

test('admin requires login and enforces roles', async () => {
  const r = await req('/admin');
  assert.equal(r.status, 302);
  const login = await req('/login', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'email=manager@example.com&password=team123' });
  assert.equal(login.status, 302);
  cookie = login.headers.get('set-cookie').split(';')[0];
  assert.equal((await req('/admin')).status, 200);
  assert.equal((await req('/admin/users')).status, 403);
  assert.equal((await req('/admin/settings')).status, 403);
  assert.equal((await req('/admin/rules/standings')).status, 403);
  assert.equal((await req('/admin/playoffs')).status, 403);
  // a team manager enters their own team's home dates, and only theirs
  assert.equal((await req('/admin/schedule/generate')).status, 403);
  assert.equal((await req('/admin/schedule/home-dates')).status, 200);
  const db = require('../src/db');
  const me = db.get("SELECT team_id FROM users WHERE email = 'manager@example.com'").team_id;
  const other = db.get('SELECT id FROM teams WHERE id != ? LIMIT 1', me).id;
  const before = db.get('SELECT COUNT(*) AS n FROM home_dates WHERE team_id = ?', other).n;
  const add = await req(`/admin/schedule/home-dates/add?team=${other}`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'how=list&dates=2031-01-03%0A2031-01-10&time=19%3A30' });
  assert.equal(add.status, 302);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM home_dates WHERE team_id = ?', other).n, before);
  assert.equal(db.get("SELECT COUNT(*) AS n FROM home_dates WHERE team_id = ? AND date LIKE '2031-%'", me).n, 2);
  const mine = db.get("SELECT id FROM home_dates WHERE team_id = ? AND date = '2031-01-03'", me).id;
  const theirs = db.get('SELECT id FROM home_dates WHERE team_id = ? LIMIT 1', other);
  if (theirs) {
    await req(`/admin/schedule/home-dates/${theirs.id}/delete`, { method: 'POST' });
    assert.ok(db.get('SELECT 1 FROM home_dates WHERE id = ?', theirs.id), "a manager can't delete another team's date");
  }
  await req(`/admin/schedule/home-dates/${mine}/delete`, { method: 'POST' });
  await req(`/admin/schedule/home-dates/clear`, { method: 'POST' });
  assert.equal(db.get("SELECT COUNT(*) AS n FROM home_dates WHERE team_id = ? AND date LIKE '2031-%'", me).n, 0);
});

test('admin pages render for a league admin, and scoring works through the console API', async () => {
  const login = await req('/login', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'email=admin@example.com&password=admin123' });
  cookie = login.headers.get('set-cookie').split(';')[0];
  for (const p of ['/admin', '/admin/settings', '/admin/league', '/admin/teams', '/admin/teams/1', '/admin/teams/1/roster', '/admin/players',
    '/admin/schedule', '/admin/schedule/generate', '/admin/news', '/admin/news/new', '/admin/sponsors', '/admin/users', '/admin/account', '/admin/widgets',
    '/admin/playoffs', '/admin/playoffs?season=1', '/admin/rules/standings', '/admin/rules/penalties',
    '/admin/schedule/home-dates', '/admin/schedule/home-dates?team=1', '/admin/schedule/home-dates.csv']) {
    assert.equal((await req(p)).status, 200, p);
  }
  const sched = await (await req('/api/v1/schedule?status=scheduled')).json();
  const g = sched[0];
  assert.equal((await req(`/admin/games/${g.id}/live`)).status, 200);
  const post = (p, body) => req(`/admin/api/games/${g.id}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body) }).then(r => r.json());
  let { state } = await post('/start', {});
  assert.equal(state.game.status, 'live');
  const scorer = state.home.roster.find(p => p.pos !== 'G');
  ({ state } = await post('/events', { type: 'goal', team_id: state.home.id, period: 1, elapsed: 61, player_id: scorer.id, strength: 'EV' }));
  assert.equal(state.game.home_score, 1);
  ({ state } = await post('/final', { final_type: 'REG' }));
  assert.equal(state.game.status, 'final');
  const pub = await (await req(`/api/v1/games/${g.id}`)).json();
  assert.equal(pub.home.score, 1);
  assert.equal(pub.status, 'final');
});

test('cross-site form posts are rejected', async () => {
  const r = await req('/admin/settings', { method: 'POST', headers: { Origin: 'https://evil.example', 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'league_name=x' });
  assert.equal(r.status, 403);
});

test('round names left at their default follow a new playoff format', async () => {
  const po = require('../src/lib/playoffs');
  const before = po.getFormat();
  const names = async () => [...(await (await req('/admin/playoffs')).text()).matchAll(/name="round_\d+_name" value="([^"]*)"/g)].map(m => m[1]);
  const start = await names();
  assert.deepEqual(start, ['Division Semifinals', 'Division Finals', 'League Final']);
  // switch to a league-wide top 8 and rename only the last round
  const body = new URLSearchParams({ qualify: 'league', total: '8', bracket: 'league', home: '2-2-1-1-1' });
  start.forEach((n, i) => { body.append(`round_${i}_name`, i === 2 ? 'Championship' : n); body.append(`round_${i}_best_of`, '7'); });
  const r = await req('/admin/playoffs/format', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body.toString() });
  assert.equal(r.status, 302);
  assert.deepEqual(await names(), ['Quarterfinals', 'Semifinals', 'Championship']);
  po.saveFormat(before);
});

test('the schedule generator previews games on the home dates and creates exactly those', async () => {
  const db = require('../src/db');
  const form = extra => {
    const p = new URLSearchParams({ source: 'home_dates', m_mode: 'all', m_all: '4', m_div: '4', m_other: '2', game_type: 'regular', replace: '1', seed: '77', preview: '1', ...extra });
    for (const t of db.all('SELECT id FROM teams WHERE active = 1')) p.append('teams', String(t.id));
    return p;
  };
  const post = body => req('/admin/schedule/generate', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body.toString() });
  const html = await (await post(form())).text();
  assert.match(html, /New games/);
  assert.match(html, /Games between teams/);
  const created = Number(html.match(/Create (\d+) games/)[1]);
  assert.ok(created > 0);
  const val = name => html.match(new RegExp(`name="${name}" value="([^"]*)"`))[1].replace(/&#34;/g, '"').replace(/&quot;/g, '"');
  const plan = JSON.parse(val('plan'));
  assert.equal(plan.length, created);
  // changed settings: no games are created, a new preview is shown
  const changed = await post(form({ seed: '78', commit: '1', sig: val('sig'), plan: val('plan') }));
  assert.equal(changed.status, 200);
  assert.match(await changed.text(), /settings changed after the preview/);
  const played = db.get("SELECT COUNT(*) AS n FROM games WHERE season_id = (SELECT id FROM seasons WHERE is_current = 1) AND game_type = 'regular' AND NOT (status = 'scheduled' AND id NOT IN (SELECT DISTINCT game_id FROM game_events))").n;
  const r = await post(form({ commit: '1', sig: val('sig'), plan: val('plan') }));
  assert.equal(r.status, 302);
  const after = db.all("SELECT * FROM games WHERE season_id = (SELECT id FROM seasons WHERE is_current = 1) AND game_type = 'regular' AND status = 'scheduled' AND id NOT IN (SELECT DISTINCT game_id FROM game_events) ORDER BY date, home_team_id");
  assert.equal(after.length, created);
  assert.equal(db.get("SELECT COUNT(*) AS n FROM games WHERE season_id = (SELECT id FROM seasons WHERE is_current = 1) AND game_type = 'regular'").n, played + created);
  // every new game is on one of the home team's dates
  for (const g of after) assert.ok(db.get('SELECT 1 FROM home_dates WHERE team_id = ? AND date = ?', g.home_team_id, g.date), `${g.date} is a home date`);
});

test('game nights warn when a new game lands on a day a team already plays', async () => {
  const db = require('../src/db');
  const season = db.get('SELECT * FROM seasons WHERE is_current = 1');
  const p = new URLSearchParams({ source: 'nights', m_mode: 'all', m_all: '2', game_type: 'regular', replace: '1', seed: '5', preview: '1',
    start_date: season.start_date, end_date: season.end_date, t5: '19:30', t6: '19:00', t0: '14:00' });
  for (const d of ['5', '6', '0']) p.append('days', d);
  for (const t of db.all('SELECT id FROM teams WHERE active = 1')) p.append('teams', String(t.id));
  const html = await (await req('/admin/schedule/generate', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: p.toString() })).text();
  assert.match(html, /Needs attention/);
  assert.match(html, /already has a game on the schedule/);
  assert.match(html, /the last game that stays/);
});

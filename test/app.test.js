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
});

test('admin pages render for a league admin, and scoring works through the console API', async () => {
  const login = await req('/login', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'email=admin@example.com&password=admin123' });
  cookie = login.headers.get('set-cookie').split(';')[0];
  for (const p of ['/admin', '/admin/settings', '/admin/league', '/admin/teams', '/admin/teams/1', '/admin/teams/1/roster', '/admin/players',
    '/admin/schedule', '/admin/schedule/generate', '/admin/news', '/admin/news/new', '/admin/sponsors', '/admin/users', '/admin/account', '/admin/widgets',
    '/admin/playoffs', '/admin/playoffs?season=1', '/admin/rules/standings', '/admin/rules/penalties']) {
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

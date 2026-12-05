'use strict';
// Speed and scale: compressed pages, fonts served by the site itself, stats kept per season while
// games are scored, the live box score built once per change, and limits on live connections.
require('./_env');
process.env.LIVE_MAX_CLIENTS = '3';
process.env.DEMO_SPEED = '120';   // the demo simulator's breaks between periods last under a second
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const zlib = require('node:zlib');
const app = require('../server');
const db = require('../src/db');
const st = require('../src/lib/stats');
const live = require('../src/lib/live');
const fmt = require('../src/lib/format');

let base, server, admin;
test.before(async () => {
  await new Promise(r => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
  const r = await fetch(base + '/login', { method: 'POST', redirect: 'manual', headers: { Origin: base, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'email=admin@example.com&password=admin123' });
  admin = r.headers.getSetCookie().find(c => c.startsWith('hw_sid=')).split(';')[0];
});
test.after(() => { server.closeAllConnections(); server.close(); });

// a response exactly as it was sent (fetch would decompress it), which must end soon
function raw(p, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.get(base + p, { headers }, r => {
      const chunks = [];
      r.on('data', c => chunks.push(c));
      r.on('end', () => resolve({ status: r.statusCode, headers: r.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.setTimeout(3000, () => { req.destroy(); reject(new Error(`${p} did not finish`)); });
  });
}
// the start of a live stream, which stays open until close()
function stream(headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.get(base + '/api/live', { headers }, r => {
      r.once('data', c => { req.setTimeout(0); resolve({ headers: r.headers, first: String(c), close: () => req.destroy() }); });
    });
    req.on('error', reject);
    req.setTimeout(3000, () => { req.destroy(); reject(new Error('the live stream sent nothing')); });
  });
}
// live connections close a moment after the browser goes
async function settled(n = 0) {
  for (let i = 0; i < 100 && live.clientCount() !== n; i++) await new Promise(r => setTimeout(r, 10));
  assert.equal(live.clientCount(), n);
}
async function consoleCall(gid, p, body) {
  const r = await fetch(`${base}/admin/api/games/${gid}${p}`, {
    method: body ? 'POST' : 'GET',
    headers: { Cookie: admin, Origin: base, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  assert.equal(r.status, 200, `${p}: ${r.status}`);
  return (await r.json()).state;
}
const seasons = () => ({ cur: db.get('SELECT id FROM seasons WHERE is_current = 1').id, past: db.get('SELECT id FROM seasons WHERE is_current = 0').id });

test('pages and styles are sent compressed; live updates are not', async () => {
  assert.equal(app.get('view cache'), true, 'templates are compiled once');
  const plain = await raw('/schedule');
  assert.equal(plain.headers['content-encoding'], undefined);
  for (const enc of ['gzip', 'br']) {
    const r = await raw('/schedule', { 'Accept-Encoding': enc });
    assert.equal(r.headers['content-encoding'], enc);
    const html = String(enc === 'gzip' ? zlib.gunzipSync(r.body) : zlib.brotliDecompressSync(r.body));
    assert.match(html, /<\/html>\s*$/);
    assert.ok(r.body.length * 5 < plain.body.length, `${enc}: ${r.body.length} of ${plain.body.length} bytes`);
  }
  assert.equal((await raw('/static/css/site.css', { 'Accept-Encoding': 'gzip' })).headers['content-encoding'], 'gzip');
  assert.equal((await raw('/api/v1/standings', { 'Accept-Encoding': 'gzip' })).headers['content-encoding'], 'gzip');
  // fonts are compressed already
  assert.equal((await raw('/static/fonts/inter-latin-wght-normal.woff2?v=1', { 'Accept-Encoding': 'gzip' })).headers['content-encoding'], undefined);
  // live updates go out the moment they happen, uncompressed
  const s = await stream({ 'Accept-Encoding': 'gzip, br' });
  assert.equal(s.headers['content-encoding'], undefined);
  assert.match(s.headers['content-type'], /^text\/event-stream/);
  assert.equal(s.first, 'retry: 3000\n\n');
  s.close();
  await settled();
});

test('fonts come from the site itself, and every kind of page asks for them early', async () => {
  const css = fs.readFileSync(path.join(__dirname, '../public/css/site.css'), 'utf8');
  const files = [...css.matchAll(/url\(\.\.\/fonts\/([^)?]+)\?v=1\)/g)].map(m => m[1]);
  assert.equal(files.length, 12);
  for (const f of files) assert.ok(fs.existsSync(path.join(__dirname, '../public/fonts', f)), f);
  for (const f of ['OFL-barlow.txt', 'OFL-inter.txt']) assert.match(fs.readFileSync(path.join(__dirname, '../public/fonts', f), 'utf8'), /SIL Open Font License/);
  const team = db.get('SELECT slug FROM teams WHERE active = 1 LIMIT 1');
  for (const p of ['/', '/login', `/sites/${team.slug}`, '/embed/scoreboard']) {
    const html = await (await fetch(base + p)).text();
    assert.ok(!/fonts\.(googleapis|gstatic)\.com/.test(html), `${p}: no outside fonts`);
    const preloads = [...html.matchAll(/<link rel="preload" href="([^"]+)" as="font" type="font\/woff2" crossorigin>/g)].map(m => m[1]);
    assert.equal(preloads.length, 3, p);
    // the same address as the style sheet's, or the browser would download the font twice
    for (const u of preloads) assert.ok(files.some(f => u === `/static/fonts/${f}?v=1`), u);
  }
  const r = await fetch(`${base}/static/fonts/${files[0]}?v=1`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'font/woff2');
  assert.match(r.headers.get('cache-control'), /immutable/);
});

test("scoring a game leaves the other season's stats cached, and this season's until it is final", async () => {
  const { cur, past } = seasons();
  const pastStandings = st.standings(past), pastSkaters = st.skaterStats(past), pastData = st.seasonData(past);
  const g = db.get("SELECT id, home_team_id FROM games WHERE season_id = ? AND status = 'scheduled' ORDER BY date, id LIMIT 1", cur);
  const curStandings = st.standings(cur), curSkaters = st.skaterStats(cur), curLeaders = st.leaders(cur), curAp = st.apGameCounts(cur);
  const gp = () => st.standings(cur).rows.find(r => r.team.id === g.home_team_id).gp;
  const gpBefore = gp();
  let state = await consoleCall(g.id, '/start', {});
  const scorer = state.home.roster.find(p => p.pos !== 'G');
  const goalsBefore = (curSkaters.find(r => r.player.id === scorer.id) || { g: 0 }).g;
  await consoleCall(g.id, '/events', { type: 'goal', team_id: state.home.id, period: 1, elapsed: 75, player_id: scorer.id, strength: 'EV' });
  await consoleCall(g.id, '/shots', { team_id: state.home.id, period: 1, delta: 1 });
  // while the game is being played, the standings and stats (final games only) are not worked out again
  assert.equal(st.standings(cur), curStandings);
  assert.equal(st.skaterStats(cur), curSkaters);
  assert.equal(st.leaders(cur), curLeaders);
  // what counts games being played is
  assert.notEqual(st.apGameCounts(cur), curAp);
  await consoleCall(g.id, '/final', { final_type: 'REG' });
  // the final result counts at once
  assert.equal(st.skaterStats(cur).find(r => r.player.id === scorer.id).g, goalsBefore + 1);
  assert.equal(gp(), gpBefore + 1);
  // and reopening takes it back out
  await consoleCall(g.id, '/reopen', {});
  assert.equal(gp(), gpBefore);
  await consoleCall(g.id, '/final', { final_type: 'REG' });
  assert.equal(gp(), gpBefore + 1);
  // last season's were never worked out again
  assert.equal(st.standings(past), pastStandings);
  assert.equal(st.skaterStats(past), pastSkaters);
  assert.equal(st.seasonData(past), pastData);

  // and the other way: the office fixing a final game from last season leaves this season's alone
  const curNow = st.standings(cur);
  const old = db.get("SELECT id FROM games WHERE season_id = ? AND status = 'final' LIMIT 1", past);
  state = await consoleCall(old.id, '/meta', { officials: 'Referee Lee' });
  assert.equal(state.game.officials, 'Referee Lee');
  assert.equal(st.standings(cur), curNow);
  assert.notEqual(st.standings(past), pastStandings);

  // a change that isn't a game's (a team renamed) counts for every season
  const pastNow = st.standings(past);
  db.run('UPDATE teams SET name = name WHERE id = (SELECT MIN(id) FROM teams)');
  assert.notEqual(st.standings(cur), curNow);
  assert.notEqual(st.standings(past), pastNow);
});

test('changes count for every season unless clearly made to one', () => {
  const { cur, past } = seasons();
  const touch = () => db.run('UPDATE games SET notes = notes WHERE id = (SELECT MIN(id) FROM games)');
  let before = st.standings(past);
  db.inSeason(cur, touch);
  assert.equal(st.standings(past), before, 'a change to this season');
  db.inSeason(past, () => db.inSeason(cur, touch));
  assert.notEqual(st.standings(past), before, 'one season inside another counts for all');
  for (const id of [null, undefined, 'x', 0, -1, 1.5]) {
    before = st.standings(past);
    db.inSeason(id, touch);
    assert.notEqual(st.standings(past), before, `season ${id}`);
  }
  // an error inside doesn't leave later changes marked as the season's
  assert.throws(() => db.inSeason(cur, () => { throw new Error('boom'); }), /boom/);
  before = st.standings(past);
  touch();
  assert.notEqual(st.standings(past), before);
  // a change to a game still being played leaves the season's standings; any other change to it doesn't
  let curBefore = st.standings(cur);
  db.inSeason(cur, touch, () => true);
  assert.equal(st.standings(cur), curBefore);
  db.inSeason(cur, touch, () => false);
  assert.notEqual(st.standings(cur), curBefore);
  curBefore = st.standings(cur);
  db.inSeason(cur, touch);
  assert.notEqual(st.standings(cur), curBefore, 'not said: changed');
  // a transaction undone inside a season still counts as a change to it
  curBefore = st.standings(cur);
  assert.throws(() => db.inSeason(cur, () => db.tx(() => { touch(); throw new Error('undo'); }), () => true), /undo/);
  assert.notEqual(st.standings(cur), curBefore);
  // nothing written, nothing changed (even after a change to a game being played)
  db.inSeason(cur, touch, () => true);
  curBefore = st.standings(cur);
  db.inSeason(cur, () => db.get('SELECT 1'));
  assert.equal(st.standings(cur), curBefore);
});

test('the stats cache lets the results used longest ago go first', () => {
  let n = 0;
  const keep = () => st.memo('test:keep', () => ++n);
  keep();
  for (let i = 0; i < 1500; i++) {
    st.memo(`test:filler:${i}`, () => i);
    if (i % 100 === 0) keep();
  }
  assert.equal(keep(), 1, 'a result in use stays');
  let m = 0;
  st.memo('test:filler:0', () => ++m);
  assert.equal(m, 1, 'an old one went');
});

test('the live box score is built once per change and shared', async () => {
  const g = db.get("SELECT * FROM games WHERE status = 'final' LIMIT 1");
  const box = async (prefix = '') => {
    const r = await fetch(`${base}${prefix}/games/${g.id}?fragment=1`);
    assert.equal(r.status, 200);
    return r.text();
  };
  db.run('UPDATE games SET officials = ? WHERE id = ?', 'Referee One', g.id);
  assert.ok((await box()).includes('Referee One'));
  // saved without the cache knowing (as between two fans' requests): the same box score is sent
  db.db.prepare('UPDATE games SET officials = ? WHERE id = ?').run('Referee Two', g.id);
  assert.ok((await box()).includes('Referee One'));
  db.bump();
  assert.ok((await box()).includes('Referee Two'));
  // a team site's copy links within the team site
  const t = db.get('SELECT slug FROM teams WHERE id = ?', g.home_team_id);
  const ts = await box(`/sites/${t.slug}`);
  assert.ok(ts.includes(`href="/sites/${t.slug}/players/`));
  assert.ok((await box()).includes('href="/players/'));
  assert.equal((await fetch(`${base}/games/99999999?fragment=1`)).status, 404);
});

test('live connections: a limit for visitors, none for the signed-in, and stalled ones let go', async () => {
  await settled();
  // a browser that stopped reading (it lost its signal) is dropped instead of piling up updates
  const req = { user: null, on() {} };
  const res = { writableLength: 0, sent: [], destroyed: false, writeHead() {}, write(d) { this.sent.push(d); return true; }, end() {}, destroy() { this.destroyed = true; } };
  live.subscribe(req, res, new Set(), new Set());
  const g = db.get("SELECT id FROM games WHERE status = 'final' LIMIT 1");
  live.publish(g.id);
  assert.equal(res.sent.length, 2);
  res.writableLength = 300 * 1024;
  live.publish(g.id);
  assert.equal(res.sent.length, 2);
  assert.ok(res.destroyed);
  assert.equal(live.clientCount(), 0);

  // LIVE_MAX_CLIENTS is 3 here
  const open = [await stream(), await stream(), await stream()];
  for (const s of open) assert.equal(s.first, 'retry: 3000\n\n');
  await settled(3);
  // the next visitor gets the page without live updates, and their browser asks again in 30 seconds
  const full = await raw('/api/live');
  assert.equal(full.status, 200);
  assert.equal(String(full.body), 'retry: 30000\n\n');
  assert.equal(live.clientCount(), 3);
  // a scorekeeper always gets through
  const sk = await stream({ Cookie: admin });
  assert.equal(sk.first, 'retry: 3000\n\n');
  await settled(4);
  for (const s of [...open, sk]) s.close();
  await settled();
  // room again
  const again = await stream();
  assert.equal(again.first, 'retry: 3000\n\n');
  again.close();
  await settled();
});

test("the demo simulator caches like a scorekeeper: this season's standings change when its game is final", async () => {
  const sim = require('../src/lib/simulator');
  const { cur } = seasons();
  const tz = require('../src/lib/settings').getSettings().timezone;
  const today = fmt.todayISO(tz), now = fmt.nowMinutes(tz);
  const g = db.get("SELECT id, home_team_id FROM games WHERE season_id = ? AND status = 'scheduled' AND game_type = 'regular' ORDER BY date, id LIMIT 1", cur);
  // only this game is played: the demo's own live games, and today's others, are moved out of the way
  db.run("UPDATE games SET status = 'postponed' WHERE status = 'live'");
  db.run('UPDATE games SET time = NULL WHERE date = ? AND id != ?', today, g.id);
  const start = Math.max(0, now - 1);
  db.run('UPDATE games SET date = ?, time = ? WHERE id = ?', today, `${String(Math.floor(start / 60)).padStart(2, '0')}:${String(start % 60).padStart(2, '0')}`, g.id);
  const gp = () => st.standings(cur).rows.find(r => r.team.id === g.home_team_id).gp;
  const gp0 = gp(), before = st.standings(cur);
  sim.step();
  assert.equal(db.get('SELECT status FROM games WHERE id = ?', g.id).status, 'live');
  assert.equal(st.standings(cur), before, 'starting and playing the game leaves the standings');
  // the third period is over with the home team ahead: after the break, the game is final
  db.run('UPDATE games SET period = 3, intermission = 1, clock_running = 0, clock_remaining = 0, home_score = home_score + 5 WHERE id = ?', g.id);
  assert.equal(gp(), gp0);
  sim.step();
  assert.equal(gp(), gp0);
  await new Promise(r => setTimeout(r, 900));
  sim.step();
  assert.equal(db.get('SELECT status FROM games WHERE id = ?', g.id).status, 'final');
  assert.equal(gp(), gp0 + 1);
});

'use strict';
// Game recaps: when a game goes final, the site writes a news story about it from the game sheet (a draft
// for the league office, or published right away), keeps it right while nobody edits it, and leaves it
// alone once someone does.
delete process.env.ANTHROPIC_API_KEY;   // the site writes them here (claude.test.js has Claude)
require('./_env');
const test = require('node:test');
const assert = require('node:assert/strict');
const app = require('../server');
const db = require('../src/db');
const fmt = require('../src/lib/format');
const games = require('../src/lib/games');
const recap = require('../src/lib/recap');
const share = require('../src/lib/share');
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

let addr = 20;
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
const office = (path, body) => form(path, body, { cookie: cookies.admin });
const apos = "(?:'|&#39;)";   // an apostrophe, as the pages write it

// ---------- games to play ----------
const season = currentSeason();
const used = new Set();
// a game still to be played, from the end of the season (nothing else in these tests is near it)
function fresh() {
  const g = db.get(`SELECT * FROM games WHERE season_id = ? AND status = 'scheduled' AND game_type = 'regular' AND id NOT IN (${[0, ...used].join(',')})
    ORDER BY date DESC, id DESC LIMIT 1`, season.id);
  used.add(g.id);
  return g;
}
const skaters = tid => db.all(`SELECT r.player_id AS id, p.first_name || ' ' || p.last_name AS name FROM roster r JOIN players p ON p.id = r.player_id
  WHERE r.season_id = ? AND r.team_id = ? AND r.status NOT IN ('released', 'traded') AND p.position != 'G' ORDER BY r.player_id`, season.id, tid);
// plays a game through the scorekeeper's steps: goals as [side, scorer, assist] (indexes into the team's skaters)
function play(g, goals, finalType = 'REG') {
  const S = { home: skaters(g.home_team_id), away: skaters(g.away_team_id) };
  games.startGame(g.id);
  goals.forEach(([side, i, a], k) => {
    games.addEvent(g.id, {
      type: 'goal', team_id: side === 'home' ? g.home_team_id : g.away_team_id, period: 1 + Math.floor(k / 2), elapsed: 300 + 400 * (k % 2),
      player_id: S[side][i].id, assist1_id: a == null ? null : S[side][a].id, strength: 'EV',
    });
  });
  games.finalize(g.id, finalType);
  return S;
}
const row = gid => db.get('SELECT * FROM recaps WHERE game_id = ?', gid);
const story = gid => db.get('SELECT n.* FROM news n JOIN recaps r ON r.news_id = n.id WHERE r.game_id = ?', gid);
const gone = id => !db.get('SELECT 1 AS x FROM news WHERE id = ?', id);

// ---------- the facts of a made-up game, for the site's own sentences ----------
const team = (id, city, name, abbr) => ({ id, city, name, abbr });
const HAL = team(1, 'Halifax', 'Hawks', 'HAL'), MON = team(2, 'Moncton', 'Lightning', 'MON');
let pid = 100;
const pl = name => ({ id: ++pid, name, last: name.split(' ').pop() });
const P = { clarke: pl('Aiden Clarke'), morrow: pl('Ben Morrow'), ortiz: pl('Sam Ortiz'), petit: pl('Leo Petit'), weber: pl('Jonas Weber'), duval: pl('Max Duval') };
// a goal: the side, the period, the time into it, the scorer, the assists, and anything else
function goal(side, period, time, scorer, a1 = null, a2 = null, more = {}) {
  const [m, s] = time.split(':').map(Number);
  return { side, period, elapsed: m * 60 + s, time, strength: 'EV', en: false, scorer, a1, a2, n: null, n1: null, n2: null, gwg: false, ...more };
}
function facts(over) {
  const f = {
    id: 7, type: 'regular', final: 'REG', date: '2026-11-14', time: '19:00', recent: true, venue: 'Harbour Arena', attendance: 1850,
    home: HAL, away: MON, score: null, shots: { home: 0, away: 0 }, pp: { home: 0, away: 0 }, periodLen: 1200,
    goals: [], goalies: [], stars: [],
    records: { home: { w: 6, l: 3, otl: 1, sol: 0, t: 0 }, away: { w: 4, l: 5, otl: 0, sol: 1, t: 0 } }, points: { otl: 1, sol: 1 },
    series: null, next: { home: null, away: null }, league: 'MHL', ...over,
  };
  const s = { home: 0, away: 0 };
  for (const x of f.goals) { s[x.side]++; x.after = { ...s }; }
  if (!f.score) f.score = s;
  return f;
}
const goalie = (side, player, sa, ga, decision, so = false) => ({ side, player, sa, ga, sv: sa - ga, decision, so });
// a story about players never says he or she
const PRONOUNS = /\b(he|she|him|her|his|hers|himself|herself)\b/i;

test('the demo league has recaps of its latest games, published the night of each game', () => {
  const rows = db.all('SELECT r.game_id, r.writer, n.published, n.published_at, n.image_url, g.date FROM recaps r JOIN news n ON n.id = r.news_id JOIN games g ON g.id = r.game_id');
  assert.equal(rows.length, 10);
  const now = fmt.nowLocal(getSettings().timezone);
  for (const r of rows) {
    assert.equal(r.published, 1);
    assert.equal(r.writer, 'template');
    assert.ok(r.published_at <= now && r.published_at.slice(0, 10) >= r.date, `dated after the game, not in the future: ${r.published_at}`);
    assert.equal(r.image_url, share.url(r.game_id), 'the score image goes with the story');
  }
  assert.deepEqual(recap.config(), { mode: 'publish', writer: 'template' });
});

test("the site's own recap: the headline, the summary, the story and the scoring", () => {
  const { clarke, morrow, ortiz, petit, duval } = P;
  const f = facts({
    goals: [
      goal('home', 1, '5:12', clarke, morrow), goal('away', 1, '11:40', petit, null, null, { strength: 'PP' }),
      goal('home', 2, '3:05', clarke, morrow), goal('home', 2, '14:22', morrow, clarke, null, { gwg: true }),
      goal('away', 3, '8:00', petit), goal('home', 3, '19:10', clarke, null, null, { en: true }),
    ],
    goalies: [goalie('home', ortiz, 24, 2, 'W'), goalie('away', duval, 29, 3, 'L')],
    shots: { home: 30, away: 24 }, pp: { home: 3, away: 2 },
    stars: [{ rank: 1, player: clarke, side: 'home', g: 3, a: 1 }, { rank: 2, player: petit, side: 'away', g: 2, a: 0 }, { rank: 3, player: ortiz, side: 'home', g: 0, a: 0 }],
    next: { home: { date: '2026-11-20', time: '19:30', home: false, opp: team(3, 'Saint John', 'Sea Dogs', 'SJ') }, away: null },
  });
  const w = recap.write(f);
  assert.equal(w.title, "Clarke's hat trick leads Hawks past Lightning");
  assert.equal(w.summary, 'Final: Moncton 2, Halifax 4. Clarke has a hat trick, Morrow has a goal and two assists.');
  const para = w.story.split('\n\n');
  assert.equal(para[0], 'The Halifax Hawks defeated the Moncton Lightning 4-2 at home Saturday night. Aiden Clarke had a hat trick, and Ben Morrow had a goal and two assists.');
  assert.equal(para[1], 'Clarke opened the scoring 5:12 into the first period. The teams were tied 1-1 after the first period, and the Hawks led 3-1 after two. '
    + "Morrow's goal 14:22 into the second period stood as the winner. Clarke sealed it with an empty-net goal with 50 seconds left in the third period.");
  assert.equal(para[2], 'Sam Ortiz made 22 saves for the Hawks. Max Duval stopped 26 of 29 shots for the Lightning. The Hawks outshot the Lightning 30-24. '
    + 'On the power play, the Hawks went 0-for-3 and the Lightning went 1-for-2.');
  assert.equal(para[3], 'The win moved the Hawks to 6-3-1-0. The Lightning fell to 4-5-0-1.');
  // the part that stays the site's own whoever writes the story
  assert.ok(w.body.startsWith(w.story + '\n\n'));
  assert.ok(w.body.endsWith(w.tail));
  assert.match(w.tail, /^\*\*Three stars\*\*\n\n1\. Aiden Clarke, Halifax \(three goals and an assist\)\n2\. Leo Petit, Moncton \(two goals\)\n3\. Sam Ortiz, Halifax \(22 saves\)/);
  assert.match(w.tail, /\*\*Up next:\*\* Hawks: [^\n]+, 7:30 PM, at Saint John/);
  assert.match(w.tail, /## Scoring\n\n\*\*First period\*\*\n\n- HAL: Aiden Clarke, from Ben Morrow, 5:12\n- MON: Leo Petit, unassisted, 11:40 \(PP\)/);
  assert.match(w.tail, /- HAL: Aiden Clarke, unassisted, 19:10 \(EN\)/);
  assert.match(w.tail, /Venue: Harbour Arena · Attendance: 1,850\n\n\[Box score, penalties and game sheet\]\(\/games\/7\)$/);
  assert.doesNotMatch(w.body, PRONOUNS);
});

test('overtime, shootouts, shutouts, ties and playoff series each read right', () => {
  const { clarke, morrow, ortiz, petit, weber, duval } = P;
  // an overtime winner, for a team named in the singular (the Lightning wins)
  const ot = recap.write(facts({
    final: 'OT',
    goals: [goal('home', 1, '4:00', clarke), goal('away', 2, '6:30', petit), goal('home', 3, '2:15', morrow), goal('away', 3, '18:41', weber), goal('away', 4, '2:13', petit)],
  }));
  assert.equal(ot.title, "Petit's overtime goal lifts Lightning past Hawks");
  assert.equal(ot.summary, 'Final/OT: Moncton 3, Halifax 2. Petit wins it 2:13 into overtime.');
  assert.match(ot.story, /^Leo Petit scored 2:13 into overtime to give the Moncton Lightning a 3-2 win over the Halifax Hawks Saturday night\./);
  assert.match(ot.story, /Jonas Weber tied it 2-2 with 1:19 left in the third period to force overtime\./);
  assert.match(ot.story, /The win moved the Lightning to 4-5-0-1\. The Hawks earned a point and moved to 6-3-1-0\./);
  assert.match(ot.tail, /\*\*Overtime\*\*\n\n- MON: Leo Petit, unassisted, 2:13/);

  const shutout = recap.write(facts({
    goals: [goal('away', 1, '9:00', petit), goal('away', 2, '4:00', weber), goal('away', 3, '16:00', petit)],
    goalies: [goalie('away', duval, 31, 0, 'W', true), goalie('home', ortiz, 20, 3, 'L')], shots: { home: 31, away: 20 },
  }));
  assert.equal(shutout.title, 'Duval blanks Hawks as Lightning wins 3-0');
  assert.equal(shutout.summary, 'Final: Moncton 3, Halifax 0. Duval makes 31 saves for the shutout, Petit scores twice.');
  assert.match(shutout.story, /^Max Duval made 31 saves for the shutout as the Moncton Lightning blanked the Halifax Hawks 3-0 on the road Saturday night\. Leo Petit scored twice for the Lightning\./);
  assert.doesNotMatch(shutout.story, /Duval made 31 saves for the Lightning/, 'the saves are told once');

  const so = recap.write(facts({ final: 'SO', goals: [goal('home', 1, '3:00', clarke), goal('away', 2, '7:00', petit)], score: { home: 2, away: 1 } }));
  assert.equal(so.title, 'Hawks win shootout over Lightning, 2-1');
  assert.match(so.story, /^The Halifax Hawks beat the Moncton Lightning 2-1 in a shootout at home Saturday night\./);
  assert.match(so.story, /The Lightning earned a point and moved to 4-5-0-1\./);
  assert.match(so.tail, /\*\*Shootout\*\*\n\nHalifax won the shootout\./);

  const tie = recap.write(facts({ goals: [goal('home', 1, '3:00', clarke), goal('away', 2, '7:00', petit)] }));
  assert.equal(tie.title, 'Lightning and Hawks tie 1-1');
  assert.match(tie.story, /^The Moncton Lightning and the Halifax Hawks played to a 1-1 tie Saturday night\./);

  const clinch = recap.write(facts({
    type: 'playoff', records: null, recent: false, series: { bestOf: 7, need: 4, round: 'Final', home: 4, away: 2 },
    goals: [goal('home', 1, '2:00', clarke), goal('home', 2, '5:00', morrow, null, null, { gwg: true }), goal('away', 2, '9:00', petit), goal('home', 3, '11:00', clarke)],
  }));
  assert.equal(clinch.title, 'Hawks eliminate Lightning, win series 4-2');
  assert.match(clinch.summary, /Hawks win the series 4-2\.$/);
  assert.match(clinch.story, /^Aiden Clarke scored twice as the Halifax Hawks defeated the Moncton Lightning 3-1 at home on Nov\. 14\./, 'an older game gets its date');
  assert.match(clinch.story, /Morrow's goal 5:00 into the second period stood as the winner\./);
  assert.match(clinch.story, /The win gave the Hawks the best-of-seven Final series, 4-2\./);
  const lead = recap.write(facts({ type: 'playoff', records: null, series: { bestOf: 7, need: 4, round: '', home: 1, away: 2 }, goals: [goal('home', 1, '2:00', clarke)] }));
  assert.equal(lead.title, 'Hawks edge Lightning 1-0');
  assert.match(lead.summary, /Lightning leads the series 2-1\.$/);
  assert.match(lead.story, /The win cut the Lightning's lead in the best-of-seven series to 2-1\./);

  for (const w of [ot, shutout, so, tie, clinch, lead]) assert.doesNotMatch(w.body, PRONOUNS);
});

test('players and teams with the same names are told apart; a score without its goals has no scoring list', () => {
  const aiden = pl('Aiden Smith'), jordan = pl('Jordan Smith');
  const w = recap.write(facts({
    away: team(2, 'Halifax', 'Wolves', 'HWO'),
    goals: [goal('home', 1, '6:00', aiden), goal('away', 2, '8:00', jordan), goal('home', 3, '12:00', aiden, null, null, { gwg: true })],
  }));
  assert.equal(w.title, 'Aiden Smith scores twice as Hawks beat Wolves 2-1');
  assert.match(w.summary, /^Final: Wolves 1, Hawks 2\./, 'two teams from one city go by their names');
  assert.match(w.story, /Aiden Smith opened the scoring/);
  assert.doesNotMatch(w.story, /(?<!Aiden |Jordan )Smith/, 'never just "Smith"');

  const quick = recap.write(facts({ score: { home: 5, away: 2 } }));
  assert.equal(quick.title.replace(/ (beat|top|down)s? /, ' X '), 'Hawks X Lightning 5-2');
  assert.doesNotMatch(quick.tail, /Scoring|No scoring/);
  assert.match(quick.tail, /\[Box score, penalties and game sheet\]\(\/games\/7\)$/);
  const nil = recap.write(facts({ final: 'SO', score: { home: 1, away: 0 } }));
  assert.match(nil.tail, /\*\*Third period\*\*\n\nNo scoring\.\n\n\*\*Shootout\*\*/, 'a scoreless game decided in a shootout lists its periods');
});

test('career milestones get a sentence each, three players at most; the story has the big nights already', () => {
  const { clarke, morrow, ortiz, petit, weber, duval } = P;
  const m = (side, player, stat, n, kind = 'career') => ({ side, player, kind, stat, n, label: '', period: 1, time: '5:00' });
  const w = recap.write(facts({
    goals: [goal('home', 1, '5:00', clarke, morrow), goal('home', 2, '6:00', clarke, null, null, { gwg: true }), goal('home', 3, '7:00', clarke), goal('away', 3, '9:00', petit)],
    goalies: [goalie('home', duval, 30, 1, 'W'), goalie('away', weber, 25, 3, 'L')],
    milestones: [
      m('home', clarke, 'goals', 25), m('home', clarke, 'points', 50), m('home', morrow, 'points', 1), m('home', clarke, 'goals', 3, 'night'),
      m('away', petit, 'goals', 1), m('home', duval, 'wins', 1), m('home', ortiz, 'gp', 100),
    ],
  }));
  const para = w.story.split('\n\n').find(x => /career/.test(x));
  assert.match(para, /^Clarke reached 25 career goals and 50 career points\. (Ben )?Morrow earned a first career point\. (Leo )?Petit scored a first career goal\.$/);
  assert.doesNotMatch(w.story, /Duval earned|Ortiz/, 'three players at most');
  assert.ok(w.story.indexOf(para) < w.story.indexOf('The win moved'), 'before where it leaves the teams');
  assert.doesNotMatch(w.story, PRONOUNS);
  const po = recap.write(facts({
    type: 'playoff', records: null, series: { bestOf: 7, need: 4, round: '', home: 2, away: 1 },
    goals: [goal('home', 1, '5:00', clarke, morrow)], goalies: [goalie('home', duval, 20, 0, 'W', true)],
    milestones: [m('home', clarke, 'goals', 10), m('home', morrow, 'assists', 50), m('home', duval, 'gp', 50), m('home', duval, 'shutouts', 1)],
  }));
  assert.match(po.story, /Clarke reached 10 career playoff goals\. (Ben )?Morrow reached 50 career playoff assists\. Duval played a 50th career playoff game and posted a first playoff shutout\./);
  assert.match(recap.write(facts({ goals: [goal('home', 1, '5:00', clarke)], milestones: [m('home', clarke, 'shutouts', 5)] })).story, /Clarke reached five career shutouts\./, 'small numbers in words');
  assert.doesNotMatch(recap.write(facts({ goals: [goal('home', 1, '5:00', clarke)] })).story, /career/);
});

let g1;   // the game the next tests follow
test('a game that goes final gets a recap: a draft the league office publishes', async () => {
  setSettings({ recaps: 'draft', recap_writer: 'template' });
  g1 = fresh();
  play(g1, [['home', 0, 1], ['away', 0], ['home', 1, 0]]);
  assert.equal(row(g1.id), undefined, 'written a few seconds after the game ends (the scorekeeper is still picking the stars)');
  await recap.settled();
  const r = row(g1.id), n = story(g1.id);
  assert.ok(r && n, 'written');
  assert.equal(n.published, 0);
  assert.equal(r.writer, 'template');
  assert.equal(n.image_url, share.url(g1.id));
  assert.equal(n.team_id, null);
  assert.equal(recap.waiting(), 1);
  // the office hears about it; a team manager doesn't
  assert.match(await page('/admin'), /1 game recap is waiting for you to publish/);
  assert.doesNotMatch(await page('/admin', 'team'), /waiting for you to publish/);
  assert.match(await page('/admin/news?show=recaps'), new RegExp(`/admin/games/${g1.id}#recap`));
  assert.match(await page(`/admin/games/${g1.id}`), /id="recap"[\s\S]*Written by the site from the game sheet/);
  // not on the site until it is published, except to the office
  assert.equal((await request(`/news/${n.slug}`)).status, 404);
  assert.match(await page(`/news/${n.slug}`), /Draft: only people who can edit this story see it/);
  assert.doesNotMatch(await html(`/games/${g1.id}`), /Read the recap/);

  assert.match(await flash(await office(`/admin/games/${g1.id}/recap`, { action: 'publish' })), /Recap published/);
  assert.equal(story(g1.id).published, 1);
  assert.equal(recap.waiting(), 0);
  const a = await html(`/news/${n.slug}`);
  assert.match(a, /Game Recap/);
  assert.match(a, new RegExp(`href="/games/${g1.id}"[^>]*>Box score`));
  assert.match(a, new RegExp(`<meta property="og:image" content="[^"]*/games/${g1.id}/share\\.png\\?v=`));
  assert.match(await html(`/games/${g1.id}`), new RegExp(`href="/news/${n.slug}">Read the recap`));
});

test('the recap follows the game sheet until someone edits it', async () => {
  const before = story(g1.id);
  const star = skaters(g1.away_team_id)[3];
  games.setMeta(g1.id, { star1_id: star.id });
  await recap.settled();
  const after = story(g1.id);
  assert.equal(after.id, before.id);
  assert.match(after.body, new RegExp(`\\*\\*Three stars\\*\\*\\n\\n1\\. ${star.name}`));
  assert.equal(after.published, 1, 'still published');

  // saved unchanged from the office (the browser sends \r\n line ends): still the site's
  const fields = n => ({ title: n.title, summary: n.summary, body: n.body.replace(/\n/g, '\r\n'), publish: '1', published_at: n.published_at.slice(0, 16).replace(' ', 'T') });
  assert.match(await flash(await office(`/admin/news/${after.id}`, fields(after))), /Story saved/);
  assert.equal(recap.info(g1.id).edited, false);
  // edited: the office's now
  await office(`/admin/news/${after.id}`, { ...fields(after), title: 'Our own headline' });
  assert.deepEqual([recap.info(g1.id).edited, recap.info(g1.id).behind], [true, false]);
  games.setMeta(g1.id, { attendance: 4321 });
  await recap.settled();
  assert.equal(story(g1.id).title, 'Our own headline');
  assert.doesNotMatch(story(g1.id).body, /4,321/);
  assert.equal(recap.info(g1.id).behind, true);
  assert.match(await page(`/admin/games/${g1.id}`), /Edited in the office[\s\S]*The game sheet has changed since it was written/);

  // written again from the game sheet when the office asks
  assert.match(await flash(await office(`/admin/games/${g1.id}/recap`, { action: 'write' })), /Recap written again from the game sheet/);
  const again = story(g1.id);
  assert.notEqual(again.title, 'Our own headline');
  assert.match(again.body, /Attendance: 4,321/);
  assert.equal(recap.info(g1.id).edited, false);
});

test('a recap the office deletes is not written again unless the office asks', async () => {
  const n = story(g1.id);
  assert.match(await flash(await office(`/admin/news/${n.id}`, { action: 'delete' })), /Story deleted/);
  assert.equal(row(g1.id).news_id, null, 'the game remembers');
  games.setMeta(g1.id, { attendance: 1500 });
  await recap.settled();
  assert.equal(story(g1.id), undefined);
  assert.match(await page(`/admin/games/${g1.id}`), /The recap of this game was deleted/);
  assert.match(await flash(await office(`/admin/games/${g1.id}/recap`, { action: 'write' })), /Recap written\. It is a draft: publish it when it is ready/);
  assert.equal(story(g1.id).published, 0);
});

test('published right away: on the news page, its Game recaps tab, the teams’ news and the home page', async () => {
  setSettings({ recaps: 'publish' });
  const g = fresh();
  play(g, [['away', 0], ['away', 1, 0], ['home', 2]]);
  await recap.settled();
  const n = story(g.id);
  assert.equal(n.published, 1);
  assert.ok(n.published_at <= fmt.nowLocal(getSettings().timezone));
  const link = `/news/${n.slug}"`;
  const slugOf = id => db.get('SELECT slug FROM teams WHERE id = ?', id).slug;
  const other = db.get('SELECT slug FROM teams WHERE id NOT IN (?, ?) ORDER BY id LIMIT 1', g.home_team_id, g.away_team_id).slug;
  assert.ok((await html('/news')).includes(link));
  const recaps = await html('/news?kind=recaps');
  assert.ok(recaps.includes(link));
  assert.match(recaps, /<h1[^>]*>Game Recaps/);
  assert.match(recaps, /aria-current="page"[^>]*>Game recaps|Game recaps<\/a>/);
  assert.ok(!(await html('/news?kind=stories')).includes(link), 'the Stories tab leaves recaps out');
  assert.ok((await html(`/news?team=${slugOf(g.home_team_id)}`)).includes(link), "in each team's news");
  assert.ok((await html(`/sites/${slugOf(g.away_team_id)}`)).includes(link), "on the team's own site");
  assert.ok(!(await html(`/sites/${other}`)).includes(link), "not in another team's league news");
  assert.ok((await html('/')).includes(link), 'on the home page');
});

test('with recaps off, the office writes one when it wants one', async () => {
  setSettings({ recaps: 'off' });
  const g = fresh();
  games.quickResult(g.id, { home_score: 2, away_score: 5 });
  await recap.settled();
  assert.equal(row(g.id), undefined);
  assert.match(await page(`/admin/games/${g.id}`), /This game has no recap yet/);
  assert.match(await flash(await office(`/admin/games/${g.id}/recap`, { action: 'write' })), /Recap written\. It is a draft/);
  const n = story(g.id);
  assert.match(n.summary, /^Final: .+ 5, .+ 2\./);
  assert.doesNotMatch(n.body, /No scoring/, 'a score typed in has no goals to list');
  // only a final game has one
  const h = fresh();
  assert.match(await flash(await office(`/admin/games/${h.id}/recap`, { action: 'write' })), /A recap is written once the game is final/);
  assert.equal(row(h.id), undefined);
});

test('a game that was not played after all loses its recap, unless the story was edited', async () => {
  setSettings({ recaps: 'publish' });
  const g = fresh();
  games.quickResult(g.id, { home_score: 3, away_score: 1 });
  await recap.settled();
  const n = story(g.id);
  assert.ok(n);
  games.setStatus(g.id, 'postponed');
  await recap.settled();
  assert.equal(row(g.id), undefined);
  assert.ok(gone(n.id));

  // opened again to fix the sheet: the story waits for the game to be final again
  const h = fresh();
  play(h, [['home', 0], ['home', 1]]);
  await recap.settled();
  games.reopen(h.id);
  await recap.settled();
  assert.ok(story(h.id));
  assert.match(await page(`/admin/games/${h.id}`), new RegExp(`The game isn${apos}t final any more`));
  games.finalize(h.id, 'REG');
  await recap.settled();
  assert.ok(story(h.id));

  // an edited story stays
  const k = fresh();
  games.quickResult(k.id, { home_score: 4, away_score: 0 });
  await recap.settled();
  db.run('UPDATE news SET title = ? WHERE id = ?', 'Written by hand', story(k.id).id);
  games.setStatus(k.id, 'cancelled');
  await recap.settled();
  assert.equal(story(k.id).title, 'Written by hand');

  // a deleted game takes the site's story with it
  const m = fresh();
  games.quickResult(m.id, { home_score: 1, away_score: 2, final_type: 'OT' });
  await recap.settled();
  const sn = story(m.id);
  assert.match(sn.summary, /^Final\/OT: /);
  assert.match(await flash(await office(`/admin/games/${m.id}`, { action: 'delete' })), /Game deleted/);
  assert.ok(gone(sn.id));
});

test('only the league office handles recaps; Claude without a key leaves the writing to the site', async () => {
  for (const who of ['team', 'scorer']) {
    assert.equal((await form(`/admin/games/${g1.id}/recap`, { action: 'write' }, { cookie: cookies[who] })).status, 403, who);
    assert.equal((await form(`/admin/games/${g1.id}/recap`, { action: 'publish' }, { cookie: cookies[who] })).status, 403, who);
    assert.equal((await form('/admin/news/recaps', { recaps: 'off' }, { cookie: cookies[who] })).status, 403, who);
  }
  assert.equal(story(g1.id).published, 0, 'nothing changed');
  assert.equal(recap.config().mode, 'publish');

  const f = await flash(await office('/admin/news/recaps', { recaps: 'draft', recap_writer: 'claude' }));
  assert.match(f, /Claude needs an Anthropic API key: add it as the ANTHROPIC_API_KEY variable on the server\. Until then the site writes the recaps itself\./);
  assert.deepEqual(recap.config(), { mode: 'draft', writer: 'claude' });
  assert.match(await page('/admin/news'), /No key is set yet, so the site writes them/);
  const g = fresh();
  play(g, [['away', 0], ['home', 0], ['away', 1]]);
  await recap.settled();
  assert.deepEqual([row(g.id).writer, row(g.id).note], ['template', 'there is no Anthropic API key']);
  assert.match(await page(`/admin/games/${g.id}`), new RegExp(`Claude couldn${apos}t write it \\(there is no Anthropic API key\\), so the site did`));
  // a mode the office didn't offer is a draft
  await office('/admin/news/recaps', { recaps: 'everything', recap_writer: 'template' });
  assert.deepEqual(recap.config(), { mode: 'draft', writer: 'template' });
});

test('recaps of games already played, written at once (the demo league gets them this way)', () => {
  setSettings({ recaps: 'publish' });
  const latest = () => db.all(`SELECT g.id, g.date FROM games g WHERE g.status = 'final' AND NOT EXISTS (SELECT 1 FROM recaps r WHERE r.game_id = g.id)
    ORDER BY g.date DESC, g.time DESC, g.id DESC LIMIT 2`);
  const want = latest();
  assert.equal(recap.backfill({ limit: 2, published: false }), 2);
  const now = fmt.nowLocal(getSettings().timezone);
  for (const g of want) {
    const n = story(g.id);
    assert.equal(n.published, 0, 'drafts, as asked, whatever the league setting');
    assert.equal(row(g.id).writer, 'template');
    assert.ok(n.published_at.slice(0, 10) >= g.date && n.published_at <= now, `dated the night of the game: ${n.published_at}`);
  }
  assert.notDeepEqual(latest().map(g => g.id), want.map(g => g.id));
  assert.equal(recap.backfill({ limit: 0 }), 0);
});

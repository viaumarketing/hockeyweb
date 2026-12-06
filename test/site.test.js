'use strict';
// The public site: search, sharing and search-engine files, the season archive, roster moves on the
// Transactions page, game-day links, printing, calendar feeds, and the office's spreadsheet tools.
require('./_env');
const test = require('node:test');
const assert = require('node:assert/strict');
const app = require('../server');
const db = require('../src/db');
const fmt = require('../src/lib/format');

let base, server, admin, manager;
test.before(async () => {
  await new Promise(r => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
  admin = await login('admin@example.com', 'admin123');
  manager = await login('manager@example.com', 'team123');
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
const season = () => db.get('SELECT * FROM seasons WHERE is_current = 1');
const team = id => db.get('SELECT * FROM teams WHERE id = ?', id);
const movesOf = async slug => (await request(`/api/v1/roster-moves?team=${slug}`)).json();
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&#34;').replace(/'/g, '&#39;');

test('search ignores accents and matches the start of names', async () => {
  const p = db.get(`SELECT p.* FROM players p JOIN roster r ON r.player_id = p.id AND r.season_id = ?
    WHERE p.last_name != fold(p.last_name) COLLATE BINARY AND lower(p.last_name) != fold(p.last_name) LIMIT 1`, season().id);
  assert.ok(p, 'the demo has a player with an accent in their name');
  const plain = fmt.teamName({ city: '', name: p.last_name }).trim().normalize('NFD').replace(/[̀-ͯ]/g, '');
  assert.notEqual(plain, p.last_name);
  const html = await page(`/search?q=${encodeURIComponent(plain)}`);
  assert.ok(html.includes(`/players/${p.id}"`), `searching "${plain}" finds ${p.first_name} ${p.last_name}`);
  const mid = await page(`/search?q=${encodeURIComponent(plain.slice(1))}`);
  assert.ok(!mid.includes(`/players/${p.id}"`), 'the middle of a name is not a match');
});

test('robots.txt, the sitemap and the app manifest', async () => {
  const robots = await page('/robots.txt');
  assert.match(robots, /^Disallow: \/admin$/m);
  assert.ok(robots.includes(`Sitemap: ${base}/sitemap.xml`));
  const r = await request('/sitemap.xml');
  assert.match(r.headers.get('content-type'), /xml/);
  const xml = await r.text();
  const t = db.get('SELECT * FROM teams WHERE active = 1 LIMIT 1');
  const g = db.get("SELECT id FROM games WHERE season_id = ? AND status = 'final' LIMIT 1", season().id);
  for (const loc of ['/', '/seasons', `/teams/${t.slug}`, `/games/${g.id}`]) assert.ok(xml.includes(`<loc>${base}${loc}</loc>`), loc);
  assert.ok(!xml.includes('/admin'));
  const m = await (await request('/manifest.webmanifest')).json();
  assert.ok(m.name && m.icons.length && m.start_url);
  // a team's own domain gets robots.txt too
  assert.match(await page(`/sites/${t.slug}/robots.txt`), /Disallow: \/admin/);
});

test('pages describe themselves for sharing, and team sites point search engines at league pages', async () => {
  const g = db.get("SELECT * FROM games WHERE season_id = ? AND status = 'final' LIMIT 1", season().id);
  const H = team(g.home_team_id), A = team(g.away_team_id);
  const html = await page(`/games/${g.id}`);
  assert.ok(html.includes(`<title>${A.abbr} ${g.away_score}, ${H.abbr} ${g.home_score} (Final`), 'the score is in the title');
  assert.match(html, /<meta property="og:description" content="[^"]{20,}">/);
  assert.match(html, /<h1 class="sr-only">/);
  const ts = await page(`/sites/${H.slug}/games/${g.id}`);
  assert.ok(ts.includes(`<link rel="canonical" href="${base}/games/${g.id}">`));
  // the league's own address, when it has one, is the one search engines and link previews get
  db.run("INSERT INTO settings (key, value) VALUES ('site_url', 'https://www.example-league.ca/') ON CONFLICT(key) DO UPDATE SET value = excluded.value");
  const own = await page(`/games/${g.id}`);
  assert.ok(own.includes(`<meta property="og:url" content="https://www.example-league.ca/games/${g.id}">`));
  assert.ok((await page(`/sites/${H.slug}/games/${g.id}`)).includes(`<link rel="canonical" href="https://www.example-league.ca/games/${g.id}">`));
  db.run("UPDATE settings SET value = '' WHERE key = 'site_url'");
  const teamPage = await page(`/teams/${H.slug}`);
  assert.match(teamPage, /<meta name="description" content="[^"]*\d+-\d+-\d+-\d+/, 'a team page describes its record');
});

test('the season archive lists every season with its champion', async () => {
  const html = await page('/seasons');
  for (const s of db.all('SELECT * FROM seasons')) assert.ok(html.includes(esc(s.name)), s.name);
  const past = db.get('SELECT * FROM seasons WHERE is_current = 0 ORDER BY start_date DESC LIMIT 1');
  assert.ok(past, 'the demo has a past season');
  assert.match(html, /Champion/);
  assert.ok(html.includes(`/standings?season=${past.id}`));
  assert.ok((await page('/')).includes('href="/seasons"'), 'the footer links to the archive');
});

test('roster moves: listed on Transactions, the player page and the API; same-day mistakes vanish', async () => {
  const s = season();
  const t = db.get('SELECT * FROM teams WHERE active = 1 ORDER BY id LIMIT 1');
  const r = db.get("SELECT r.*, p.first_name, p.last_name FROM roster r JOIN players p ON p.id = r.player_id WHERE r.season_id = ? AND r.team_id = ? AND r.status = 'active' ORDER BY r.id LIMIT 1", s.id, t.id);
  const name = `${r.first_name} ${r.last_name}`;

  // released through the roster page
  let res = await form(`/admin/teams/${t.id}/roster/save?season=${s.id}`, { [`status_${r.id}`]: 'released' });
  assert.equal(res.status, 302);
  let list = await movesOf(t.slug);
  assert.equal(list[0].type, 'released');
  assert.equal(list[0].player.name, name);
  assert.equal(list[0].date, fmt.todayISO(require('../src/lib/settings').getSettings().timezone));
  const tx = await page('/transactions');
  assert.ok(tx.includes(esc(name)) && tx.includes('Released'));
  assert.ok(!tx.includes('/admin/moves/'), 'visitors get no delete buttons');
  assert.match(await page(`/players/${r.player_id}`), new RegExp(`Released by the ${t.city} ${t.name}`));
  assert.ok((await page(`/sites/${t.slug}/transactions`)).includes(esc(name)), "on the team website's Transactions page too");

  // only the league office can take one off the page
  const id = list[0].id;
  assert.ok((await page('/transactions', admin)).includes(`/admin/moves/${id}/delete`));
  assert.equal((await form(`/admin/moves/${id}/delete`, {}, manager)).status, 403);
  res = await form(`/admin/moves/${id}/delete`, {});
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), '/transactions');
  assert.ok(!(await movesOf(t.slug)).some(m => m.id === id));

  // back on the roster: listed as added; released again the same day: both were a mistake
  await form(`/admin/teams/${t.id}/roster/save?season=${s.id}`, { [`status_${r.id}`]: 'active' });
  list = await movesOf(t.slug);
  assert.equal(list[0].type, 'added');
  await form(`/admin/teams/${t.id}/roster/save?season=${s.id}`, { [`status_${r.id}`]: 'released' });
  assert.ok(!(await movesOf(t.slug)).some(m => m.player.id === r.player_id), 'added and released the same day: nothing listed');
  await form(`/admin/teams/${t.id}/roster/save?season=${s.id}`, { [`status_${r.id}`]: 'active' });

  // moved to another team: listed for both, from and to
  const r2 = db.get("SELECT r.*, p.first_name, p.last_name FROM roster r JOIN players p ON p.id = r.player_id WHERE r.season_id = ? AND r.team_id = ? AND r.status = 'active' AND r.id != ? ORDER BY r.id LIMIT 1", s.id, t.id, r.id);
  const dest = db.get('SELECT * FROM teams WHERE active = 1 AND id != ? ORDER BY id LIMIT 1', t.id);
  res = await form(`/admin/roster/${r2.id}`, { action: 'move', to_team: dest.id });
  assert.match(said(res), /Player moved to/);
  const moved = (await movesOf(dest.slug))[0];
  assert.equal(moved.type, 'moved');
  assert.equal(moved.from_team.id, t.id);
  assert.equal(moved.description, `Moved from the ${t.city} ${t.name}`);
  assert.ok((await movesOf(t.slug)).some(m => m.id === moved.id), "listed for the team the player left");

  // a change to a past season's roster isn't news
  const past = db.get(`SELECT r.* FROM roster r JOIN seasons s ON s.id = r.season_id WHERE s.is_current = 0 AND r.status = 'active' LIMIT 1`);
  const before = db.get('SELECT COUNT(*) AS n FROM roster_moves').n;
  await form(`/admin/roster/${past.id}`, { status: 'released', number: past.number || '' });
  assert.equal(db.get('SELECT status FROM roster WHERE id = ?', past.id).status, 'released');
  assert.equal(db.get('SELECT COUNT(*) AS n FROM roster_moves').n, before);
});

test('game pages: watch, directions and print', async () => {
  const s = season();
  const t = db.get(`SELECT t.* FROM teams t WHERE t.arena_address IS NOT NULL AND EXISTS (SELECT 1 FROM games g WHERE g.home_team_id = t.id AND g.season_id = ? AND g.status = 'scheduled')
    AND EXISTS (SELECT 1 FROM games g WHERE g.home_team_id = t.id AND g.season_id = ? AND g.status = 'final') LIMIT 1`, s.id, s.id);
  // a rink without a camera on this site: the team's own stream is offered
  db.run('UPDATE teams SET stream_url = ?, camera_id = NULL WHERE id = ?', 'https://www.youtube.com/@demo-stream', t.id);
  const next = db.get("SELECT * FROM games WHERE home_team_id = ? AND season_id = ? AND status = 'scheduled' AND (venue IS NULL OR venue = ?) ORDER BY date LIMIT 1", t.id, s.id, t.arena);
  const fin = db.get("SELECT * FROM games WHERE home_team_id = ? AND season_id = ? AND status = 'final' LIMIT 1", t.id, s.id);

  let html = await page(`/games/${next.id}`);
  assert.ok(html.includes('class="btn btn-sm btn-ghost gch-watch" href="https://www.youtube.com/@demo-stream"'), 'Watch on an upcoming home game');
  assert.ok(html.includes(`https://www.google.com/maps/search/?api=1&amp;query=${esc(encodeURIComponent(`${t.arena}, ${t.arena_address}`))}`), 'directions to the rink');
  assert.equal((await (await request(`/api/v1/games/${next.id}`)).json()).stream_url, 'https://www.youtube.com/@demo-stream');

  html = await page(`/games/${fin.id}`);
  assert.ok(!html.includes('href="https://www.youtube.com/@demo-stream"'), "the team's stream isn't offered once the game is over");
  assert.ok(html.includes('href="#watch">▶ Watch the replay'), 'its replay on this site is');
  const off = db.all("SELECT * FROM games WHERE home_team_id = ? AND season_id = ? AND status = 'scheduled' AND id != ? ORDER BY date DESC LIMIT 2", t.id, s.id, next.id);
  db.run("UPDATE games SET status = 'postponed' WHERE id = ?", off[0].id);
  db.run("UPDATE games SET status = 'cancelled' WHERE id = ?", off[1].id);
  for (const o of off) assert.ok(!(await page(`/games/${o.id}`)).includes('gch-watch'), 'no Watch on a postponed or cancelled game');
  db.run("UPDATE games SET status = 'scheduled' WHERE id IN (?, ?)", off[0].id, off[1].id);
  assert.ok(html.includes('data-print'), 'a Print button on a final game sheet');
  assert.equal(html.match(/class="print-only"/g).length, 2, "both teams' names print over their stats");
  db.run('UPDATE games SET stream_url = ? WHERE id = ?', 'https://www.youtube.com/watch?v=final1', fin.id);
  assert.ok((await page(`/games/${fin.id}`)).includes('href="https://www.youtube.com/watch?v=final1"'), "a game's own video stays");
  // with a camera at the rink, the game is streamed on its own page instead
  db.run('UPDATE teams SET camera_id = ? WHERE id = ?', t.camera_id, t.id);
  html = await page(`/games/${next.id}`);
  assert.ok(!html.includes('gch-watch') && html.includes('<section class="watch is-upcoming"'), 'streamed on the game page itself');
});

test('links saved in the office must be web addresses', async () => {
  const t = db.get('SELECT * FROM teams WHERE active = 1 ORDER BY id DESC LIMIT 1');
  const keep = Object.fromEntries(Object.entries(t).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)]));
  const res = await form(`/admin/teams/${t.id}`, { ...keep, tickets_url: 'javascript:alert(document.cookie)', website: 'www.example.com', stream_url: 'https://www.youtube.com/@x' });
  assert.equal(res.status, 302);
  const after = team(t.id);
  assert.equal(after.tickets_url, null);
  assert.equal(after.website, 'https://www.example.com');
  assert.equal(after.stream_url, 'https://www.youtube.com/@x');
  assert.equal(after.arena, t.arena, 'the other fields kept');
  await form('/admin/settings', { facebook: 'javascript:alert(1)', youtube: 'www.youtube.com/@league' });
  const st = require('../src/lib/settings').getSettings();
  assert.equal(st.facebook, '');
  assert.equal(st.youtube, 'https://www.youtube.com/@league');
});

test('calendar feeds: UTC times, folded lines, the rink address and all-day games without a time', async () => {
  const s = season();
  const tz = require('../src/lib/settings').getSettings().timezone;
  const t = db.get('SELECT * FROM teams WHERE active = 1 AND arena_address IS NOT NULL ORDER BY id LIMIT 1');
  const opp = db.get('SELECT * FROM teams WHERE active = 1 AND id != ? ORDER BY id LIMIT 1', t.id);
  const res = await form(`/admin/games?season=${s.id}`, { home_team_id: t.id, away_team_id: opp.id, date: s.end_date || '2027-03-01', time: '', game_type: 'regular' });
  assert.equal(res.status, 302);
  const tba = db.get('SELECT * FROM games WHERE home_team_id = ? AND away_team_id = ? AND time IS NULL ORDER BY id DESC LIMIT 1', t.id, opp.id);
  const timed = db.get("SELECT * FROM games WHERE home_team_id = ? AND season_id = ? AND status = 'scheduled' AND time IS NOT NULL AND (venue IS NULL OR venue = ?) ORDER BY date LIMIT 1", t.id, s.id, t.arena);
  const note = 'Soirée des bénévoles: entrée gratuite, café et beignes à l’aréna pour tous les élèves 🏒';   // a long line, in letters of 2 to 4 bytes
  db.run('UPDATE games SET notes = ? WHERE id = ?', note, timed.id);
  const ics = await page(`/teams/${t.slug}/schedule.ics`);
  const lines = ics.split('\r\n');
  assert.ok(lines.every(l => Buffer.byteLength(l) <= 75), 'no line over 75 bytes');
  assert.ok(!/TZID=/.test(ics));
  const events = ics.replace(/\r\n /g, '').split('BEGIN:VEVENT').slice(1);
  const ev = id => events.find(e => e.includes(`UID:game-${id}@`));
  const start = new Date(fmt.zonedEpoch(timed.date, timed.time, tz)).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  assert.ok(ev(timed.id).includes(`DTSTART:${start}`), 'the start time in UTC');
  assert.ok(ev(timed.id).includes(note.replace(/,/g, '\\,')), 'long lines fold without breaking a letter');
  assert.ok(ev(timed.id).includes(`LOCATION:${t.arena.replace(/,/g, '\\,')}\\, ${t.arena_address.replace(/,/g, '\\,')}`), 'the rink and its address');
  assert.match(ev(timed.id), new RegExp(`SUMMARY:.* at ${t.city} ${t.name}`));
  const d = tba.date.replace(/-/g, '');
  assert.ok(ev(tba.id).includes(`DTSTART;VALUE=DATE:${d}`), 'a game without a time is an all-day event');
  db.run('DELETE FROM games WHERE id = ?', tba.id);
});

test('a roster downloads in the import columns and imports back unchanged', async () => {
  const s = season();
  const t = db.get('SELECT * FROM teams WHERE active = 1 ORDER BY id LIMIT 1 OFFSET 2');
  const r = await request(`/admin/teams/${t.id}/roster.csv?season=${s.id}`, { cookie: admin });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-disposition'), /attachment; filename="?[a-z0-9-]+-roster-[a-z0-9-]+\.csv"?$/);
  const csv = await r.text();
  assert.ok(csv.startsWith('#,First name,Last name,Position,Shoots,Birthdate,Hometown,Height,Weight,Status\r\n'));
  const n = db.get("SELECT COUNT(*) AS n FROM roster WHERE season_id = ? AND team_id = ? AND status != 'traded'", s.id, t.id).n;
  assert.equal(csv.trim().split('\r\n').length, n + 1);
  const html = await (await form(`/admin/teams/${t.id}/roster/import?season=${s.id}`, { csv })).text();
  const summary = (html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').match(/Nothing has been saved yet[^#]*/) || [''])[0];
  assert.ok(summary.includes(`${n} already up to date`) && !/New player|change/i.test(summary.replace('check what the import will do', '')), summary);
  // another team's manager can't download it
  const other = db.get("SELECT t.* FROM teams t JOIN users u ON u.team_id != t.id WHERE u.email = 'manager@example.com' AND t.active = 1 LIMIT 1");
  assert.equal((await request(`/admin/teams/${other.id}/roster.csv`, { cookie: manager })).status, 403);
});

test('the schedule import says which rows it skipped and why', async () => {
  const s = season();
  const [a, b] = db.all('SELECT * FROM teams WHERE active = 1 ORDER BY id LIMIT 2');
  const csv = `date,time,away,home\n${s.end_date},7:30 PM,${a.abbr},${b.city} ${b.name}\n2027-13-01,7pm,${a.abbr},${b.abbr}\n${s.end_date},25:00,${a.abbr},${b.abbr}\n${s.end_date},7pm,Nobody,${b.abbr}\n${s.end_date},7pm,${a.abbr},${a.abbr}\n`;
  const res = await form(`/admin/schedule/import?season=${s.id}`, { csv });
  const msg = said(res);
  assert.match(msg, /^Imported 1 game\. Skipped 4: /);
  assert.match(msg, /row 3: "2027-13-01" isn't a date/);
  assert.match(msg, /row 4: "25:00" isn't a time/);
  assert.match(msg, /row 5: no team called "Nobody"/);
  assert.match(msg, /row 6: the same team twice/);
  const g = db.get('SELECT * FROM games WHERE season_id = ? AND date = ? AND home_team_id = ? AND away_team_id = ? ORDER BY id DESC LIMIT 1', s.id, s.end_date, b.id, a.id);
  assert.equal(g.time, '19:30');
  db.run('DELETE FROM games WHERE id = ?', g.id);
});

test('the placeholder logo for a team still to be decided exists', async () => {
  const r = await request('/static/img/blank.svg');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /svg/);
});

test('league pages start with the row of team logos, above the scoreboard and the league header', async () => {
  for (const path of ['/', '/standings', '/teams']) {
    const html = await page(path);
    const bar = html.indexOf('<nav class="teambar"'), tk = html.indexOf('<div class="ticker"'), mast = html.indexOf('<header class="masthead"');
    assert.ok(bar > 0 && mast > 0, `${path} has the team logos and the league header`);
    assert.ok(bar < mast && (tk < 0 || bar < tk), `${path}: the team logos come first`);
    assert.ok(html.indexOf('class="skip"') < bar, `${path}: "Skip to content" is still the first link`);
    assert.match(html.slice(bar, mast), /href="\/teams\/[a-z0-9-]+"/);
  }
  // a team's own website has its own header, not the league's row of logos
  const t = db.get('SELECT slug FROM teams LIMIT 1');
  assert.ok(!(await page(`/sites/${t.slug}/`)).includes('class="teambar"'));
});

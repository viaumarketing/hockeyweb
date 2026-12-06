'use strict';
// Alerts. Fans who follow a team get an alert on their phone or computer when its game starts,
// after each goal and at the final score, and when a game is postponed or cancelled; by email, if
// they ask for it, on game day and at the final score. League staff get alerts about the office's
// work: a trade waiting for the league, a penalty or an official's report to review, their own
// team's trades and suspensions.
//
// Each person picks what they get on their account page and turns alerts on there, on each phone
// or computer (push.js does the sending). Game alerts go out only around game day, so a score put
// right in the office a week later wakes nobody, and each alert goes out once (alerts_sent). A goal
// waits half a minute before it goes out: a scorekeeper who takes it back or fixes the scorer in
// that time sends the right one, or none; the final score replaces goals still waiting.

const crypto = require('crypto');
const { all, get, run: loud, quiet } = require('../db');
// nothing a page shows is written here: the data version is left alone
const run = (sql, ...p) => quiet(() => loud(sql, ...p));
const { getSettings } = require('./settings');
const { getSecret, setSecret } = require('./secrets');
const fmt = require('./format');
const st = require('./stats');
const push = require('./push');
const mail = require('./mail');
const live = require('./live');

// ---------------------------------------------------------------------------
// What each person wants
// ---------------------------------------------------------------------------
// On phones and computers (push), and by email. 'office' is for league staff.
const PUSH_KINDS = ['start', 'goal', 'final', 'change', 'office'];
// 'digest' is the daily report to team managers (digest.js): on unless they turn it off
const EMAIL_KINDS = ['gameday', 'final', 'change', 'office', 'digest'];
const DEFAULTS = {
  push: { start: true, goal: true, final: true, change: true, office: true },
  email: { gameday: false, final: false, change: false, office: false, digest: true },
};
const LABELS = {
  gameday: 'Game day', start: 'Game starting', goal: 'Goals', final: 'Final score',
  change: 'Postponed or cancelled', office: 'League office', digest: 'Daily report',
};
// what an email alert is called, for the page that turns it off
const EMAIL_NAMES = {
  gameday: 'game-day emails', final: 'final score emails', change: 'emails about postponed and cancelled games',
  office: 'league office emails', digest: 'daily report emails', all: 'alert emails',
};

// users.alerts (JSON, empty for the defaults) → { push: { start: true, ... }, email: { ... } }
function prefs(raw) {
  let j = {};
  try { j = raw ? JSON.parse(raw) || {} : {}; } catch { j = {}; }
  const pick = (kinds, part) => Object.fromEntries(kinds.map(k => {
    const v = j[part] && j[part][k];
    return [k, typeof v === 'boolean' ? v : DEFAULTS[part][k]];
  }));
  return { push: pick(PUSH_KINDS, 'push'), email: pick(EMAIL_KINDS, 'email') };
}
const save = (userId, p) => run('UPDATE users SET alerts = ? WHERE id = ?', JSON.stringify(p), userId);

// The account page's form: push_start=1, email_final=1, ... (a box not ticked isn't sent).
// shown: the kinds the form had boxes for; the others keep their value (the daily report's box is
// only there for the people who get it, and saving the form mustn't turn it off for the rest).
function setPrefs(userId, body) {
  const on = v => [].concat(v).some(x => x === '1' || x === 'on' || x === true);
  const shown = body.shown == null ? null : new Set(String([].concat(body.shown)[0]).split(','));
  const u = get('SELECT alerts FROM users WHERE id = ?', userId), was = prefs(u && u.alerts);
  const pick = (kinds, part) => Object.fromEntries(kinds.map(k => [k, !shown || shown.has(k) ? on(body[`${part}_${k}`]) : was[part][k]]));
  const p = { push: pick(PUSH_KINDS, 'push'), email: pick(EMAIL_KINDS, 'email') };
  save(userId, p);
  return p;
}

// ---------------------------------------------------------------------------
// Phones and computers with alerts on
// ---------------------------------------------------------------------------
const MAX_DEVICES = 10;   // per person: the oldest goes when one more is turned on
const MAX_FAILS = 5;      // refused this many times in a row, for days: the browser has gone

function devices(userId) {
  return all('SELECT id, endpoint, device, created_at, last_ok_at, fails, last_error FROM push_subs WHERE user_id = ? ORDER BY id DESC', userId);
}

// A browser's subscription (from PushManager.subscribe), for a signed-in person. The same browser
// again keeps its row; a browser someone else turned alerts on in moves to whoever did it last.
function addDevice(userId, sub, userAgent) {
  const s = push.parseSubscription(sub);
  if (!s) return null;
  run(`INSERT INTO push_subs (user_id, endpoint, p256dh, auth, device, created_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth,
      device = excluded.device, fails = 0, last_error = NULL`,
  userId, s.endpoint, s.p256dh, s.auth, push.deviceName(userAgent), Date.now());
  for (const r of all('SELECT id FROM push_subs WHERE user_id = ? ORDER BY id DESC LIMIT -1 OFFSET ?', userId, MAX_DEVICES)) {
    run('DELETE FROM push_subs WHERE id = ?', r.id);
  }
  return get('SELECT id, device FROM push_subs WHERE endpoint = ?', s.endpoint);
}

// by its id (the account page's list) or its address (the browser turning alerts off)
function removeDevice(userId, { id, endpoint } = {}) {
  return Number(run('DELETE FROM push_subs WHERE user_id = ? AND (id = ? OR endpoint = ?)', userId, Number(id) || 0, String(endpoint || '')).changes);
}

// The push service gave a browser a new address (the browser tells the site from its service
// worker, perhaps with nobody signed in): knowing the old address is what proves it's the same one.
function renew(oldEndpoint, sub) {
  const row = get('SELECT id FROM push_subs WHERE endpoint = ?', String(oldEndpoint || ''));
  const s = push.parseSubscription(sub);
  if (!row || !s) return false;
  run('DELETE FROM push_subs WHERE endpoint = ? AND id != ?', s.endpoint, row.id);
  run('UPDATE push_subs SET endpoint = ?, p256dh = ?, auth = ?, fails = 0, last_error = NULL WHERE id = ?', s.endpoint, s.p256dh, s.auth, row.id);
  return true;
}

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------
const IN_FLIGHT = 25;   // alerts being handed to push services at once

// One alert to many devices: { devices, delivered, failed, gone }
async function deliver(list, message, opts) {
  const r = { devices: list.length, delivered: 0, failed: 0, gone: 0 };
  let next = 0;
  const worker = async () => {
    while (next < list.length) {
      const d = list[next++];
      const x = await push.send(d, message, opts);
      if (x.ok) {
        r.delivered++;
        run('UPDATE push_subs SET last_ok_at = ?, fails = 0, last_error = NULL WHERE id = ?', Date.now(), d.id);
      } else if (x.gone) {
        r.gone++;   // alerts turned off in the browser, or it was reset: the address is dead
        run('DELETE FROM push_subs WHERE id = ?', d.id);
      } else {
        r.failed++;
        // a refusal counts against the device; a network problem on this side doesn't
        run('UPDATE push_subs SET fails = fails + ?, last_error = ? WHERE id = ?', x.status > 0 ? 1 : 0, x.error, d.id);
        run('DELETE FROM push_subs WHERE id = ? AND fails >= ? AND COALESCE(last_ok_at, created_at) < ?', d.id, MAX_FAILS, Date.now() - 3 * 86400000);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(IN_FLIGHT, list.length) }, worker));
  return r;
}

// Addresses nobody reads (the demo league's, examples) get no email
const deliverable = e => mail.EMAIL.test(String(e || '')) && !/@(.+\.)?(example\.(com|org|net)|[^@]*\.(test|invalid|localhost|example))$/i.test(e);

// Alerts being worked on, so one isn't sent twice at once; and the work in progress (tests wait for it)
const busy = new Set();
const work = new Set();
function track(fn) {
  const p = Promise.resolve().then(fn).catch(e => console.error('[alerts]', (e && e.stack) || e)).finally(() => work.delete(p));
  work.add(p);
  return p;
}
const sentBefore = key => busy.has(key) || !!get('SELECT 1 FROM alerts_sent WHERE key = ?', key);

// a: { key, kind, title, gameId, devices, message, opts, emails: [mail.send args], always }.
// Recorded when it reached someone (or always, for the once-a-day game-day emails).
async function send(a) {
  if (sentBefore(a.key)) return null;
  if (a.message) a.message = { ...a.message, title: String(a.message.title || '').slice(0, 120), body: String(a.message.body || '').slice(0, 600) };
  busy.add(a.key);
  try {
    const r = a.devices && a.devices.length ? await deliver(a.devices, a.message, a.opts) : { devices: 0, delivered: 0, failed: 0, gone: 0 };
    let emails = 0;
    for (const m of a.emails || []) if (mail.send({ ...m, paced: true })) emails++;
    if (r.devices || emails || a.always) {
      run(`INSERT OR REPLACE INTO alerts_sent (key, kind, title, game_id, devices, delivered, failed, gone, emails, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, a.key, a.kind, a.title, a.gameId || null, r.devices, r.delivered, r.failed, r.gone, emails, Date.now());
    }
    return { ...r, emails };
  } finally {
    busy.delete(a.key);
  }
}

// ---------------------------------------------------------------------------
// Turning email alerts off from the email itself
// ---------------------------------------------------------------------------
function secret() {
  let k = getSecret('alerts.key');
  if (!k) { k = crypto.randomBytes(32).toString('base64url'); setSecret('alerts.key', k); }
  return k;
}
const sign = (userId, kind) => crypto.createHmac('sha256', secret()).update(`${userId}:${kind}`).digest('base64url').slice(0, 32);
const unsubToken = (userId, kind) => sign(userId, kind);
function unsubUrl(userId, kind) {
  return `${mail.linkOrigin()}/alerts/off?u=${encodeURIComponent(userId)}&k=${encodeURIComponent(kind)}&t=${sign(userId, kind)}`;
}
// the link's person and kind, when it's genuine
function checkUnsub(u, k, t) {
  const userId = Number(u), kind = String(k || '');
  if (!Number.isInteger(userId) || userId <= 0 || !(kind in EMAIL_NAMES)) return null;
  const want = Buffer.from(sign(userId, kind)), got = Buffer.from(String(t || ''));
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return null;
  const user = get('SELECT id, email, name, alerts FROM users WHERE id = ?', userId);
  return user ? { user, kind, name: EMAIL_NAMES[kind] } : null;
}
function turnOff(userId, kind) {
  const u = get('SELECT alerts FROM users WHERE id = ?', userId);
  if (!u) return;
  const p = prefs(u.alerts);
  for (const k of EMAIL_KINDS) if (kind === 'all' || kind === k) p.email[k] = false;
  save(userId, p);
}

// An alert email: the league's layout, a link to stop that kind of email, and the headers that let
// a mail app offer "unsubscribe" itself
function alertEmail(u, kind, m) {
  return { to: u.email, userId: u.id, kind: `alert-${kind}`, ...m, unsubscribe: unsubUrl(u.id, kind) };
}

// ---------------------------------------------------------------------------
// Game alerts for fans
// ---------------------------------------------------------------------------
const goalDelay = () => {
  const n = Number(process.env.ALERT_GOAL_DELAY_MS);
  return Number.isFinite(n) && n >= 0 ? n : 30000;
};
const raster = u => /\.(png|jpe?g|webp|gif)(\?|$)/i.test(u || '');
// a logo the phone can show (drawn logos can't be shown in alerts); none: the site's own icon
function icon(team) {
  const s = getSettings();
  return raster(team && team.logo_url) ? team.logo_url : raster(s.logo_url) ? s.logo_url : undefined;
}

function gameInfo(gameId) {
  const g = get('SELECT * FROM games WHERE id = ?', Number(gameId));
  if (!g) return null;
  const teams = st.teamsMap().map;
  const home = teams.get(g.home_team_id), away = teams.get(g.away_team_id);
  return home && away ? { g, home, away } : null;
}
// The game is on today (or was yesterday: a late game ends after midnight), or `ahead` days from now
function nearToday(g, back = 1, ahead = 0) {
  const today = fmt.todayISO(getSettings().timezone);
  return g.date >= fmt.addDays(today, -back) && g.date <= fmt.addDays(today, ahead);
}
const fansOn = () => getSettings().alerts_on !== '0';

// "Stallions 3, Wolves 2": the team ahead first (the visitors first when level)
function scoreLine(x, hs, as) {
  const h = [x.home.name, hs], a = [x.away.name, as];
  const [p, q] = hs > as ? [h, a] : [a, h];
  return `${p[0]} ${p[1]}, ${q[0]} ${q[1]}`;
}
const matchup = x => `${x.away.name} at ${x.home.name}`;

// Followers of either team who want this kind of alert: their devices and their email
function audience(x, kind, withEmail) {
  const devs = all(`SELECT s.*, u.alerts FROM push_subs s JOIN users u ON u.id = s.user_id
    WHERE EXISTS (SELECT 1 FROM user_follows f WHERE f.user_id = s.user_id AND f.team_id IN (?, ?))`, x.home.id, x.away.id)
    .filter(d => prefs(d.alerts).push[kind]);
  const people = withEmail ? all(`SELECT u.id, u.email, u.name, u.alerts FROM users u
    WHERE (u.email_verified = 1 OR u.role != 'fan') AND u.alerts IS NOT NULL AND EXISTS (SELECT 1 FROM user_follows f WHERE f.user_id = u.id AND f.team_id IN (?, ?))`, x.home.id, x.away.id)
    .filter(u => prefs(u.alerts).email[kind] && deliverable(u.email)) : [];
  return { devs, people };
}

function gameAlert(x, kind, { key, title, body, ttl, urgency = 'normal', iconTeam, email }) {
  const { devs, people } = audience(x, kind, !!email);
  const url = `/games/${x.g.id}`;
  return send({
    key, kind, title, gameId: x.g.id, devices: devs,
    // one alert per game on the screen: the newest replaces the last (tag), and a phone that was
    // off gets only the newest (topic)
    message: { title, body, url, tag: `game-${x.g.id}`, icon: icon(iconTeam || x.home), ts: Date.now() },
    opts: { ttl, urgency, topic: `g${x.g.id}` },
    emails: people.map(u => alertEmail(u, kind, { ...email, button: { label: email.button || 'See the game', url: mail.linkOrigin() + url } })),
  });
}

async function started(gameId) {
  const x = gameInfo(gameId);
  if (!x || x.g.status !== 'live' || !fansOn() || !nearToday(x.g)) return null;
  return gameAlert(x, 'start', {
    key: `start:${x.g.id}`, title: `Game on: ${matchup(x)}`,
    body: `The puck has dropped${x.g.venue ? ` at ${x.g.venue}` : ''}. Follow it live.`, ttl: 1800, urgency: 'high',
  });
}

const STRENGTH = { PP: 'power play', SH: 'short-handed', EN: 'empty net', PS: 'penalty shot' };
const fullName = p => (p ? `${p.first_name} ${p.last_name}` : '');

async function goal(eventId) {
  const e = get("SELECT * FROM game_events WHERE id = ? AND type = 'goal'", Number(eventId));
  if (!e) return null;   // taken back
  const x = gameInfo(e.game_id);
  if (!x || x.g.status !== 'live' || !fansOn() || !nearToday(x.g)) return null;
  // the score once this goal went in (later goals may be in already)
  const upTo = all("SELECT id, team_id, period, elapsed FROM game_events WHERE game_id = ? AND type = 'goal'", e.game_id)
    .filter(o => o.period < e.period || (o.period === e.period && (o.elapsed < e.elapsed || (o.elapsed === e.elapsed && o.id <= e.id))));
  const hs = upTo.filter(o => o.team_id === x.home.id).length, as = upTo.filter(o => o.team_id === x.away.id).length;
  const players = st.playersMap();
  const team = e.team_id === x.home.id ? x.home : x.away;
  const assists = [e.assist1_id, e.assist2_id].map(id => players.get(id)).filter(Boolean).map(p => p.last_name);
  const who = fullName(players.get(e.player_id)) || 'Goal';
  const body = [scoreLine(x, hs, as), `${who}${assists.length ? ` (${assists.join(', ')})` : ''}`,
    `${fmt.periodLabel(e.period, x.g.game_type)} ${fmt.mmss(e.elapsed)}${STRENGTH[e.strength] ? `, ${STRENGTH[e.strength]}` : ''}`].join(' · ');
  return gameAlert(x, 'goal', { key: `goal:${e.id}`, title: `Goal, ${team.name}!`, body, ttl: 900, urgency: 'high', iconTeam: team });
}

// The final score, its goals ("STA: Smith 2, Jones · WOL: Lee") and who won it in overtime
function finalStory(x) {
  const g = x.g, players = st.playersMap();
  const goals = all("SELECT * FROM game_events WHERE game_id = ? AND type = 'goal' ORDER BY period, elapsed, id", g.id);
  const tag = g.final_type === 'OT' || g.final_type === 'SO' ? ` (${g.final_type})` : '';
  const lines = [];
  if (g.final_type === 'OT' && goals.length) {
    const w = goals[goals.length - 1], p = players.get(w.player_id);
    if (p) lines.push(`${fullName(p)} won it in overtime.`);
  } else if (g.final_type === 'SO') {
    const w = g.so_winner_team_id === x.home.id ? x.home : g.so_winner_team_id === x.away.id ? x.away : null;
    if (w) lines.push(`The ${w.name} won the shootout.`);
  }
  const byTeam = t => {
    const n = new Map();
    for (const e of goals) if (e.team_id === t.id) { const p = players.get(e.player_id); if (p) n.set(p.last_name, (n.get(p.last_name) || 0) + 1); }
    return n.size ? `${t.abbr}: ${[...n].map(([k, c]) => (c > 1 ? `${k} ${c}` : k)).join(', ')}` : null;
  };
  const scorers = [byTeam(x.away), byTeam(x.home)].filter(Boolean);
  return { title: `Final${tag}: ${scoreLine(x, g.home_score, g.away_score)}`, lines, scorers };
}

async function finished(gameId) {
  dropGoals(gameId);   // the final score says it all
  const x = gameInfo(gameId);
  if (!x || x.g.status !== 'final' || !fansOn() || !nearToday(x.g)) return null;
  const f = finalStory(x);
  const body = [...f.lines, f.scorers.join(' · ')].filter(Boolean).join(' ') || 'See the box score.';
  return gameAlert(x, 'final', {
    key: `final:${x.g.id}`, title: f.title, body, ttl: 21600,
    email: {
      subject: f.title, heading: f.title, button: 'See the box score',
      lines: [`${fmt.teamName(x.away)} at ${fmt.teamName(x.home)}, ${fmt.fmtDate(x.g.date, 'long')}.`, ...f.lines, ...(f.scorers.length ? [`Goals: ${f.scorers.join(' · ')}`] : [])],
    },
  });
}

async function changed(gameId, status) {
  const x = gameInfo(gameId);
  if (!x || x.g.status !== status || !['postponed', 'cancelled'].includes(status) || !fansOn() || !nearToday(x.g, 0, 1)) return null;
  const when = `${fmt.fmtDate(x.g.date)} at ${fmt.fmtTime(x.g.time)}`;
  const title = `${status === 'postponed' ? 'Postponed' : 'Cancelled'}: ${matchup(x)}`;
  const body = status === 'postponed' ? `The game on ${when} is postponed. The new date will be on the schedule.` : `The game on ${when} won't be played.`;
  return gameAlert(x, 'change', { key: `${status}:${x.g.id}`, title, body, ttl: 21600, email: { subject: title, heading: title, lines: [body] } });
}

// Goals waiting their half minute: game id → Map(event id → timer)
const goalTimers = new Map();
function laterGoal(gameId, eventId) {
  if (!eventId) return;
  let m = goalTimers.get(gameId);
  if (!m) goalTimers.set(gameId, (m = new Map()));
  clearTimeout(m.get(eventId));
  const t = setTimeout(() => {
    m.delete(eventId);
    if (!m.size && goalTimers.get(gameId) === m) goalTimers.delete(gameId);
    track(() => goal(eventId));
  }, goalDelay());
  if (t.unref) t.unref();
  m.set(eventId, t);
}
function dropGoals(gameId) {
  const m = goalTimers.get(gameId);
  if (!m) return;
  for (const t of m.values()) clearTimeout(t);
  goalTimers.delete(gameId);
}

// Game-day emails: once a day, from the hour the league picked (9 in the morning unless changed)
// until 9 at night, about the games still to come today. One email per fan, whatever their teams.
async function gameDay(now = Date.now()) {
  const s = getSettings();
  if (!fansOn()) return null;
  const { date, time } = fmt.localParts(now, s.timezone);
  const hour = Number(time.slice(0, 2));
  const from = Math.min(20, Math.max(0, Number.parseInt(s.alerts_gameday_hour, 10) || 0));
  if (hour < from || hour >= 21) return null;
  const key = `gameday:${date}`;
  if (sentBefore(key)) return null;
  const games = all("SELECT * FROM games WHERE date = ? AND status = 'scheduled' AND (time IS NULL OR time = '' OR time > ?) ORDER BY time, id", date, time);
  const teams = st.teamsMap().map;
  const byTeam = new Map();
  for (const g of games) for (const id of [g.home_team_id, g.away_team_id]) byTeam.set(id, [...(byTeam.get(id) || []), g]);
  const emails = [];
  if (games.length) {
    const fans = all(`SELECT u.id, u.email, u.name, u.alerts, group_concat(f.team_id) AS teams FROM users u JOIN user_follows f ON f.user_id = u.id
      WHERE (u.email_verified = 1 OR u.role != 'fan') AND u.alerts IS NOT NULL GROUP BY u.id`);
    for (const u of fans) {
      if (!prefs(u.alerts).email.gameday || !deliverable(u.email)) continue;
      const mine = [...new Map(String(u.teams).split(',').flatMap(id => byTeam.get(Number(id)) || []).map(g => [g.id, g])).values()]
        .sort((a, b) => String(a.time).localeCompare(String(b.time)) || a.id - b.id);
      if (!mine.length) continue;
      const line = g => `${fmt.fmtTime(g.time)}: ${fmt.teamName(teams.get(g.away_team_id))} at ${fmt.teamName(teams.get(g.home_team_id))}${g.venue ? `, ${g.venue}` : ''}`;
      const one = mine.length === 1 ? mine[0] : null;
      emails.push(alertEmail(u, 'gameday', {
        subject: one ? `Game day: ${teams.get(one.away_team_id).name} at ${teams.get(one.home_team_id).name}, ${fmt.fmtTime(one.time)}` : `Game day: ${mine.length} games today`,
        heading: 'Game day!', lines: mine.map(line),
        button: { label: one ? 'See the game' : "See today's games", url: `${mail.linkOrigin()}${one ? `/games/${one.id}` : `/scores?date=${date}`}` },
      }));
    }
  }
  return send({ key, kind: 'gameday', title: `Game-day emails, ${fmt.fmtDate(date)}`, emails, always: true });
}

// The daily report (digest.js) to team managers, and to the league's admins when it wants: once a
// day, from the league's hour (7 in the morning unless changed) until 10 at night. Nobody gets one
// on a day with nothing to report. Teams see the same report (but their own private suspensions and
// claims), so it's put together once per team.
function digestReaders(s = getSettings()) {
  return all(`SELECT id, email, name, role, team_id, alerts FROM users WHERE (role = 'team' AND team_id IS NOT NULL)${s.digest_admins === '1' ? " OR role = 'admin'" : ''} ORDER BY id`);
}
function digestEmail(u, r) {
  return alertEmail(u, 'digest', { subject: r.subject, heading: r.heading, lines: r.lines, sections: r.sections, button: { label: 'Open the league office', url: `${mail.linkOrigin()}/admin` } });
}
async function daily(now = Date.now()) {
  const s = getSettings();
  if (s.digest_on === '0') return null;
  const digest = require('./digest');
  const { date, time } = fmt.localParts(now, s.timezone);
  const hour = Number(time.slice(0, 2));
  if (hour < digest.hourOf(s) || hour >= 22) return null;
  const key = `digest:${date}`;
  if (sentBefore(key)) return null;
  const made = new Map(), emails = [];
  for (const u of digestReaders(s)) {
    if (!prefs(u.alerts).email.digest || !deliverable(u.email)) continue;
    const k = `${u.role}:${u.team_id || ''}`;
    if (!made.has(k)) made.set(k, digest.build(u, date, { now, s }));
    const r = made.get(k);
    if (!r.empty) emails.push(digestEmail(u, r));
  }
  return send({ key, kind: 'digest', title: `Daily report, ${fmt.fmtDate(date)}`, emails, always: true });
}

// ---------------------------------------------------------------------------
// League office alerts
// ---------------------------------------------------------------------------
const admins = () => all("SELECT id FROM users WHERE role = 'admin'").map(r => r.id);
const managers = teamIds => (teamIds.length ? all(`SELECT id FROM users WHERE role = 'team' AND team_id IN (${teamIds.map(() => '?').join(',')})`, ...teamIds).map(r => r.id) : []);

// a: { key, kind, title, body, url, tag }, to staff who want office alerts
async function toStaff(userIds, a) {
  const ids = [...new Set(userIds)].filter(Boolean);
  if (!ids.length) return null;
  const users = all(`SELECT id, email, role, email_verified, alerts FROM users WHERE role IN ('admin', 'team', 'scorekeeper')
    AND id IN (${ids.map(() => '?').join(',')})`, ...ids);
  const pushTo = users.filter(u => prefs(u.alerts).push.office).map(u => u.id);
  const devs = pushTo.length ? all(`SELECT * FROM push_subs WHERE user_id IN (${pushTo.map(() => '?').join(',')})`, ...pushTo) : [];
  // staff addresses were typed in by the league office: they count as confirmed
  const emails = users.filter(u => prefs(u.alerts).email.office && deliverable(u.email))
    .map(u => alertEmail(u, 'office', { subject: a.title, heading: a.title, lines: [a.body], button: { label: 'Open the league office', url: mail.linkOrigin() + a.url } }));
  return send({
    key: a.key, kind: a.kind, title: a.title, devices: devs, emails,
    message: { title: a.title, body: a.body, url: a.url, tag: a.tag, icon: icon(null), ts: Date.now() }, opts: { ttl: 86400 },
  });
}

// A trade changed: 'proposed', 'league' (every team accepted), 'rejected' (by a team), 'decided'
// (by the league). The person who did it isn't told.
async function tradeAlert(event, tradeId, actorId) {
  const t = require('./trades').getTrade(tradeId);
  const names = t.teams.map(x => x.team.abbr).join(', ');
  const not = ids => ids.filter(id => id !== actorId);
  const base = { kind: 'trade', url: `/admin/trades/${t.id}`, tag: `trade-${t.id}` };
  if (event === 'proposed') {
    const waiting = t.teams.filter(x => x.status === 'pending').map(x => x.team_id);
    const by = t.proposer ? `The ${t.proposer.city} ${t.proposer.name}` : 'The league office';
    return toStaff(not(managers(waiting)), { ...base, key: `trade:${t.id}:proposed`, title: 'Trade proposal',
      body: `${by} proposed a trade with your team (${names}). Accept or reject it in the league office.` });
  }
  if (event === 'league' && t.status === 'league') {
    return toStaff(not(admins()), { ...base, key: `trade:${t.id}:league`, title: 'Trade waiting for approval',
      body: `Every team accepted the trade between ${names}. It needs the league's approval.` });
  }
  if (event === 'rejected' && t.status === 'rejected') {
    const by = t.teams.find(x => x.status === 'rejected');
    return toStaff(not(managers(t.teams.filter(x => x !== by).map(x => x.team_id))), { ...base, key: `trade:${t.id}:rejected`, title: 'Trade rejected',
      body: `${by ? `The ${by.team.city} ${by.team.name}` : 'A team'} rejected the trade between ${names}.` });
  }
  if (event === 'decided' && ['approved', 'rejected'].includes(t.status)) {
    const ok = t.status === 'approved';
    return toStaff(not(managers(t.teams.map(x => x.team_id))), { ...base, key: `trade:${t.id}:${t.status}`, title: ok ? 'Trade approved' : 'Trade not approved',
      body: `The league ${ok ? 'approved' : "didn't approve"} the trade between ${names}.${t.league_note ? ` ${t.league_note}` : ''}` });
  }
  return null;
}

// Waivers: 'placed' (the other teams' managers: a player they may claim), 'decide' (the league's
// admins: claims to decide), 'claimed' (the team whose claim won, the team that released the player
// and the other teams that claimed), 'rejected' (the team whose claim the league turned down),
// 'cleared' and 'cancelled' (the team that released the player, and any team whose claim closed).
// Whoever did it isn't told.
async function waiverAlert(event, id, actorId, claimId) {
  if (!get('SELECT id FROM waivers WHERE id = ?', Number(id))) return null;
  const w = require('./waivers').getWaiver(id);
  const not = ids => ids.filter(x => x !== actorId);
  const t = w.team, list = w.list_name || 'list';
  const base = { kind: 'waiver', url: `/admin/waivers/${w.id}`, tag: `waiver-${w.id}` };
  if (event === 'placed' && w.status === 'on') {
    const others = all('SELECT id FROM teams WHERE active = 1 AND id != ?', w.team_id).map(r => r.id);
    const bits = [w.position, w.birthdate ? `born ${w.birthdate.slice(0, 4)}` : '', w.hometown].filter(Boolean).join(', ');
    return toStaff(not(managers(others)), { ...base, key: `waiver:${w.id}:placed`, title: `On waivers: ${w.name}`,
      body: `The ${t.city} ${t.name} put ${w.name}${bits ? ` (${bits})` : ''} on waivers. Claims close ${w.closes}.` });
  }
  if (event === 'decide' && w.status === 'decide') {
    return toStaff(admins(), { ...base, key: `waiver:${w.id}:decide`, title: 'Waiver claims to decide',
      body: `Claims for ${w.name}, released by the ${t.city} ${t.name}, closed with ${w.pending} claim${w.pending === 1 ? '' : 's'}. Approve one in the league office.` });
  }
  if (event === 'claimed' && w.status === 'claimed' && w.won) {
    const by = w.wonTeam, closed = w.claims.filter(c => c.status === 'closed').map(c => c.team_id);
    return Promise.all([
      toStaff(not(managers([by.id])), { ...base, key: `waiver:${w.id}:won`, title: `Claim approved: ${w.name}`,
        body: `The league approved your claim: ${w.name}'s rights are on your ${list}.` }),
      toStaff(not(managers([w.team_id])), { ...base, key: `waiver:${w.id}:claimed`, title: `Claimed off waivers: ${w.name}`,
        body: `The ${by.city} ${by.name} claimed ${w.name} off waivers.` }),
      closed.length ? toStaff(not(managers(closed)), { ...base, key: `waiver:${w.id}:closed`, title: `Claim not awarded: ${w.name}`,
        body: `The league approved the ${by.city} ${by.name}' claim for ${w.name}, so yours is closed.` }) : null,
    ]);
  }
  if (event === 'rejected') {
    const c = w.claims.find(x => x.id === Number(claimId));
    if (!c || c.status !== 'rejected') return null;
    return toStaff(not(managers([c.team_id])), { ...base, key: `waiver:${w.id}:rejected:${c.id}`, title: `Claim turned down: ${w.name}`,
      body: `The league turned down your claim for ${w.name}.${c.league_note ? ` ${c.league_note}` : ''}` });
  }
  if (event === 'cleared' && w.status === 'cleared') {
    return toStaff(not(managers([w.team_id])), { ...base, key: `waiver:${w.id}:cleared`, title: `Released: ${w.name}`,
      body: `${w.name} cleared waivers and is released from your ${list}.` });
  }
  if (event === 'cancelled' && w.status === 'cancelled') {
    const closed = w.claims.filter(c => c.status === 'closed').map(c => c.team_id);
    return Promise.all([
      toStaff(not(managers([w.team_id])), { ...base, key: `waiver:${w.id}:cancelled`, title: `Off waivers: ${w.name}`,
        body: `The league took ${w.name} off waivers, back onto your ${list}.${w.note ? ` ${w.note}` : ''}` }),
      closed.length ? toStaff(not(managers(closed)), { ...base, key: `waiver:${w.id}:cancelled:claims`, title: `Waivers cancelled: ${w.name}`,
        body: `The league cancelled the waivers for ${w.name}, so your claim is closed.` }) : null,
    ]);
  }
  return null;
}

// A suspension was entered: the team's managers are told
async function suspensionAlert(id, actorId) {
  // gone already (deleted, or its save rolled back)
  if (!get('SELECT id FROM suspensions WHERE id = ?', Number(id))) return null;
  const s = require('./suspensions').getSuspension(id);
  const team = st.teamsMap().map.get(s.team_id);
  const length = s.kind === 'games' ? `for ${s.lengthText}` : s.kind === 'date' ? s.lengthText.replace(/^Through/, 'through') : 'until reinstated';
  return toStaff(managers([s.team_id]).filter(u => u !== actorId), {
    key: `susp:${s.id}`, kind: 'suspension', url: `/admin/suspensions/${s.id}`, tag: `susp-${s.id}`,
    title: `Suspension: ${s.person_name}`, body: `${s.person_name}${team ? ` (${team.name})` : ''} is suspended ${length}: ${s.infraction}.`,
  });
}

// A penalty the league reviews (a major over the review minutes, a game misconduct...): the
// league's admins are told, unless it has been dealt with already
async function reviewAlert(eventId) {
  const e = get(`SELECT e.*, g.date, g.game_type, g.home_team_id, g.away_team_id FROM game_events e JOIN games g ON g.id = e.game_id
    WHERE e.id = ? AND e.type = 'penalty' AND g.status IN ('live', 'final')`, Number(eventId));
  if (!e) return null;
  if (!require('./suspensions').flagged(e, getSettings().review_pim)) return null;
  if (e.date < fmt.addDays(fmt.todayISO(getSettings().timezone), -60)) return null;   // older than the review list shows
  if (get('SELECT 1 FROM penalty_reviews WHERE event_id = ?', e.id) || get('SELECT 1 FROM suspensions WHERE event_id = ?', e.id)) return null;
  const teams = st.teamsMap().map, team = teams.get(e.team_id), opp = teams.get(e.team_id === e.home_team_id ? e.away_team_id : e.home_team_id);
  const who = fullName(st.playersMap().get(e.player_id)) || 'Bench';
  return toStaff(admins(), {
    key: `review:${e.id}`, kind: 'review', url: '/admin/suspensions#review', tag: `review-${e.id}`, title: 'Penalty to review',
    body: `${who} (${team ? team.abbr : '?'}${opp ? ` vs ${opp.abbr}` : ''}): ${e.infraction || 'Penalty'}${e.pim ? `, ${e.pim} min` : ''}, ${fmt.periodLabel(e.period, e.game_type)} ${fmt.mmss(e.elapsed)}`,
  });
}
// An official sent a report about a game: the league's admins are told (not whoever sent it)
async function reportAlert(id, actorId) {
  const r = get('SELECT id FROM incident_reports WHERE id = ?', Number(id)) && require('./officials').getReport(id);
  if (!r || !r.open) return null;
  const who = r.team && r.person_name ? `${r.about} (${r.team.abbr})` : r.about;
  return toStaff(admins().filter(u => u !== actorId), {
    key: `report:${r.id}`, kind: 'report', url: `/admin/reports/${r.id}`, tag: `report-${r.id}`, title: 'Incident report',
    body: `${r.kind}: ${who}, ${r.away ? r.away.abbr : '?'} at ${r.home ? r.home.abbr : '?'} on ${fmt.fmtDate(r.date, 'day')}. From ${r.reporter}.`,
  });
}

const reviewTimers = new Map();
function laterReview(eventId) {
  if (!eventId) return;
  clearTimeout(reviewTimers.get(eventId));
  const t = setTimeout(() => { reviewTimers.delete(eventId); track(() => reviewAlert(eventId)); }, goalDelay());
  if (t.unref) t.unref();
  reviewTimers.set(eventId, t);
}

// ---------------------------------------------------------------------------
// Hooks: games (through live.js), trades and suspensions call these; they return at once
// ---------------------------------------------------------------------------
function onGame(gameId, ev) {
  switch (ev && ev.kind) {
    case 'start': return track(() => started(gameId));
    case 'goal': return laterGoal(gameId, ev.event_id);
    case 'final': return track(() => finished(gameId));
    case 'status': return track(() => changed(gameId, ev.status));
    case 'penalty': case 'edit': return laterReview(ev.event_id);
    default: return null;
  }
}
live.onPublish(onGame);

const trade = (event, tradeId, actor) => track(() => tradeAlert(event, tradeId, actor ? actor.id : null));
const waiver = (event, id, actor, claimId) => track(() => waiverAlert(event, id, actor ? actor.id : null, claimId));
const suspension = (id, actor) => track(() => suspensionAlert(id, actor ? actor.id : null));
const report = (id, actor) => track(() => reportAlert(id, actor ? actor.id : null));

// A test alert to one person's devices (or one of them)
function test(userId, deviceId) {
  const s = getSettings();
  const list = all(`SELECT * FROM push_subs WHERE user_id = ?${deviceId ? ' AND id = ?' : ''}`, ...[userId, deviceId].filter(Boolean));
  return track(() => deliver(list, { title: `Alerts from ${s.league_short || s.league_name} are on`, body: "This is a test. You'll get alerts like this one on this device.", url: '/account#alerts', tag: 'test', icon: icon(null), ts: Date.now() }, { ttl: 600, urgency: 'high' }));
}

// What the account page's alerts card shows
function forAccount(userId) {
  const u = get('SELECT id, role, email_verified, alerts FROM users WHERE id = ?', userId);
  return {
    prefs: prefs(u && u.alerts), devices: devices(userId), key: push.publicKey(), labels: LABELS,
    staff: !!u && u.role !== 'fan', verified: !!u && (!!u.email_verified || u.role !== 'fan'),
    // the daily report goes to team managers (and admins, when the league wants)
    digest: !!u && (u.role === 'team' || (u.role === 'admin' && getSettings().digest_admins === '1')),
    follows: (get('SELECT COUNT(*) AS n FROM user_follows WHERE user_id = ?', userId) || {}).n || 0,
  };
}

// For the league office's page
function overview() {
  const since = Date.now() - 7 * 86400000;
  const email = Object.fromEntries(EMAIL_KINDS.map(k => [k, 0]));
  for (const u of all("SELECT alerts FROM users WHERE alerts IS NOT NULL AND (email_verified = 1 OR role != 'fan')")) {
    const p = prefs(u.alerts);
    for (const k of EMAIL_KINDS) if (p.email[k]) email[k]++;
  }
  return {
    devices: get('SELECT COUNT(*) AS n, COUNT(DISTINCT user_id) AS people FROM push_subs'),
    staffDevices: get("SELECT COUNT(*) AS n FROM push_subs s JOIN users u ON u.id = s.user_id WHERE u.role != 'fan'").n,
    email,
    week: get('SELECT COUNT(*) AS n, COALESCE(SUM(delivered), 0) AS delivered, COALESCE(SUM(failed), 0) AS failed, COALESCE(SUM(gone), 0) AS gone, COALESCE(SUM(emails), 0) AS emails FROM alerts_sent WHERE created_at >= ?', since),
    recent: all('SELECT * FROM alerts_sent ORDER BY created_at DESC LIMIT 60'),
  };
}

// Everything finished (tests): the work in progress, goals still waiting, emails on their way
async function settled() {
  for (let i = 0; i < 400 && (work.size || goalTimers.size || reviewTimers.size); i++) {
    if (work.size) await Promise.all([...work]);
    else await new Promise(r => setTimeout(r, 10));
  }
  await mail.settled();
}

let ticker = null;
function start() {
  if (ticker) return;
  const tick = () => {
    track(() => gameDay());
    // waivers whose claims closed are settled first, so the daily report is up to date
    track(() => require('./waivers').process());
    track(() => daily());
    run('DELETE FROM alerts_sent WHERE created_at < ?', Date.now() - 90 * 86400000);
  };
  ticker = setInterval(tick, 60000);
  ticker.unref();
  setTimeout(tick, 15000).unref();
}

module.exports = {
  PUSH_KINDS, EMAIL_KINDS, LABELS, EMAIL_NAMES, prefs, setPrefs, devices, addDevice, removeDevice, renew,
  deliver, deliverable, unsubToken, unsubUrl, checkUnsub, turnOff, onGame, trade, waiver, suspension, report, gameDay, daily, digestReaders, digestEmail,
  test, forAccount, overview, settled, start,
};

'use strict';
// Real-time hub: Server-Sent Events push every scoring change to browsers instantly.
const { get, all } = require('../db');
const { getSettings } = require('./settings');
const { teamsMap } = require('./stats');
const { teamLogoUrl } = require('./logo');
const { isStaff } = require('./auth');
const { statusText, periodLabel, clockRemaining, fmtTime, fmtDate } = require('./format');

const clients = new Set();
// Each open page holds a connection. Past this many, more visitors get the page without live
// updates (their browser asks again every 30 seconds); signed-in people (scorekeepers, the
// draft room) always get through. Many fans share one address at a rink, so there is no limit
// per address.
const MAX_CLIENTS = Math.max(1, Number.parseInt(process.env.LIVE_MAX_CLIENTS, 10) || 5000);
// a browser this far behind (a phone that lost its signal) is let go; it reconnects and catches up
const MAX_BEHIND = 256 * 1024;

function drop(c) {
  clients.delete(c);
  try { c.res.destroy(); } catch { /* already closed */ }
}
function send(c, data) {
  if (c.res.writableLength > MAX_BEHIND) return drop(c);
  try { c.res.write(data); } catch { drop(c); }
}

function teamBrief(t, score, shots) {
  if (!t) return null;
  return {
    id: t.id, slug: t.slug, abbr: t.abbr, city: t.city, name: t.name, score, shots,
    logo: teamLogoUrl(t), color: t.primary_color,
  };
}

function gameState(gameOrId) {
  const g = typeof gameOrId === 'object' ? gameOrId : get('SELECT * FROM games WHERE id = ?', gameOrId);
  if (!g) return null;
  const { map: teams } = teamsMap();
  const shots = {};
  for (const r of all('SELECT team_id, SUM(shots) AS n FROM game_shots WHERE game_id = ? GROUP BY team_id', g.id)) shots[r.team_id] = r.n;
  const last = all(`SELECT e.*, p.first_name, p.last_name FROM game_events e LEFT JOIN players p ON p.id = e.player_id
    WHERE e.game_id = ? AND e.type = 'goal' ORDER BY e.period DESC, e.elapsed DESC, e.id DESC LIMIT 1`, g.id)[0];
  const lastTeam = last ? teams.get(last.team_id) : null;
  return {
    id: g.id,
    status: g.status,
    statusText: statusText(g),
    gameType: g.game_type,
    date: g.date,
    dateText: fmtDate(g.date),
    time: g.time,
    timeText: fmtTime(g.time),
    venue: g.venue,
    period: g.period,
    periodLabel: periodLabel(g.period, g.game_type),
    intermission: !!g.intermission,
    clock: { remaining: clockRemaining(g), running: !!g.clock_running },
    finalType: g.final_type,
    serverNow: Date.now(),
    home: teamBrief(teams.get(g.home_team_id), g.home_score, shots[g.home_team_id] || 0),
    away: teamBrief(teams.get(g.away_team_id), g.away_score, shots[g.away_team_id] || 0),
    lastGoal: last ? {
      team: lastTeam ? lastTeam.abbr : '',
      scorer: last.last_name ? `${last.first_name} ${last.last_name}` : 'Unknown',
      period: periodLabel(last.period, g.game_type),
      strength: last.strength,
    } : null,
  };
}

// gameIds: only these games (empty = all games). topics: other channels such as 'draft:3';
// a client that asks only for topics gets no game updates.
function subscribe(req, res, gameIds, topics) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  if (clients.size >= MAX_CLIENTS && !isStaff(req.user)) return res.end('retry: 30000\n\n');
  res.write('retry: 3000\n\n');
  const client = { res, filter: gameIds && gameIds.size ? gameIds : null, topics: topics && topics.size ? topics : null };
  clients.add(client);
  req.on('close', () => clients.delete(client));
}

// Other parts of the site that act on what happens in games (alerts, notify.js): fn(gameId, what)
// for each change that says what happened (the start, a goal, the final...), watched or not.
const listeners = [];
function onPublish(fn) { listeners.push(fn); }
// ...and those that need to know of every change to a game, even one that doesn't say what
// happened (a shot count, the three stars, a correction in the office): fn(gameId, what or null).
// Called often while games are live (each clock start and stop), so a listener must be quick.
const watchers = [];
function onChange(fn) { watchers.push(fn); }

function publish(gameId, extra) {
  for (const fn of watchers) {
    try { fn(Number(gameId), extra || null); } catch (e) { console.error('[live] watcher:', e); }
  }
  if (extra) {
    for (const fn of listeners) {
      try { fn(Number(gameId), extra); } catch (e) { console.error('[live] listener:', e); }
    }
  }
  const st = gameState(gameId);
  if (!st) return;
  if (extra) st.event = extra;
  const data = `event: game\ndata: ${JSON.stringify(st)}\n\n`;
  for (const c of clients) {
    if (c.filter ? !c.filter.has(Number(gameId)) : c.topics) continue;
    send(c, data);
  }
}

// A game's video changed (its camera started or stopped, a replay is ready): open pages of the
// game load their video player again. Nothing about the score changed, so it isn't a game update.
function publishVideo(gameId) {
  const id = Number(gameId);
  const data = `event: video\ndata: ${JSON.stringify({ id })}\n\n`;
  for (const c of clients) {
    if (c.filter ? !c.filter.has(id) : c.topics) continue;
    send(c, data);
  }
}

// Generic channel (e.g. the live draft): sends `event: <name>` to clients that asked for the topic.
function publishTopic(topic, name, payload) {
  const data = `event: ${name}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const c of clients) {
    if (!c.topics || !c.topics.has(topic)) continue;
    send(c, data);
  }
}

const ping = setInterval(() => {
  for (const c of clients) send(c, `: ping ${Date.now()}\n\n`);
}, 25000);
ping.unref();

function clientCount() { return clients.size; }

module.exports = { gameState, subscribe, publish, onPublish, onChange, publishVideo, publishTopic, clientCount, getSettings, MAX_CLIENTS };

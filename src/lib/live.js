'use strict';
// Real-time hub: Server-Sent Events push every scoring change to browsers instantly.
const { get, all } = require('../db');
const { getSettings } = require('./settings');
const { teamsMap } = require('./stats');
const { teamLogoUrl } = require('./logo');
const { statusText, periodLabel, clockRemaining, fmtTime, fmtDate } = require('./format');

const clients = new Set();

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
  res.write('retry: 3000\n\n');
  const client = { res, filter: gameIds && gameIds.size ? gameIds : null, topics: topics && topics.size ? topics : null };
  clients.add(client);
  req.on('close', () => clients.delete(client));
}

function publish(gameId, extra) {
  const st = gameState(gameId);
  if (!st) return;
  if (extra) st.event = extra;
  const data = `event: game\ndata: ${JSON.stringify(st)}\n\n`;
  for (const c of clients) {
    if (c.filter ? !c.filter.has(Number(gameId)) : c.topics) continue;
    try { c.res.write(data); } catch { clients.delete(c); }
  }
}

// Generic channel (e.g. the live draft): sends `event: <name>` to clients that asked for the topic.
function publishTopic(topic, name, payload) {
  const data = `event: ${name}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const c of clients) {
    if (!c.topics || !c.topics.has(topic)) continue;
    try { c.res.write(data); } catch { clients.delete(c); }
  }
}

const ping = setInterval(() => {
  for (const c of clients) {
    try { c.res.write(`: ping ${Date.now()}\n\n`); } catch { clients.delete(c); }
  }
}, 25000);
ping.unref();

function clientCount() { return clients.size; }

module.exports = { gameState, subscribe, publish, publishTopic, clientCount, getSettings };

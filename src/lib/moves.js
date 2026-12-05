'use strict';
// Roster moves for the Transactions page. Recorded when the league office or a team adds, calls up,
// releases or moves one player in the current season. Imports and season roll-overs are not moves.
const { all, get, run, insert } = require('../db');
const fmt = require('./format');
const { getSettings, currentSeason } = require('./settings');

const today = () => fmt.todayISO(getSettings().timezone);
const LIVE = ['released', 'traded'];   // roster statuses that mean "not on the team"

function record({ seasonId, teamId, playerId, kind, otherTeamId = null, userId = null }) {
  const cur = currentSeason();
  if (!cur || cur.id !== seasonId) return;   // fixing an old season's roster isn't news
  insert('roster_moves', { season_id: seasonId, team_id: teamId, player_id: playerId, kind, other_team_id: otherTeamId, date: today(), created_at: Date.now(), created_by: userId });
}

// A player put on a roster: added, or called up as an affiliate (AP).
function joined({ seasonId, teamId, playerId, status, userId, otherTeamId = null }) {
  if (LIVE.includes(status)) return;
  record({ seasonId, teamId, playerId, kind: otherTeamId ? 'moved' : status === 'AP' ? 'ap' : 'added', otherTeamId, userId });
}

// A player taken off a roster. Taken off the same day they were put on it, it was a mistake put
// right: the earlier entry goes, and nothing is listed.
function left({ seasonId, teamId, playerId, userId }) {
  const same = get(`SELECT id FROM roster_moves WHERE season_id = ? AND team_id = ? AND player_id = ? AND kind IN ('added', 'ap', 'moved') AND date = ?
    ORDER BY id DESC LIMIT 1`, seasonId, teamId, playerId, today());
  if (same) return run('DELETE FROM roster_moves WHERE id = ?', same.id);
  record({ seasonId, teamId, playerId, kind: 'released', userId });
}

// What a roster status change means: from off the team to on it, or the other way.
function statusChanged({ seasonId, teamId, playerId, from, to, userId }) {
  const was = !LIVE.includes(from), now = !LIVE.includes(to);
  if (!was && now) joined({ seasonId, teamId, playerId, status: to, userId });
  else if (was && !now && to === 'released') left({ seasonId, teamId, playerId, userId });
}

function text(m) {
  if (m.kind === 'ap') return 'Added as an affiliate player (AP)';
  if (m.kind === 'released') return 'Released';
  if (m.kind === 'moved') return m.other ? `Moved from the ${m.other.city} ${m.other.name}` : 'Moved from another team';
  return 'Added to the roster';
}

function list({ seasonId, teamId, playerId, limit = 200 } = {}) {
  const where = [], p = [];
  if (seasonId) { where.push('m.season_id = ?'); p.push(seasonId); }
  if (teamId) { where.push('(m.team_id = ? OR m.other_team_id = ?)'); p.push(teamId, teamId); }
  if (playerId) { where.push('m.player_id = ?'); p.push(playerId); }
  const teams = require('./stats').teamsMap().map;
  return all(`SELECT m.*, p.first_name, p.last_name, p.position FROM roster_moves m JOIN players p ON p.id = m.player_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY m.date DESC, m.id DESC LIMIT ?`, ...p, limit)
    .map(m => { const x = { ...m, team: teams.get(m.team_id) || null, other: m.other_team_id ? teams.get(m.other_team_id) || null : null, name: `${m.first_name} ${m.last_name}` }; x.text = text(x); return x; });
}

module.exports = { record, joined, left, statusChanged, list, text };

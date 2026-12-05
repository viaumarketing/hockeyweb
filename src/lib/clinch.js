'use strict';
// Clinched and eliminated: the teams sure of a playoff spot (x), of first place in their division
// (y) or conference (z), and the teams that can no longer make the playoffs (e).
//
// Worked out from the standings and the games each team has left, so a mark never has to be taken
// back. A team has clinched when it makes the playoffs even after losing every game it has left
// while every other team wins all of theirs; it's out when winning every game it has left isn't
// enough even if every other team loses all of theirs. A team that could finish level with it on
// the first ranking item counts as ahead of it for clinching and behind it for elimination: who
// wins a tiebreaker isn't known until the games are played. Once the regular season is over, the
// final standings decide, and once the playoffs have started, the teams in them.
//
// The games left are the regular-season games on the schedule that aren't final or cancelled.
// When the schedule doesn't have the whole season yet, the season's games per team (Standings &
// Tiebreakers in the office) counts the rest.

const { all, get, seasonVersion } = require('../db');
const { getSettings } = require('./settings');
const st = require('./stats');
const po = require('./playoffs');

const TITLES = {
  z: 'Clinched first place in the conference',
  y: 'Clinched first place in the division',
  x: 'Clinched a playoff spot',
  e: 'Eliminated from the playoffs',
};
const FIRST = 'Clinched first place';   // y, in a league of one division
const ORDER = ['z', 'y', 'x', 'e'];

// The lowest and highest a team can finish on the item that ranks the standings, with `left`
// games to play, on the scale the standings compare (see TIEBREAKERS in stats.js). null when it
// can't be known before the games are played (goal differential, say).
function limits(key, r, left, s) {
  const most = Math.max(s.points_win, s.points_otl, s.points_sol, s.points_tie, 0);
  switch (key) {
    case 'pts': return [r.pts, r.pts + left * most];
    case 'pct': {
      const n = r.gp + left, pw = s.points_win || 1;
      // losing every game left is the lowest; winning them all the highest, whatever is played
      return n ? [Math.round(r.pts / (n * pw) * 1e6), Math.round((r.pts + left * most) / (n * pw) * 1e6)] : [0, 0];
    }
    case 'w': case 'rw': case 'row': return [r[key], r[key] + left];
    case 'l': return [-(r.l + left), -r.l];   // fewest regulation losses
    default: return null;
  }
}

// The teams that make the playoffs if the standings finish in this order (team ids, best first),
// by the same rules as the playoff picture (playoffs.plan).
function qualifiers(order, f, info, hasConf) {
  const inn = new Set();
  const conf = id => (hasConf ? info.get(id).conf : '');
  const top = (group, n) => {
    const seen = new Map();
    for (const id of order) {
      const k = group(id), c = seen.get(k) || 0;
      if (c < n) inn.add(id);
      seen.set(k, c + 1);
    }
  };
  if (f.qualify === 'division' || f.qualify === 'wildcard') top(id => info.get(id).div, f.per_group);
  else if (f.qualify === 'conference') top(conf, f.per_group);
  else top(() => '', f.total);
  if (f.qualify === 'wildcard') {
    const leaders = new Set(inn), seen = new Map();
    for (const id of order) {
      if (leaders.has(id)) continue;
      const k = conf(id), c = seen.get(k) || 0;
      if (c < f.wildcards) inn.add(id);
      seen.set(k, c + 1);
    }
  }
  return inn;
}

// The marks, from:
//   rows        the standings, best first (stats.standings)
//   left        Map team id → games it has left
//   info        Map team id → { div, conf, divFirst, confFirst } (first in the final standings)
//   hasConf     the league has conferences; oneDivision: it has a single division
//   f           the playoff format; s: the league's settings (points); key: what ranks the standings
//   over        no team has a game left
//   inPlayoffs  Set of the teams in the playoffs when that's known (bracket made, or season over)
function decide({ rows, left, info, hasConf, oneDivision, f, s, key, over, inPlayoffs }) {
  const marks = new Map();
  const ids = rows.map(r => r.team.id);
  if (ids.length < 2) return marks;
  // every team makes the playoffs: the bracket's teams once known (the format may have changed
  // since), or else the format (the number who qualify doesn't depend on the order)
  const allIn = inPlayoffs ? ids.every(id => inPlayoffs.has(id)) : qualifiers(ids, f, info, hasConf).size >= ids.length;
  let lim = null;
  if (!over) {
    lim = new Map();
    for (const r of rows) {
      const b = limits(key, r, left.get(r.team.id) || 0, s);
      if (!b) { lim = null; break; }
      lim.set(r.team.id, b);
    }
  }
  // the standings as they would finish for team t: t at its lowest and every other team at its
  // highest (worst), or the other way round (best). Teams level with t go ahead of it in the worst
  // case and behind it in the best.
  const finish = (t, worst) => {
    const v = id => lim.get(id)[(id === t) === worst ? 0 : 1];
    return [...ids].sort((a, b) => v(b) - v(a) || (a === t ? (worst ? 1 : -1) : b === t ? (worst ? -1 : 1) : 0));
  };
  const firstIn = (order, t, group) => order.find(id => group(id) === group(t)) === t;
  for (const t of ids) {
    let isIn = false, isOut = false, divFirst = false, confFirst = false;
    if (over) {
      divFirst = !!info.get(t).divFirst;
      confFirst = !!info.get(t).confFirst;
    } else if (lim) {
      const worst = finish(t, true);
      divFirst = firstIn(worst, t, id => info.get(id).div);
      confFirst = firstIn(worst, t, id => info.get(id).conf);
      if (!inPlayoffs) {
        isIn = qualifiers(worst, f, info, hasConf).has(t);
        isOut = !isIn && !qualifiers(finish(t, false), f, info, hasConf).has(t);
      }
    }
    if (inPlayoffs) { isIn = inPlayoffs.has(t); isOut = !isIn; }
    // first place counts once the team is sure of the playoffs (or everyone makes them)
    const sure = isIn || allIn;
    let m = null;
    if (sure && hasConf && confFirst) m = 'z';
    else if (sure && divFirst) m = 'y';
    else if (isIn && !allIn) m = 'x';
    else if (isOut) m = 'e';
    if (m) marks.set(t, { mark: m, title: m === 'y' && oneDivision ? FIRST : TITLES[m] });
  }
  return marks;
}

// Regular-season games each team has left: on the schedule, or still to be added when the season's
// games per team says so.
function gamesLeft(seasonId, rows) {
  const left = new Map(rows.map(r => [r.team.id, 0]));
  for (const g of all("SELECT home_team_id AS h, away_team_id AS a FROM games WHERE season_id = ? AND game_type = 'regular' AND status NOT IN ('final', 'cancelled')", seasonId)) {
    for (const id of [g.h, g.a]) if (left.has(id)) left.set(id, left.get(id) + 1);
  }
  const n = Number((get('SELECT games_per_team FROM seasons WHERE id = ?', seasonId) || {}).games_per_team) || 0;
  if (n > 0) for (const r of rows) left.set(r.team.id, Math.max(left.get(r.team.id), n - r.gp));
  return left;
}

// Everything about a season's race: { marks, left, over, started, exact }. exact: the standings
// are ranked by something a team's games left can be counted for (points, wins...), so marks can
// show before the season is over.
function status(seasonId) {
  return st.memo(`clinch:${seasonId}`, () => {
    const s = getSettings(), sd = st.standings(seasonId), rows = sd.rows;
    const info = new Map();
    for (const d of sd.byDivision) d.rows.forEach((r, i) => info.set(r.team.id, { div: d.key, divFirst: i === 0 }));
    for (const c of sd.byConference) c.rows.forEach((r, i) => Object.assign(info.get(r.team.id), { conf: c.key, confFirst: i === 0 }));
    const left = gamesLeft(seasonId, rows);
    // over: every game played (a season with no games yet hasn't started, it isn't over)
    const over = rows.some(r => r.gp > 0) && rows.every(r => !left.get(r.team.id));
    const started = !!get('SELECT 1 FROM playoffs WHERE season_id = ?', seasonId);
    const f = po.getFormat(s);
    let inPlayoffs = null;
    if (started) inPlayoffs = new Set(all('SELECT team_id FROM playoff_teams WHERE season_id = ?', seasonId).map(x => x.team_id));
    else if (over) inPlayoffs = new Set(po.plan(seasonId, f).groups.flatMap(g => g.teams.map(t => t.team.id)));
    const marks = decide({ rows, left, info, hasConf: sd.hasConferences, oneDivision: sd.byDivision.length < 2, f, s, key: sd.primary, over, inPlayoffs });
    return { marks, left, over, started, exact: !!limits(sd.primary, { pts: 0, gp: 0, w: 0, rw: 0, row: 0, l: 0 }, 0, s) };
  }, seasonVersion(seasonId));
}

const NONE = new Map();
// The marks to show (none when the league has turned them off): Map team id → { mark, title }
function marks(seasonId) {
  if (getSettings().clinch_marks === '0') return NONE;
  return status(seasonId).marks;
}

// The legend for the marks present, in order: [[letter, title]]
function legend(m) {
  const seen = new Map();
  for (const x of m.values()) if (!seen.has(x.mark)) seen.set(x.mark, x.title);
  return ORDER.filter(k => seen.has(k)).map(k => [k, seen.get(k)]);
}

module.exports = { TITLES, FIRST, limits, qualifiers, decide, gamesLeft, status, marks, legend };

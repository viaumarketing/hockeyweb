'use strict';
// Game recaps. When a game goes final, the site writes a news story about it from the game sheet:
// the result, who scored, the goalies, the three stars, the standings or the playoff series and
// what's next. The league office publishes it (or the site publishes it right away: Settings on
// the News page). While a story is as the site wrote it, the site keeps it right when the game
// sheet is corrected; once someone edits it, it is theirs and the site leaves it alone. A recap the
// office deletes isn't written again unless the office asks for one on the game's page.
//
// The site writes recaps from its own sentences, or Claude writes them (an Anthropic API key, see
// claude.js); when Claude can't, the site's own text is used and the game page says why.
const crypto = require('crypto');
const { get, all, run, insert, update, tx } = require('../db');
const fmt = require('./format');
const st = require('./stats');
const { getSettings } = require('./settings');
const live = require('./live');
const milestones = require('./milestones');

const MODES = ['draft', 'publish', 'off'];
function config(s = getSettings()) {
  return { mode: MODES.includes(s.recaps) ? s.recaps : 'draft', writer: s.recap_writer === 'claude' ? 'claude' : 'template' };
}

const sha = s => crypto.createHash('sha1').update(s).digest('hex');
const norm = v => String(v == null ? '' : v).replace(/\r\n?/g, '\n').trim();
// what the site wrote: a story that no longer matches has been edited (a browser sends a story back
// with \r\n line ends, so saving it unchanged isn't an edit)
const storyHash = n => sha(JSON.stringify([norm(n.title), norm(n.summary), norm(n.body), norm(n.image_url)]));

// ---------------------------------------------------------------------------
// The facts: everything a recap says, from the game sheet. Nothing that changes after the game
// (later games, today's date) goes in, so a recap only changes when its own game does.
// ---------------------------------------------------------------------------
// games in the order they were played
const order = x => `${x.date} ${x.time || '99:99'} ${String(x.id).padStart(10, '0')}`;

function recordThrough(g, teamId) {
  const r = { w: 0, l: 0, otl: 0, sol: 0, t: 0 };
  const me = order(g);
  for (const x of all(`SELECT id, date, time, home_team_id, away_team_id, home_score, away_score, final_type FROM games
    WHERE season_id = ? AND game_type = ? AND status = 'final' AND (home_team_id = ? OR away_team_id = ?)`, g.season_id, g.game_type, teamId, teamId)) {
    if (order(x) > me) continue;
    const mine = x.home_team_id === teamId ? x.home_score : x.away_score, theirs = x.home_team_id === teamId ? x.away_score : x.home_score;
    if (mine > theirs) r.w++;
    else if (mine === theirs) r.t++;
    else if (x.final_type === 'OT') r.otl++;
    else if (x.final_type === 'SO') r.sol++;
    else r.l++;
  }
  return r;
}

function seriesThrough(g) {
  const sr = g.series_id ? get('SELECT * FROM playoff_series WHERE id = ?', g.series_id) : null;
  if (!sr || !sr.low_team_id) return null;
  const me = order(g), wins = { home: 0, away: 0 };
  for (const x of all("SELECT * FROM games WHERE series_id = ? AND status = 'final'", sr.id)) {
    if (order(x) > me || x.home_score === x.away_score) continue;
    const w = x.home_score > x.away_score ? x.home_team_id : x.away_team_id;
    if (w === g.home_team_id) wins.home++; else if (w === g.away_team_id) wins.away++;
  }
  return { bestOf: sr.best_of, need: Math.ceil(sr.best_of / 2), round: sr.round_name || '', home: wins.home, away: wins.away };
}

function facts(gameId, madeAt = Date.now()) {
  const d = st.gameDetail(Number(gameId));
  if (!d || d.game.status !== 'final' || !d.home || !d.away) return null;
  const g = d.game, s = getSettings();
  const team = t => ({ id: t.id, city: t.city || '', name: t.name || '', abbr: t.abbr || '' });
  const who = p => (p ? { id: p.id, name: p.name, last: p.last } : null);
  const side = id => (id === g.home_team_id ? 'home' : 'away');
  const goals = d.goals.map(x => ({
    side: side(x.team_id), period: x.period, elapsed: x.elapsed, time: x.time, strength: x.strength || 'EV', en: !!x.emptyNet,
    scorer: who(x.scorer), a1: who(x.a1), a2: who(x.a2),
    n: (x.counts || {}).g || null, n1: (x.counts || {}).a1 || null, n2: (x.counts || {}).a2 || null,
    gwg: !!x.gwg, after: { home: x.homeScore, away: x.awayScore },
  }));
  const goalies = d.goalies.filter(r => r.player).map(r => ({ side: side(r.team_id), player: who(r.player), sa: r.sa, ga: r.ga, sv: r.sv, decision: r.decision || null, so: !!r.so }));
  const stars = d.stars.map((x, i) => (x ? { rank: i + 1, player: who(x), side: x.team ? side(x.team.id) : null, g: x.line ? x.line.g : 0, a: x.line ? x.line.a : 0 } : null)).filter(Boolean);
  // what players reached in the game: a career total (a first goal, a 100th point) or a big night
  const ms = milestones.collapse(milestones.forGame(g)).map(m => ({
    side: side(m.team_id), player: who(m.player), kind: m.kind, stat: m.stat, n: m.n, label: m.label, period: m.period || null, time: m.period ? fmt.mmss(m.elapsed) : null,
  }));
  const next = teamId => {
    const x = get(`SELECT * FROM games WHERE season_id = ? AND (home_team_id = ? OR away_team_id = ?) AND id != ? AND status != 'cancelled'
      AND (date > ? OR (date = ? AND COALESCE(time, '99:99') > COALESCE(?, '99:99'))) ORDER BY date, time, id LIMIT 1`, g.season_id, teamId, teamId, g.id, g.date, g.date, g.time);
    if (!x) return null;
    const opp = st.teamsMap().map.get(x.home_team_id === teamId ? x.away_team_id : x.home_team_id);
    return { date: x.date, time: x.time || null, home: x.home_team_id === teamId, opp: opp ? team(opp) : null };
  };
  const made = fmt.localParts(madeAt, s.timezone).date;
  const ago = Math.round((fmt.parseISO(made) - fmt.parseISO(g.date)) / 86400000);
  return {
    id: g.id, type: g.game_type, final: g.final_type || 'REG',
    date: g.date, time: g.time || null, recent: ago >= 0 && ago <= 6, venue: g.venue || '', attendance: g.attendance || null,
    home: team(d.home), away: team(d.away), score: { home: g.home_score, away: g.away_score },
    shots: { home: d.shotTotals[g.home_team_id] || 0, away: d.shotTotals[g.away_team_id] || 0 },
    pp: { home: d.ppOpp[g.home_team_id] || 0, away: d.ppOpp[g.away_team_id] || 0 },
    periodLen: fmt.periodLengthSec(1, g.game_type, s),
    goals, goalies, stars, milestones: ms,
    records: g.game_type === 'regular' ? { home: recordThrough(g, g.home_team_id), away: recordThrough(g, g.away_team_id) } : null,
    points: { otl: s.points_otl, sol: s.points_sol },
    series: g.game_type === 'playoff' ? seriesThrough(g) : null,
    next: { home: next(g.home_team_id), away: next(g.away_team_id) },
    league: s.league_short || s.league_name,
  };
}

// ---------------------------------------------------------------------------
// The site's own recap: a headline, a one-line summary and the story, from the facts
// ---------------------------------------------------------------------------
const NUM = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
const ORD = ['', 'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth'];
const num = n => (n >= 0 && n < 10 ? NUM[n] : String(n));
const nth = n => (n > 0 && n < 10 ? ORD[n] : fmt.ordinal(n));
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
const poss = s => (/s$/i.test(s) ? `${s}'` : `${s}'s`);
const and = a => (a.length <= 2 ? a.join(' and ') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`);
const plural = (n, one, many) => `${num(n)} ${n === 1 ? one : many}`;
const MONTHS = ['Jan.', 'Feb.', 'March', 'April', 'May', 'June', 'July', 'Aug.', 'Sept.', 'Oct.', 'Nov.', 'Dec.'];
const STRENGTH = { PP: 'power-play', SH: 'short-handed', PS: 'penalty-shot', EN: 'empty-net' };
const MS_NOUN = { goals: 'goal', assists: 'assist', points: 'point', gp: 'game', wins: 'win', shutouts: 'shutout' };
const VERBS = { close: ['edged', 'held off', 'slipped past'], win: ['beat', 'defeated', 'downed'], rout: ['routed', 'rolled past', 'cruised past'] };

// how a team is named: "the Halifax Hawks" first, "the Hawks" after. A name like "Hawks" takes
// "beat" in a headline, "Lightning" takes "beats".
function names(t) {
  const nick = t.name || t.city || t.abbr, full = [t.city, t.name].filter(Boolean).join(' ') || nick;
  const the = x => (/^the\s/i.test(x) ? x : `the ${x}`);
  return { ...t, nick, full: the(full), the: the(nick), many: /[^s]s$/i.test(nick), place: t.city || nick };
}
const verb = (t, many, one) => (t.many ? many : one);

function periodName(p) {
  if (p <= 3) return `${ORD[p]} period`;
  return p === 4 ? 'overtime' : `${nth(p - 3)} overtime`;
}

function write(f) {
  const T = { home: names(f.home), away: names(f.away) };
  if (T.home.place === T.away.place) { T.home.place = T.home.nick; T.away.place = T.away.nick; }
  const other = x => (x === 'home' ? 'away' : 'home');
  const tie = f.score.home === f.score.away;
  const ws = tie ? 'home' : f.score.home > f.score.away ? 'home' : 'away', ls = other(ws);
  const W = T[ws], L = T[ls], wsc = f.score[ws], lsc = f.score[ls], sc = `${wsc}-${lsc}`, margin = wsc - lsc;
  const day = f.recent
    ? `${fmt.DAYS[fmt.dayOfWeek(f.date)]}${!f.time ? '' : f.time >= '17:00' ? ' night' : f.time >= '12:00' ? ' afternoon' : ' morning'}`
    : `on ${MONTHS[fmt.parseISO(f.date).getUTCMonth()]} ${fmt.parseISO(f.date).getUTCDate()}`;
  const where = ws === 'home' ? 'at home' : 'on the road';
  const goals = f.goals, saves = new Map(f.goalies.map(x => [x.player.id, x]));

  // a player is named in full the first time, by last name after (in full again if a teammate or
  // an opponent has the same last name)
  const lasts = new Map();
  for (const p of [...goals.flatMap(x => [x.scorer, x.a1, x.a2]), ...f.goalies.map(x => x.player), ...f.stars.map(x => x.player), ...(f.milestones || []).map(x => x.player)]) {
    if (p) lasts.set(p.last, (lasts.get(p.last) || new Set()).add(p.id));
  }
  const seen = new Set();
  const nm = p => { const first = !seen.has(p.id); seen.add(p.id); return first || lasts.get(p.last).size > 1 ? p.name : p.last; };
  const subj = x => (x.scorer ? nm(x.scorer) : T[x.side].the);
  const left = x => f.periodLen - x.elapsed;
  const when = x => {
    if (x.period > 3) return `${x.time} into ${periodName(x.period)}`;
    const r = left(x);
    if (r < 1) return `at the end of the ${periodName(x.period)}`;
    if (r <= 120) return `with ${r < 60 ? plural(r, 'second', 'seconds') : fmt.mmss(r)} left in the ${periodName(x.period)}`;
    return `${x.time} into the ${periodName(x.period)}`;
  };
  const how = x => (x.strength === 'PP' ? ' on the power play' : x.strength === 'SH' ? ' short-handed' : x.strength === 'PS' ? ' on a penalty shot' : x.en ? ' into an empty net' : '');

  // the winners' players who stood out, best first
  const lines = new Map();
  for (const x of goals) {
    const L1 = p => { if (!lines.has(p.id)) lines.set(p.id, { p, side: x.side, g: 0, a: 0 }); return lines.get(p.id); };
    if (x.scorer) L1(x.scorer).g++;
    for (const a of [x.a1, x.a2]) if (a) L1(a).a++;
  }
  const pts = side => [...lines.values()].filter(r => r.side === side).sort((a, b) => b.g - a.g || (b.g + b.a) - (a.g + a.a));
  const line = (g, a) => and([g ? (g === 1 ? 'a goal' : plural(g, 'goal', 'goals')) : '', a ? (a === 1 ? 'an assist' : plural(a, 'assist', 'assists')) : ''].filter(Boolean));
  const winG = f.goalies.filter(x => x.side === ws), losG = f.goalies.filter(x => x.side === ls);
  const starter = winG.find(x => x.decision === 'W') || winG[0];
  const shutout = !tie && lsc === 0 && starter && starter.so ? starter : null;
  const otGoal = f.final === 'OT' ? goals.find(x => x.period > 3 && x.side === ws) : null;
  let down = null;   // the winners' biggest deficit
  for (const x of goals) {
    const d = x.after[ls] - x.after[ws];
    if (!tie && d >= 2 && (!down || d > down.d)) down = { d, x };
  }
  const series = f.series;
  const done = series && (series[ws] >= series.need);

  // the winners' players the headline and the story are about
  const stand = [];
  for (const r of pts(ws)) {
    if (r.g >= 3) stand.push({ p: r.p, hat: r.g === 3, g: r.g, a: r.a, what: r.g === 3 ? 'had a hat trick' : `scored ${num(r.g)} goals`, now: r.g === 3 ? 'has a hat trick' : `scores ${num(r.g)}` });
    else if (r.g === 2) stand.push({ p: r.p, g: 2, a: r.a, what: r.a ? `scored twice and added ${line(0, r.a)}` : 'scored twice', now: 'scores twice', both: r.a ? null : 'score twice' });
    else if (r.g + r.a >= 3) stand.push({ p: r.p, g: r.g, a: r.a, what: `had ${line(r.g, r.a)}`, now: `has ${line(r.g, r.a)}` });
  }
  if (starter && !shutout && starter.sv >= 30) stand.push({ p: starter.player, goalie: true, what: `made ${starter.sv} saves`, now: `makes ${starter.sv} saves` });
  const top = tie ? [] : stand.filter(x => !otGoal || !otGoal.scorer || x.p.id !== otGoal.scorer.id).slice(0, 2);

  // ---- the headline ----
  const pick = list => list[f.id % list.length];
  const lastOf = p => (lasts.get(p.last).size > 1 ? p.name : p.last);
  let title;
  if (tie) title = `${T.away.nick} and ${T.home.nick} tie ${sc}`;
  else if (done && series.bestOf > 1) title = `${W.nick} ${verb(W, 'eliminate', 'eliminates')} ${L.nick}, ${verb(W, 'win', 'wins')} series ${series[ws]}-${series[ls]}`;
  else if (f.final === 'SO') title = `${W.nick} ${verb(W, 'win', 'wins')} shootout over ${L.nick}, ${sc}`;
  else if (otGoal && otGoal.scorer) title = `${poss(lastOf(otGoal.scorer))} overtime goal lifts ${W.nick} past ${L.nick}`;
  else if (f.final === 'OT') title = `${W.nick} ${verb(W, 'edge', 'edges')} ${L.nick} ${sc} in overtime`;
  else if (shutout) title = `${lastOf(shutout.player)} blanks ${L.nick} as ${W.nick} ${verb(W, 'win', 'wins')} ${sc}`;
  else if (top[0] && top[0].hat) title = `${poss(lastOf(top[0].p))} hat trick leads ${W.nick} past ${L.nick}`;
  else if (down) title = `${W.nick} ${verb(W, 'rally', 'rallies')} past ${L.nick} ${sc}`;
  else if (margin >= 4) title = `${W.nick} ${verb(W, 'roll', 'rolls')} past ${L.nick} ${sc}`;
  else if (top[0] && top[0].g === 2) title = `${lastOf(top[0].p)} scores twice as ${W.nick} ${verb(W, 'beat', 'beats')} ${L.nick} ${sc}`;
  else title = `${W.nick} ${margin === 1 ? verb(W, 'edge', 'edges') : pick([verb(W, 'beat', 'beats'), verb(W, 'top', 'tops'), verb(W, 'down', 'downs')])} ${L.nick} ${sc}`;
  if (series && !done && !tie && series.bestOf > 1 && title.length < 52) {
    const a = series[ws], b = series[ls];
    title += a === b ? `, ${verb(W, 'even', 'evens')} series` : a > b ? `, ${verb(W, 'lead', 'leads')} series ${a}-${b}` : '';
  }

  // ---- the summary: the final score and who stood out ----
  const sum = [];
  if (otGoal && otGoal.scorer) sum.push(`${lastOf(otGoal.scorer)} wins it ${otGoal.time} into ${periodName(otGoal.period)}`);
  if (shutout) sum.push(`${lastOf(shutout.player)} ${shutout.sv ? `makes ${shutout.sv} saves for the shutout` : 'posts the shutout'}`);
  const two = top.slice(0, sum.length ? 1 : 2);
  if (two.length === 2 && two[0].both && two[0].now === two[1].now) sum.push(`${lastOf(two[0].p)} and ${lastOf(two[1].p)} each ${two[0].both}`);
  else for (const x of two) sum.push(`${lastOf(x.p)} ${x.now}`);
  if (series && series.bestOf > 1 && !tie) {
    const a = series[ws], b = series[ls];
    sum.push(done ? `${W.nick} ${verb(W, 'win', 'wins')} the series ${a}-${b}` : a === b ? `series tied ${a}-${b}` : `${(a > b ? W : L).nick} ${verb(a > b ? W : L, 'lead', 'leads')} the series ${Math.max(a, b)}-${Math.min(a, b)}`);
  }
  const final = `Final${f.final === 'REG' ? '' : `/${f.final}`}: ${T.away.place} ${f.score.away}, ${T.home.place} ${f.score.home}.`;
  const summary = sum.length ? `${final} ${cap(sum.join(', '))}.` : final;

  // ---- the story ----
  const P = [];
  const told = new Set();   // goalies whose saves the story has given
  const said = x => { if (x.goalie) told.add(x.p.id); return `${nm(x.p)} ${x.what}`; };
  const who = list => (list.length === 2 && list[0].what === list[1].what && !list[0].goalie
    ? `${nm(list[0].p)} and ${nm(list[1].p)} each ${list[0].what}` : list.length === 2 && / and /.test(list[0].what + list[1].what)
      ? `${said(list[0])}, and ${said(list[1])}` : and(list.map(said)));
  let lede, more = top;   // more: the players who stood out, in a sentence after the lede
  if (tie) lede = `${cap(T.away.full)} and ${T.home.full} played to a ${sc} tie ${day}.`;
  else if (f.final === 'SO') lede = `${cap(W.full)} beat ${L.full} ${sc} in a shootout ${where} ${day}.`;
  else if (otGoal && otGoal.scorer) lede = `${nm(otGoal.scorer)} scored ${otGoal.time} into ${periodName(otGoal.period)}${how(otGoal)} to give ${W.full} a ${sc} win over ${L.full} ${day}.`;
  else if (f.final === 'OT') lede = `${cap(W.full)} beat ${L.full} ${sc} in overtime ${where} ${day}.`;
  else if (shutout) {
    told.add(shutout.player.id);
    lede = `${nm(shutout.player)} ${shutout.sv ? `made ${plural(shutout.sv, 'save', 'saves')} for the shutout` : 'posted the shutout'} as ${W.full} blanked ${L.full} ${sc} ${where} ${day}.`;
  } else {
    const v = pick(VERBS[margin === 1 ? 'close' : margin >= 4 ? 'rout' : 'win']);
    const long = top.some(x => / and /.test(x.what)) && top.length > 1;
    lede = top.length && !long ? `${who(top)} as ${W.full} ${v} ${L.full} ${sc} ${where} ${day}.` : `${cap(W.full)} ${v} ${L.full} ${sc} ${where} ${day}.`;
    if (long) lede += ` ${who(top)}.`;
    more = [];
  }
  if (more.length) lede += ` ${who(more)} for ${W.the}.`;
  P.push(lede);

  // how the game went
  const flow = [];
  const g0 = goals[0];
  const gw = f.final === 'REG' && !tie ? goals.find(x => x.gwg) : null;
  if (g0 && !(goals.length === 1 && g0.period > 3)) {
    const before = g0.period === 2 ? 'After a scoreless first period, ' : g0.period === 3 ? 'After two scoreless periods, ' : '';
    flow.push(`${before}${before ? subj(g0) : cap(subj(g0))} opened the scoring ${when(g0)}${how(g0)}${gw === g0 ? ', and that goal stood as the winner' : ''}.`);
  }
  const at = p => goals.filter(x => x.period <= p).reduce((s, x) => { s[x.side]++; return s; }, { home: 0, away: 0 });
  const state = (s, label) => {
    if (s.home === s.away) return s.home ? `the teams were tied ${s.home}-${s.away} ${label}` : `the game was scoreless ${label}`;
    const lead = s.home > s.away ? 'home' : 'away';
    return `${T[lead].the} led ${s[lead]}-${s[other(lead)]} ${label}`;
  };
  if (goals.length >= 3 && g0.period === 1) {
    const s1 = at(1), s2 = at(2), lead = s => (s.home === s.away ? null : s.home > s.away ? 'home' : 'away');
    if (s1.home === s2.home && s1.away === s2.away) flow.push(`${cap(state(s1, 'after the first period'))}, and the second period was scoreless.`);
    else if (lead(s1) && lead(s1) === lead(s2)) {
      const k = lead(s1);
      flow.push(`${cap(T[k].the)} led ${s1[k]}-${s1[other(k)]} after the first period and ${s2[k]}-${s2[other(k)]} after two.`);
    } else flow.push(`${cap(state(s1, 'after the first period'))}, and ${state(s2, 'after two')}.`);
  }
  if (down) flow.push(`${cap(W.the)} rallied from a ${down.x.after[ls]}-${down.x.after[ws]} deficit${down.x.period <= 3 ? ` in the ${periodName(down.x.period)}` : ''}.`);
  if (f.final !== 'REG') {
    const reg = goals.filter(x => x.period <= 3), last = reg[reg.length - 1];
    if (last && last.after.home === last.after.away) {
      const t = left(last) <= 120 ? when(last) : `at ${last.time} of the ${periodName(last.period)}`;
      flow.push(`${cap(subj(last))} tied it ${last.after.home}-${last.after.away}${how(last)} ${t} to force overtime.`);
    }
  }
  if (gw && gw !== g0) {
    const mine = goals.filter(x => x.side === ws && x.scorer && gw.scorer && x.scorer.id === gw.scorer.id);
    const k = mine.indexOf(gw) + 1;
    const kind = STRENGTH[gw.strength] && gw.strength !== 'EN' ? `${STRENGTH[gw.strength]} goal` : 'goal';
    flow.push(gw.scorer
      ? (k > 1 ? `${poss(nm(gw.scorer))} ${nth(k)} goal of the game, ${when(gw)}, stood as the winner.` : `${poss(nm(gw.scorer))} ${kind} ${when(gw)} stood as the winner.`)
      : `${cap(poss(W.the))} ${kind} ${when(gw)} stood as the winner.`);
  }
  const en = goals.filter(x => x.side === ws && x.en && x !== gw && x.scorer);
  if (en.length === 1) flow.push(`${nm(en[0].scorer)} sealed it with an empty-net goal ${when(en[0])}.`);
  else if (en.length > 1) flow.push(`${and(en.map(x => nm(x.scorer)))} added empty-net goals.`);
  if (flow.length) P.push(flow.join(' '));

  // the goalies, the shots and the power play
  const gp = [];
  if (f.shots.home || f.shots.away) {
    const goalie = (side, list) => {
      if (!list.length) return null;
      const a = list[0], b = list[1];
      if (b) return `${nm(a.player)} allowed ${plural(a.ga, 'goal', 'goals')} on ${plural(a.sa, 'shot', 'shots')} for ${T[side].the} before ${nm(b.player)} took over and stopped ${num(b.sv)} of ${num(b.sa)}.`;
      if (side === ws && told.has(a.player.id)) return null;   // the lede has the saves
      return side === ws && !tie ? `${nm(a.player)} made ${plural(a.sv, 'save', 'saves')} for ${T[side].the}.` : `${nm(a.player)} stopped ${num(a.sv)} of ${plural(a.sa, 'shot', 'shots')} for ${T[side].the}.`;
    };
    for (const x of [goalie(ws, winG), goalie(ls, losG)]) if (x) gp.push(x);
    const more = f.shots.home === f.shots.away ? null : f.shots.home > f.shots.away ? 'home' : 'away';
    gp.push(more ? `${cap(T[more].the)} outshot ${T[other(more)].the} ${f.shots[more]}-${f.shots[other(more)]}.` : `Shots were even at ${f.shots.home}.`);
  }
  if (f.pp.home + f.pp.away > 0) {
    const pp = side => {
      const g = goals.filter(x => x.side === side && x.strength === 'PP').length, n = f.pp[side];
      if (!n) return g ? `${T[side].the} scored ${plural(g, 'power-play goal', 'power-play goals')}` : `${T[side].the} had no power plays`;
      return `${T[side].the} went ${g}-for-${Math.max(g, n)}`;
    };
    gp.push(`On the power play, ${pp(ws)} and ${pp(ls)}.`);
  }
  if (gp.length) P.push(gp.join(' '));

  // career milestones (the story has told the big nights): a sentence for each player, three at most
  const reached = new Map();
  for (const m of f.milestones || []) {
    if (m.kind !== 'career' || !m.player) continue;
    if (!reached.has(m.player.id)) reached.set(m.player.id, { p: m.player, first: [], at: [] });
    const r = reached.get(m.player.id), po = f.type === 'playoff' ? 'playoff ' : '';
    if (m.n === 1) r.first.push(`${{ goals: 'scored', shutouts: 'posted' }[m.stat] || 'earned'} a first ${po || 'career '}${MS_NOUN[m.stat]}`);
    else if (m.stat === 'gp') r.first.push(`played a ${fmt.ordinal(m.n)} career ${po}game`);
    else r.at.push(`${num(m.n)} career ${po}${MS_NOUN[m.stat]}s`);
  }
  const ms = [...reached.values()].slice(0, 3).map(r => `${nm(r.p)} ${and([...r.first, ...(r.at.length ? [`reached ${and(r.at)}`] : [])])}.`);
  if (ms.length) P.push(ms.join(' '));

  // where it leaves them
  if (series && !tie) {
    const a = series[ws], b = series[ls], best = `best-of-${num(series.bestOf)}`;
    if (series.bestOf <= 1) { /* a one-game round */ }
    else if (done) P.push(`The win gave ${W.the} the ${best} ${series.round ? `${series.round} ` : ''}series, ${a}-${b}.`);
    else if (a === b) P.push(`The win evened the ${best} series at ${a}-${b}.`);
    else if (a > b) P.push(`The win gave ${W.the} a ${a}-${b} lead in the ${best} series.`);
    else P.push(`The win cut ${poss(L.the)} lead in the ${best} series to ${b}-${a}.`);
  } else if (f.records && !tie) {
    const rec = r => `${r.w}-${r.l}-${r.otl}-${r.sol}`;
    const pt = f.final === 'OT' ? f.points.otl : f.final === 'SO' ? f.points.sol : 0;
    P.push(`The win moved ${W.the} to ${rec(f.records[ws])}. ${cap(L.the)} ${pt ? `earned ${pt === 1 ? 'a point' : `${num(pt)} points`} and moved to` : 'fell to'} ${rec(f.records[ls])}.`);
  }

  // the rest is the same whoever writes the story: the stars, what's next, the scoring
  const story = P.join('\n\n');
  P.length = 0;
  if (f.stars.length) {
    P.push(`**Three stars**\n\n${f.stars.map(x => {
      const g = saves.get(x.player.id), t = x.side ? T[x.side].place : '';
      const what = g ? (g.sa ? `${g.sv} saves` : '') : x.g || x.a ? line(x.g, x.a) : '';
      return `${x.rank}. ${x.player.name}${t ? `, ${t}` : ''}${what ? ` (${what})` : ''}`;
    }).join('\n')}`);
  }

  const nx = ['away', 'home'].map(side => {
    const n = f.next[side];
    if (!n || !n.opp) return null;
    return `${T[side].nick}: ${fmt.fmtDate(n.date)}${n.time ? `, ${fmt.fmtTime(n.time)}` : ''}, ${n.home ? 'vs.' : 'at'} ${n.opp.city || n.opp.name}`;
  }).filter(Boolean);
  if (nx.length) P.push(`**Up next:** ${nx.join(' · ')}`);

  // the scoring, period by period (not for a score typed in without its goals: there are none to list)
  const per = [];
  const listed = goals.length > 0 || f.score.home + f.score.away === (f.final === 'SO' ? 1 : 0);
  const last = listed ? Math.max(3, ...goals.map(x => x.period)) : 0;
  for (let p = 1; p <= last; p++) {
    const list = goals.filter(x => x.period === p);
    per.push(`**${cap(periodName(p))}**\n\n${list.length ? list.map(x => {
      const who = x.scorer ? `${x.scorer.name}${x.n ? ` (${x.n})` : ''}` : 'Goal';
      const as = [x.a1 && `${x.a1.name}${x.n1 ? ` (${x.n1})` : ''}`, x.a2 && `${x.a2.name}${x.n2 ? ` (${x.n2})` : ''}`].filter(Boolean);
      const str = x.en ? 'EN' : x.strength !== 'EV' ? x.strength : '';
      return `- ${T[x.side].abbr || T[x.side].place}: ${who}${as.length ? `, from ${and(as)}` : x.scorer ? ', unassisted' : ''}, ${x.time}${str ? ` (${str})` : ''}`;
    }).join('\n') : 'No scoring.'}`);
  }
  if (f.final === 'SO' && listed) per.push(`**Shootout**\n\n${W.place} won the shootout.`);
  if (per.length) P.push(`## Scoring\n\n${per.join('\n\n')}`);
  const foot = [f.venue && `Venue: ${f.venue}`, f.attendance && `Attendance: ${Number(f.attendance).toLocaleString('en-US')}`].filter(Boolean);
  P.push(`${foot.length ? `${foot.join(' · ')}\n\n` : ''}[Box score, penalties and game sheet](/games/${f.id})`);

  const tail = P.join('\n\n');
  return { title: title.slice(0, 120), summary: summary.slice(0, 300), story, tail, body: `${story}\n\n${tail}` };
}

// ---------------------------------------------------------------------------
// Keeping the story: written once the game is final, kept right while it is the site's own
// ---------------------------------------------------------------------------
const imageFor = gameId => require('./share').url(gameId) || null;
const recapOf = gameId => get('SELECT * FROM recaps WHERE game_id = ?', gameId);
const storyOf = r => (r && r.news_id ? get('SELECT * FROM news WHERE id = ?', r.news_id) : null);

// what to do about a game now: null (nothing), a reason (a string), or what writing it takes
function prepare(gameId, { create = false, force = false } = {}) {
  const g = get('SELECT id, status FROM games WHERE id = ?', gameId);
  if (!g) return null;
  const r = recapOf(gameId);
  if (g.status !== 'final') {
    // not played after all (cancelled, postponed, back on the schedule): the site's story goes.
    // A game opened again to fix the sheet keeps its story until it is final again.
    if (r && g.status !== 'live') withdraw(gameId);
    return null;
  }
  const cfg = config();
  if (!force) {
    if (!r && (!create || cfg.mode === 'off')) return null;
    if (r && !r.news_id) return 'deleted';
  }
  const n = storyOf(r);
  const madeAt = n ? r.made_at : Date.now();
  const f = facts(gameId, madeAt);
  if (!f) return null;
  const fh = sha(JSON.stringify(f));
  if (!force && n) {
    if (storyHash(n) !== r.hash) return 'edited';
    if (r.facts === fh) return 'same';
  }
  return { f, fh, r, n, cfg, madeAt };
}

function save(gameId, p, text, writer, note) {
  const fields = { title: norm(text.title).slice(0, 200), summary: norm(text.summary).slice(0, 400) || null, body: norm(text.body), image_url: imageFor(gameId) };
  const now = Date.now();
  let newsId;
  tx(() => {
    if (p.n) { update('news', p.n.id, fields); newsId = p.n.id; }
    else {
      const s = getSettings();
      let slug = fmt.slugify(fields.title) || `game-${gameId}`;
      if (get('SELECT 1 AS x FROM news WHERE slug = ?', slug)) slug += `-${p.f.date}`;
      if (get('SELECT 1 AS x FROM news WHERE slug = ?', slug)) slug += `-${gameId}`;
      newsId = insert('news', {
        ...fields, slug, team_id: null, author: `${s.league_short || s.league_name} staff`, featured: 0,
        published: p.cfg.mode === 'publish' ? 1 : 0, published_at: p.at || fmt.nowLocal(s.timezone),
      });
    }
    run(`INSERT INTO recaps (game_id, news_id, hash, facts, writer, note, made_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(game_id) DO UPDATE SET news_id = excluded.news_id, hash = excluded.hash, facts = excluded.facts, writer = excluded.writer,
      note = excluded.note, made_at = excluded.made_at, updated_at = excluded.updated_at`,
    gameId, newsId, storyHash({ ...fields }), p.fh, writer, note || null, p.madeAt, now);
  });
  return p.n ? 'updated' : 'written';
}

async function job(gameId, opts = {}) {
  const p = prepare(gameId, opts);
  if (!p || typeof p === 'string') return p;
  let text = write(p.f), writer = 'template', note = null;
  if (p.cfg.writer === 'claude') {
    try {
      text = await require('./claude').recap(p.f, text);
      writer = 'claude';
    } catch (e) {
      note = String(e.message || e).slice(0, 300);
    }
    // the game or the story may have changed while Claude was writing
    const again = prepare(gameId, opts);
    if (!again || typeof again === 'string') return again;
    if (again.fh !== p.fh) return 'changed';
    return save(gameId, again, text, writer, note);
  }
  return save(gameId, p, text, writer, note);
}

// The site's story goes (the game wasn't played, or was deleted), unless someone has edited it.
function withdraw(gameId) {
  const r = recapOf(gameId);
  if (!r) return false;
  const n = storyOf(r);
  if (n && storyHash(n) !== r.hash) return false;
  tx(() => {
    if (n) run('DELETE FROM news WHERE id = ?', n.id);
    run('DELETE FROM recaps WHERE game_id = ?', gameId);
  });
  return true;
}

// ---------------------------------------------------------------------------
// Watching the games: a recap is written a few seconds after the game goes final (the scorekeeper
// is still picking the three stars), and written again a few seconds after each change.
// ---------------------------------------------------------------------------
const DELAY = () => Math.max(0, Number(process.env.RECAP_DELAY_MS ?? 4000));
const timers = new Map();   // gameId -> { timer, create }
const chains = new Map();   // gameId -> the job running for it (one at a time per game)

function enqueue(gameId, opts) {
  const prev = chains.get(gameId) || Promise.resolve();
  const p = prev.then(() => job(gameId, opts)).catch(e => { console.error('[recap]', e); return 'failed'; })
    .finally(() => { if (chains.get(gameId) === p) chains.delete(gameId); });
  chains.set(gameId, p);
  return p;
}

function later(gameId, create) {
  const t = timers.get(gameId);
  if (t) clearTimeout(t.timer);
  const c = create || !!(t && t.create);
  const delay = DELAY() * (config().writer === 'claude' ? 4 : 1);
  const timer = setTimeout(() => { timers.delete(gameId); enqueue(gameId, { create: c }); }, delay);
  if (timer.unref) timer.unref();
  timers.set(gameId, { timer, create: c });
}

live.onChange((gameId, what) => {
  if (what && what.kind === 'final') return later(gameId, true);
  if (timers.has(gameId) || get('SELECT 1 AS x FROM recaps WHERE game_id = ?', gameId)) later(gameId, false);
});

// every recap waiting to be written, written now (tests; the server before it stops)
async function settled() {
  while (timers.size || chains.size) {
    for (const [id, t] of [...timers]) { clearTimeout(t.timer); timers.delete(id); enqueue(id, { create: t.create }); }
    await Promise.all([...chains.values()]);
  }
}

// The office asks for the recap on the game's page: written again from the game sheet (replacing
// the text, edited or not), or written for the first time.
function rewrite(gameId) { return enqueue(Number(gameId), { create: true, force: true }); }

// Recaps of the latest final games that have none, written now with the site's own text (the demo)
function backfill({ limit = 8, published = null } = {}) {
  const rows = all(`SELECT g.id FROM games g WHERE g.status = 'final' AND NOT EXISTS (SELECT 1 FROM recaps r WHERE r.game_id = g.id)
    ORDER BY g.date DESC, g.time DESC, g.id DESC LIMIT ?`, limit);
  let n = 0;
  for (const { id } of rows.reverse()) {
    const p = prepare(id, { create: true, force: true });
    if (!p || typeof p === 'string') continue;
    if (published != null) p.cfg = { ...p.cfg, mode: published ? 'publish' : 'draft' };
    // dated about when the game ended (not in the future), as if written that night
    const g = get('SELECT date, time FROM games WHERE id = ?', id), now = fmt.nowLocal(getSettings().timezone);
    const e = new Date(Date.parse(`${g.date}T${g.time || '19:00'}:00Z`) + 150 * 60000).toISOString(), at = `${e.slice(0, 10)} ${e.slice(11, 19)}`;
    p.at = at < now ? at : now;
    save(id, p, write(p.f), 'template', null);
    n++;
  }
  return n;
}

// ---------------------------------------------------------------------------
// For the pages
// ---------------------------------------------------------------------------
// the recap on a game's office page
function info(gameId) {
  const r = recapOf(Number(gameId));
  if (!r) return null;
  const n = storyOf(r);
  const edited = !!n && storyHash(n) !== r.hash;
  let behind = false;   // edited, and the game sheet has changed since the site wrote it
  if (edited) {
    const f = facts(gameId, r.made_at);
    behind = !!f && sha(JSON.stringify(f)) !== r.facts;
  }
  return { ...r, story: n, edited, behind };
}

// the published recap of a game, for its page
function published(gameId) {
  return get(`SELECT n.id, n.slug, n.title FROM recaps r JOIN news n ON n.id = r.news_id
    WHERE r.game_id = ? AND n.published = 1 AND n.published_at <= ?`, Number(gameId), fmt.nowLocal(getSettings().timezone)) || null;
}

// recaps the office hasn't published yet
function waiting() {
  return get('SELECT COUNT(*) AS n FROM recaps r JOIN news n ON n.id = r.news_id WHERE n.published = 0').n;
}

module.exports = { MODES, config, facts, write, prepare, rewrite, withdraw, settled, backfill, info, published, waiting, storyHash, recordThrough, seriesThrough };

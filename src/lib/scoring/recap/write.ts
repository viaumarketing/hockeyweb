// The site's own game recap: a headline, a one-line summary and the story, written from the facts
// of one game (facts.ts) with fixed sentences, then the part that is the same whoever writes the
// story (the three stars, what's next, the scoring by period). Pure: tested without a database.
// Ported from V1's recap writer, for any number of periods and with the shootout on the sheet.
import { DAYS_LONG, dayOfWeek, formatDay, formatTime, parseDay } from '@/lib/dates';
import { mmss } from '@/lib/hockey/format';
import { ordinal } from '@/lib/text';

export type Side = 'home' | 'away';
export interface RecapPlayer { id: number; name: string; last: string }
export interface RecapTeam { id: number; city: string; name: string; abbr: string }
export interface RecapGoal {
  side: Side;
  period: number;
  elapsed: number;
  /** elapsed in the period, m:ss */
  time: string;
  strength: string;
  en: boolean;
  scorer: RecapPlayer | null;
  a1: RecapPlayer | null;
  a2: RecapPlayer | null;
  /** season totals after the goal: "(5)" */
  n: number | null;
  n1: number | null;
  n2: number | null;
  gwg: boolean;
  after: { home: number; away: number };
}
export interface RecapGoalie { side: Side; player: RecapPlayer; sa: number; ga: number; sv: number; decision: string | null; so: boolean }
export interface RecapStar { rank: number; player: RecapPlayer; side: Side | null; g: number; a: number }
export interface RecapRecord { w: number; l: number; otl: number; sol: number; t: number }
export interface RecapSeries { bestOf: number; need: number; round: string; home: number; away: number }
export interface RecapNext { date: string; time: string | null; home: boolean; opp: RecapTeam | null }
/** What a player reached in the game: a career total ("reached 50 career points") or a big night (a hat trick). */
export interface RecapMilestone { player: RecapPlayer; side: Side; kind: 'career' | 'night'; label: string; phrase: string }
export interface RecapFacts {
  id: number;
  type: string;
  final: 'REG' | 'OT' | 'SO';
  date: string;
  time: string | null;
  /** written within a week of the game: "Saturday night" rather than "on Dec. 13" */
  recent: boolean;
  venue: string;
  attendance: number | null;
  home: RecapTeam;
  away: RecapTeam;
  /** the final score (a shootout counts as a goal for its winner) */
  score: { home: number; away: number };
  shots: { home: number; away: number };
  /** power-play chances */
  pp: { home: number; away: number };
  /** seconds in a regulation period */
  periodLen: number;
  /** regulation periods */
  regulation: number;
  goals: RecapGoal[];
  goalies: RecapGoalie[];
  stars: RecapStar[];
  /** the shootout's goals, and the shooter who decided it */
  shootout: { home: number; away: number; decider: RecapPlayer | null } | null;
  /** each team's record after the game (regular season) */
  records: { home: RecapRecord; away: RecapRecord } | null;
  points: { otl: number; sol: number; shootout: boolean };
  series: RecapSeries | null;
  next: { home: RecapNext | null; away: RecapNext | null };
  league: string;
  /** career milestones and big nights, when the league has its whole history on the site (left out when none) */
  milestones?: RecapMilestone[];
}
export interface RecapText {
  title: string;
  summary: string;
  /** the story's paragraphs (what Claude may write instead) */
  story: string;
  /** the stars, what's next and the scoring, under any story */
  tail: string;
  body: string;
}

const NUM = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
const ORD = ['', 'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth'];
const num = (n: number) => (n >= 0 && n < 10 ? NUM[n] : String(n));
const nth = (n: number) => (n > 0 && n < 10 ? ORD[n] : ordinal(n));
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const poss = (s: string) => (/s$/i.test(s) ? `${s}'` : `${s}'s`);
const and = (a: string[]) => (a.length <= 2 ? a.join(' and ') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`);
const plural = (n: number, one: string, many: string) => `${num(n)} ${n === 1 ? one : many}`;
// wire-service months
const MONTHS = ['Jan.', 'Feb.', 'March', 'April', 'May', 'June', 'July', 'Aug.', 'Sept.', 'Oct.', 'Nov.', 'Dec.'];
const STRENGTH: Record<string, string> = { PP: 'power-play', SH: 'short-handed', PS: 'penalty-shot', EN: 'empty-net' };
const VERBS = { close: ['edged', 'held off', 'slipped past'], win: ['beat', 'defeated', 'downed'], rout: ['routed', 'rolled past', 'cruised past'] };

interface Named extends RecapTeam {
  nick: string;
  full: string;
  the: string;
  /** "Hawks" beat, "Lightning" beats */
  many: boolean;
  place: string;
}

// "the Halifax Hawks" first, "the Hawks" after
function names(t: RecapTeam): Named {
  const nick = t.name || t.city || t.abbr;
  const full = [t.city, t.name].filter(Boolean).join(' ') || nick;
  const the = (x: string) => (/^the\s/i.test(x) ? x : `the ${x}`);
  return { ...t, nick, full: the(full), the: the(nick), many: /[^s]s$/i.test(nick), place: t.city || nick };
}
const verb = (t: Named, many: string, one: string) => (t.many ? many : one);

export function periodName(p: number, regulation = 3): string {
  if (p <= regulation) return `${nth(p)} period`;
  return p === regulation + 1 ? 'overtime' : `${nth(p - regulation)} overtime`;
}

interface Stand {
  p: RecapPlayer;
  what: string;
  now: string;
  hat?: boolean;
  g?: number;
  a?: number;
  both?: string | null;
  goalie?: boolean;
}

export function writeRecap(f: RecapFacts): RecapText {
  const N = f.regulation || 3;
  const pn = (p: number) => periodName(p, N);
  const T: Record<Side, Named> = { home: names(f.home), away: names(f.away) };
  if (T.home.place === T.away.place) {
    T.home.place = T.home.nick;
    T.away.place = T.away.nick;
  }
  const other = (x: Side): Side => (x === 'home' ? 'away' : 'home');
  const tie = f.score.home === f.score.away;
  const ws: Side = tie ? 'home' : f.score.home > f.score.away ? 'home' : 'away';
  const ls = other(ws);
  const W = T[ws];
  const L = T[ls];
  const wsc = f.score[ws];
  const lsc = f.score[ls];
  const sc = `${wsc}-${lsc}`;
  const margin = wsc - lsc;
  const hour = f.time ? f.time.slice(0, 5) : null;
  const d0 = parseDay(f.date);
  const day = f.recent
    ? `${DAYS_LONG[dayOfWeek(f.date)]}${!hour ? '' : hour >= '17:00' ? ' night' : hour >= '12:00' ? ' afternoon' : ' morning'}`
    : `on ${MONTHS[d0.getUTCMonth()]} ${d0.getUTCDate()}`;
  const where = ws === 'home' ? 'at home' : 'on the road';
  const goals = f.goals;
  const saves = new Map(f.goalies.map(x => [x.player.id, x]));

  // a player is named in full the first time, by last name after (in full again when a teammate or
  // an opponent has the same last name)
  const lasts = new Map<string, Set<number>>();
  for (const p of [...goals.flatMap(x => [x.scorer, x.a1, x.a2]), ...f.goalies.map(x => x.player), ...f.stars.map(x => x.player), f.shootout?.decider ?? null]) {
    if (p) lasts.set(p.last, (lasts.get(p.last) ?? new Set<number>()).add(p.id));
  }
  const twin = (p: RecapPlayer) => (lasts.get(p.last)?.size ?? 0) > 1;
  const seen = new Set<number>();
  const nm = (p: RecapPlayer) => {
    const first = !seen.has(p.id);
    seen.add(p.id);
    return first || twin(p) ? p.name : p.last;
  };
  const lastOf = (p: RecapPlayer) => (twin(p) ? p.name : p.last);
  const subj = (x: RecapGoal) => (x.scorer ? nm(x.scorer) : T[x.side].the);
  const left = (x: RecapGoal) => f.periodLen - x.elapsed;
  const when = (x: RecapGoal) => {
    if (x.period > N) return `${x.time} into ${pn(x.period)}`;
    const r = left(x);
    if (r < 1) return `at the end of the ${pn(x.period)}`;
    if (r <= 120) return `with ${r < 60 ? plural(r, 'second', 'seconds') : mmss(r)} left in the ${pn(x.period)}`;
    return `${x.time} into the ${pn(x.period)}`;
  };
  const how = (x: RecapGoal) => (x.strength === 'PP' ? ' on the power play' : x.strength === 'SH' ? ' short-handed'
    : x.strength === 'PS' ? ' on a penalty shot' : x.en ? ' into an empty net' : '');

  // the players who stood out, best first
  const lines = new Map<number, { p: RecapPlayer; side: Side; g: number; a: number }>();
  for (const x of goals) {
    const at = (p: RecapPlayer) => {
      let r = lines.get(p.id);
      if (!r) lines.set(p.id, (r = { p, side: x.side, g: 0, a: 0 }));
      return r;
    };
    if (x.scorer) at(x.scorer).g++;
    for (const a of [x.a1, x.a2]) if (a) at(a).a++;
  }
  const pts = (side: Side) => [...lines.values()].filter(r => r.side === side).sort((a, b) => b.g - a.g || b.g + b.a - (a.g + a.a));
  const line = (g: number, a: number) => and([
    g ? (g === 1 ? 'a goal' : plural(g, 'goal', 'goals')) : '',
    a ? (a === 1 ? 'an assist' : plural(a, 'assist', 'assists')) : '',
  ].filter(Boolean));
  const winG = f.goalies.filter(x => x.side === ws);
  const losG = f.goalies.filter(x => x.side === ls);
  const starter = winG.find(x => x.decision === 'W') ?? winG[0];
  const shutout = !tie && lsc === 0 && starter?.so ? starter : null;
  const otGoal = f.final === 'OT' ? goals.find(x => x.period > N && x.side === ws) ?? null : null;
  let down: { d: number; x: RecapGoal } | null = null; // the winners' biggest deficit
  for (const x of goals) {
    const d = x.after[ls] - x.after[ws];
    if (!tie && d >= 2 && (!down || d > down.d)) down = { d, x };
  }
  const series = f.series;
  const done = !!series && series[ws] >= series.need;

  const stand: Stand[] = [];
  for (const r of pts(ws)) {
    if (r.g >= 3) stand.push({ p: r.p, hat: r.g === 3, g: r.g, a: r.a, what: r.g === 3 ? 'had a hat trick' : `scored ${num(r.g)} goals`, now: r.g === 3 ? 'has a hat trick' : `scores ${num(r.g)}` });
    else if (r.g === 2) stand.push({ p: r.p, g: 2, a: r.a, what: r.a ? `scored twice and added ${line(0, r.a)}` : 'scored twice', now: 'scores twice', both: r.a ? null : 'score twice' });
    else if (r.g + r.a >= 3) stand.push({ p: r.p, g: r.g, a: r.a, what: `had ${line(r.g, r.a)}`, now: `has ${line(r.g, r.a)}` });
  }
  if (starter && !shutout && starter.sv >= 30) stand.push({ p: starter.player, goalie: true, what: `made ${starter.sv} saves`, now: `makes ${starter.sv} saves` });
  const top = tie ? [] : stand.filter(x => !otGoal?.scorer || x.p.id !== otGoal.scorer.id).slice(0, 2);

  // ---- the headline ----
  const pick = (list: string[]) => list[f.id % list.length];
  let title: string;
  if (tie) title = `${T.away.nick} and ${T.home.nick} tie ${sc}`;
  else if (done && series && series.bestOf > 1) title = `${W.nick} ${verb(W, 'eliminate', 'eliminates')} ${L.nick}, ${verb(W, 'win', 'wins')} series ${series[ws]}-${series[ls]}`;
  else if (f.final === 'SO') title = `${W.nick} ${verb(W, 'win', 'wins')} shootout over ${L.nick}, ${sc}`;
  else if (otGoal?.scorer) title = `${poss(lastOf(otGoal.scorer))} overtime goal lifts ${W.nick} past ${L.nick}`;
  else if (f.final === 'OT') title = `${W.nick} ${verb(W, 'edge', 'edges')} ${L.nick} ${sc} in overtime`;
  else if (shutout) title = `${lastOf(shutout.player)} blanks ${L.nick} as ${W.nick} ${verb(W, 'win', 'wins')} ${sc}`;
  else if (top[0]?.hat) title = `${poss(lastOf(top[0].p))} hat trick leads ${W.nick} past ${L.nick}`;
  else if (down) title = `${W.nick} ${verb(W, 'rally', 'rallies')} past ${L.nick} ${sc}`;
  else if (margin >= 4) title = `${W.nick} ${verb(W, 'roll', 'rolls')} past ${L.nick} ${sc}`;
  else if (top[0]?.g === 2) title = `${lastOf(top[0].p)} scores twice as ${W.nick} ${verb(W, 'beat', 'beats')} ${L.nick} ${sc}`;
  else title = `${W.nick} ${margin === 1 ? verb(W, 'edge', 'edges') : pick([verb(W, 'beat', 'beats'), verb(W, 'top', 'tops'), verb(W, 'down', 'downs')])} ${L.nick} ${sc}`;
  if (series && !done && !tie && series.bestOf > 1 && title.length < 52) {
    const a = series[ws];
    const b = series[ls];
    title += a === b ? `, ${verb(W, 'even', 'evens')} series` : a > b ? `, ${verb(W, 'lead', 'leads')} series ${a}-${b}` : '';
  }

  // ---- the summary: the final score and who stood out ----
  const sum: string[] = [];
  if (otGoal?.scorer) sum.push(`${lastOf(otGoal.scorer)} wins it ${otGoal.time} into ${pn(otGoal.period)}`);
  if (f.final === 'SO' && f.shootout?.decider && !tie) sum.push(`${lastOf(f.shootout.decider)} scores the shootout winner`);
  if (shutout) sum.push(`${lastOf(shutout.player)} ${shutout.sv ? `makes ${shutout.sv} saves for the shutout` : 'posts the shutout'}`);
  const two = top.slice(0, sum.length ? 1 : 2);
  if (two.length === 2 && two[0].both && two[0].now === two[1].now) sum.push(`${lastOf(two[0].p)} and ${lastOf(two[1].p)} each ${two[0].both}`);
  else for (const x of two) sum.push(`${lastOf(x.p)} ${x.now}`);
  if (series && series.bestOf > 1 && !tie) {
    const a = series[ws];
    const b = series[ls];
    sum.push(done ? `${W.nick} ${verb(W, 'win', 'wins')} the series ${a}-${b}`
      : a === b ? `series tied ${a}-${b}`
        : `${(a > b ? W : L).nick} ${verb(a > b ? W : L, 'lead', 'leads')} the series ${Math.max(a, b)}-${Math.min(a, b)}`);
  }
  const finalLine = `Final${f.final === 'REG' ? '' : `/${f.final}`}: ${T.away.place} ${f.score.away}, ${T.home.place} ${f.score.home}.`;
  const summary = sum.length ? `${finalLine} ${cap(sum.join(', '))}.` : finalLine;

  // ---- the story ----
  const P: string[] = [];
  const told = new Set<number>(); // goalies whose saves the story has given
  const said = (x: Stand) => {
    if (x.goalie) told.add(x.p.id);
    return `${nm(x.p)} ${x.what}`;
  };
  const who = (list: Stand[]) => (list.length === 2 && list[0].what === list[1].what && !list[0].goalie
    ? `${nm(list[0].p)} and ${nm(list[1].p)} each ${list[0].what}`
    : list.length === 2 && / and /.test(list[0].what + list[1].what) ? `${said(list[0])}, and ${said(list[1])}` : and(list.map(said)));
  let lede: string;
  let more = top; // the players who stood out, in a sentence after the lede
  if (tie) lede = `${cap(T.away.full)} and ${T.home.full} played to a ${sc} tie ${day}.`;
  else if (f.final === 'SO') {
    lede = `${cap(W.full)} beat ${L.full} ${sc} in a shootout ${where} ${day}.`;
    const so = f.shootout;
    if (so?.decider) lede += ` ${nm(so.decider)} scored the deciding goal as ${W.the} won the shootout ${so[ws]}-${so[ls]}.`;
  } else if (otGoal?.scorer) lede = `${nm(otGoal.scorer)} scored ${otGoal.time} into ${pn(otGoal.period)}${how(otGoal)} to give ${W.full} a ${sc} win over ${L.full} ${day}.`;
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
  const flow: string[] = [];
  const g0 = goals[0];
  const gw = f.final === 'REG' && !tie ? goals.find(x => x.gwg) ?? null : null;
  if (g0 && !(goals.length === 1 && g0.period > N)) {
    const before = g0.period > 1 && g0.period <= N
      ? `After ${g0.period === 2 ? 'a scoreless first period' : `${num(g0.period - 1)} scoreless periods`}, ` : '';
    flow.push(`${before}${before ? subj(g0) : cap(subj(g0))} opened the scoring ${when(g0)}${how(g0)}${gw === g0 ? ', and that goal stood as the winner' : ''}.`);
  }
  const at = (p: number) => goals.filter(x => x.period <= p).reduce((s, x) => {
    s[x.side]++;
    return s;
  }, { home: 0, away: 0 });
  const state = (s: { home: number; away: number }, label: string) => {
    if (s.home === s.away) return s.home ? `the teams were tied ${s.home}-${s.away} ${label}` : `the game was scoreless ${label}`;
    const lead: Side = s.home > s.away ? 'home' : 'away';
    return `${T[lead].the} led ${s[lead]}-${s[other(lead)]} ${label}`;
  };
  if (N >= 3 && goals.length >= 3 && g0.period === 1) {
    const s1 = at(1);
    const s2 = at(2);
    const lead = (s: { home: number; away: number }): Side | null => (s.home === s.away ? null : s.home > s.away ? 'home' : 'away');
    const l1 = lead(s1);
    if (s1.home === s2.home && s1.away === s2.away) flow.push(`${cap(state(s1, 'after the first period'))}, and the second period was scoreless.`);
    else if (l1 && l1 === lead(s2)) flow.push(`${cap(T[l1].the)} led ${s1[l1]}-${s1[other(l1)]} after the first period and ${s2[l1]}-${s2[other(l1)]} after two.`);
    else flow.push(`${cap(state(s1, 'after the first period'))}, and ${state(s2, 'after two')}.`);
  }
  if (down) flow.push(`${cap(W.the)} rallied from a ${down.x.after[ls]}-${down.x.after[ws]} deficit${down.x.period <= N ? ` in the ${pn(down.x.period)}` : ''}.`);
  if (f.final !== 'REG') {
    const reg = goals.filter(x => x.period <= N);
    const last = reg[reg.length - 1];
    if (last && last.after.home === last.after.away) {
      const t = left(last) <= 120 ? when(last) : `at ${last.time} of the ${pn(last.period)}`;
      flow.push(`${cap(subj(last))} tied it ${last.after.home}-${last.after.away}${how(last)} ${t} to force overtime.`);
    }
  }
  if (gw && gw !== g0) {
    const mine = goals.filter(x => x.side === ws && x.scorer && gw.scorer && x.scorer.id === gw.scorer.id);
    const k = mine.indexOf(gw) + 1;
    const kind = STRENGTH[gw.strength] && gw.strength !== 'EN' ? `${STRENGTH[gw.strength]} goal` : 'goal';
    flow.push(gw.scorer
      ? k > 1 ? `${poss(nm(gw.scorer))} ${nth(k)} goal of the game, ${when(gw)}, stood as the winner.` : `${poss(nm(gw.scorer))} ${kind} ${when(gw)} stood as the winner.`
      : `${cap(poss(W.the))} ${kind} ${when(gw)} stood as the winner.`);
  }
  const en = goals.filter(x => x.side === ws && x.en && x !== gw && x.scorer);
  if (en.length === 1) flow.push(`${nm(en[0].scorer!)} sealed it with an empty-net goal ${when(en[0])}.`);
  else if (en.length > 1) flow.push(`${and(en.map(x => nm(x.scorer!)))} added empty-net goals.`);
  if (flow.length) P.push(flow.join(' '));

  // the goalies, the shots and the power play
  const gp: string[] = [];
  if (f.shots.home || f.shots.away) {
    const goalie = (side: Side, list: RecapGoalie[]) => {
      if (!list.length) return null;
      const a = list[0];
      const b = list[1];
      if (b) return `${nm(a.player)} allowed ${plural(a.ga, 'goal', 'goals')} on ${plural(a.sa, 'shot', 'shots')} for ${T[side].the} before ${nm(b.player)} took over and stopped ${num(b.sv)} of ${num(b.sa)}.`;
      if (side === ws && told.has(a.player.id)) return null; // the lede has the saves
      return side === ws && !tie ? `${nm(a.player)} made ${plural(a.sv, 'save', 'saves')} for ${T[side].the}.` : `${nm(a.player)} stopped ${num(a.sv)} of ${plural(a.sa, 'shot', 'shots')} for ${T[side].the}.`;
    };
    for (const x of [goalie(ws, winG), goalie(ls, losG)]) if (x) gp.push(x);
    const outshot: Side | null = f.shots.home === f.shots.away ? null : f.shots.home > f.shots.away ? 'home' : 'away';
    gp.push(outshot ? `${cap(T[outshot].the)} outshot ${T[other(outshot)].the} ${f.shots[outshot]}-${f.shots[other(outshot)]}.` : `Shots were even at ${f.shots.home}.`);
  }
  if (f.pp.home + f.pp.away > 0) {
    const pp = (side: Side) => {
      const g = goals.filter(x => x.side === side && x.strength === 'PP').length;
      const n = f.pp[side];
      if (!n) return g ? `${T[side].the} scored ${plural(g, 'power-play goal', 'power-play goals')}` : `${T[side].the} had no power plays`;
      return `${T[side].the} went ${g}-for-${Math.max(g, n)}`;
    };
    gp.push(`On the power play, ${pp(ws)} and ${pp(ls)}.`);
  }
  if (gp.length) P.push(gp.join(' '));

  // career milestones reached in the game: a sentence for up to three players
  const reached = new Map<number, RecapMilestone[]>();
  for (const m of f.milestones || []) if (m.kind === 'career') reached.set(m.player.id, [...(reached.get(m.player.id) || []), m]);
  if (reached.size) P.push(`${cap(and([...reached.values()].slice(0, 3).map(list => `${nm(list[0].player)} ${and(list.map(m => m.phrase))}`)))} in the game.`);

  // where it leaves them
  if (series && !tie) {
    const a = series[ws];
    const b = series[ls];
    const best = `best-of-${num(series.bestOf)}`;
    if (series.bestOf <= 1) {
      // a one-game round
    } else if (done) P.push(`The win gave ${W.the} the ${best} ${series.round ? `${series.round} ` : ''}series, ${a}-${b}.`);
    else if (a === b) P.push(`The win evened the ${best} series at ${a}-${b}.`);
    else if (a > b) P.push(`The win gave ${W.the} a ${a}-${b} lead in the ${best} series.`);
    else P.push(`The win cut ${poss(L.the)} lead in the ${best} series to ${b}-${a}.`);
  } else if (f.records && !tie) {
    const rec = (r: RecapRecord) => [r.w, r.l, r.otl, ...(f.points.shootout || r.sol ? [r.sol] : []), ...(r.t ? [r.t] : [])].join('-');
    const pt = f.final === 'OT' ? f.points.otl : f.final === 'SO' ? f.points.sol : 0;
    P.push(`The win moved ${W.the} to ${rec(f.records[ws])}. ${cap(L.the)} ${pt ? `earned ${pt === 1 ? 'a point' : `${num(pt)} points`} and moved to` : 'fell to'} ${rec(f.records[ls])}.`);
  }
  const story = P.join('\n\n');

  // ---- the rest is the same whoever writes the story ----
  const Q: string[] = [];
  if (f.stars.length) {
    Q.push(`**Three stars**\n\n${f.stars.map(x => {
      const g = saves.get(x.player.id);
      const t = x.side ? T[x.side].place : '';
      const what = g ? (g.sa ? `${g.sv} saves` : '') : x.g || x.a ? line(x.g, x.a) : '';
      return `${x.rank}. ${x.player.name}${t ? `, ${t}` : ''}${what ? ` (${what})` : ''}`;
    }).join('\n')}`);
  }
  const nx = (['away', 'home'] as const).map(side => {
    const n = f.next[side];
    if (!n?.opp) return null;
    return `${T[side].nick}: ${formatDay(n.date)}${n.time ? `, ${formatTime(n.time)}` : ''}, ${n.home ? 'vs.' : 'at'} ${n.opp.city || n.opp.name}`;
  }).filter(Boolean);
  if (nx.length) Q.push(`**Up next:** ${nx.join(' · ')}`);

  // the scoring, period by period (not for a score typed in without its goals: there are none to list)
  const per: string[] = [];
  const listed = goals.length > 0 || f.score.home + f.score.away === (f.final === 'SO' ? 1 : 0);
  const lastP = listed ? Math.max(N, ...goals.map(x => x.period)) : 0;
  for (let p = 1; p <= lastP; p++) {
    const list = goals.filter(x => x.period === p);
    per.push(`**${cap(pn(p))}**\n\n${list.length ? list.map(x => {
      const scorer = x.scorer ? `${x.scorer.name}${x.n ? ` (${x.n})` : ''}` : 'Goal';
      const as = [x.a1 && `${x.a1.name}${x.n1 ? ` (${x.n1})` : ''}`, x.a2 && `${x.a2.name}${x.n2 ? ` (${x.n2})` : ''}`].filter((s): s is string => !!s);
      const str = x.en ? 'EN' : x.strength !== 'EV' ? x.strength : '';
      return `- ${T[x.side].abbr || T[x.side].place}: ${scorer}${as.length ? `, from ${and(as)}` : x.scorer ? ', unassisted' : ''}, ${x.time}${str ? ` (${str})` : ''}`;
    }).join('\n') : 'No scoring.'}`);
  }
  if (f.final === 'SO' && listed && !tie) {
    const so = f.shootout;
    per.push(`**Shootout**\n\n${W.place} won the shootout${so && so[ws] + so[ls] > 0 ? ` ${so[ws]}-${so[ls]}` : ''}${so?.decider ? `: ${so.decider.name} scored the winner` : ''}.`);
  }
  if (per.length) Q.push(`## Scoring\n\n${per.join('\n\n')}`);
  const foot = [f.venue && `Venue: ${f.venue}`, f.attendance && `Attendance: ${Number(f.attendance).toLocaleString('en-US')}`].filter(Boolean);
  if (foot.length) Q.push(foot.join(' · '));

  const tail = Q.join('\n\n');
  return { title: title.slice(0, 120), summary: summary.slice(0, 300), story, tail, body: tail ? `${story}\n\n${tail}` : story };
}

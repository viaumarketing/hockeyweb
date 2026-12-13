// The league's record book, from every season's final games: career leaders, the best single
// seasons and games by players and goalies, and the best team seasons. Regular season and
// playoffs are kept apart, as the stats pages do. Computed from the cached season stats and kept
// until a result changes.
import 'server-only';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { db } from '@/db';
import { games as gamesTable, seasons } from '@/db/schema';
import { cached, scopes } from '@/lib/cache';
import { fixed, pct } from '@/lib/hockey/format';
import {
  goalieStatsFor, leaguePlayers, leagueTeams, seasonData, skaterStatsFor, standingsFor,
  type GoalieStat, type PlayerLite, type SkaterStat, type TeamLite, type TeamRow,
} from '@/lib/hockey/queries';
import type { League } from '@/lib/leagues';
import { type StatKind, statShown } from '@/lib/hockey/stat-catalog';
import { seasonArchive } from './seasons';

export const RECORDS_TOP = 10;

export interface RecordEntry {
  value: number;
  shown: string;
  player: PlayerLite | null;
  team: TeamLite;
  /** a season record: which season */
  season: string | null;
  /** a single-game record: the game, its day and the other team */
  gameId: number | null;
  date: string | null;
  opponent: TeamLite | null;
  /** games played or minutes behind a rate (shown under it) */
  detail: string | null;
  /** from the season still being played: "(so far)" */
  soFar?: boolean;
}

export interface RecordList {
  key: string;
  title: string;
  entries: RecordEntry[];
  /** who qualifies for a rate (save percentage, goals-against average) */
  note?: string;
}

export interface RecordBook {
  type: 'regular' | 'playoff';
  seasons: number;
  games: number;
  /** the last day a counted game was played */
  through: string | null;
  career: RecordList[];
  careerGoalies: RecordList[];
  season: RecordList[];
  seasonGoalies: RecordList[];
  teamSeason: RecordList[];
  game: RecordList[];
}

const lite = (t: TeamRow): TeamLite => ({
  id: t.id, slug: t.slug, city: t.city, name: t.name, abbr: t.abbr, primaryColor: t.primaryColor, secondaryColor: t.secondaryColor, logoKey: t.logoKey,
});
const unknownTeam = (id: number): TeamLite => ({ id, slug: String(id), city: '', name: 'Team', abbr: '—', primaryColor: '#64748b', secondaryColor: '#cbd5e1', logoKey: null });

/** Rows ranked by a value; ties keep the more recent first (rows come oldest first). */
function rank<T>(rows: T[], value: (r: T) => number | null | undefined, entry: (r: T, v: number) => Omit<RecordEntry, 'value'>, opts: { low?: boolean; keepZero?: boolean } = {}): RecordEntry[] {
  const withV = rows
    .map((r, i) => ({ r, i, v: value(r) }))
    .filter((x): x is { r: T; i: number; v: number } => x.v != null && Number.isFinite(x.v) && (opts.keepZero || opts.low || x.v > 0));
  withV.sort((a, b) => (opts.low ? a.v - b.v : b.v - a.v) || b.i - a.i);
  return withV.slice(0, RECORDS_TOP).map(x => ({ value: x.v, ...entry(x.r, x.v) }));
}

const blank = { season: null, gameId: null, date: null, opponent: null, detail: null };

/**
 * Each team's longest run of wins in a list of games (oldest first). A loss of any kind or a tie
 * ends a run. Pure, for the tests.
 */
export function winStreaks(games: Array<{ homeTeamId: number; awayTeamId: number; winner: number | null }>): Map<number, number> {
  const run = new Map<number, number>();
  const best = new Map<number, number>();
  for (const g of games) {
    for (const t of [g.homeTeamId, g.awayTeamId]) {
      const n = g.winner === t ? (run.get(t) || 0) + 1 : 0;
      run.set(t, n);
      if (n > (best.get(t) || 0)) best.set(t, n);
    }
  }
  return best;
}
const gp = (n: number) => `${n} GP`;

export function recordBook(league: League, type: 'regular' | 'playoff' = 'regular'): Promise<RecordBook> {
  return cached(`records:${league.id}:${type}`, [scopes.results(league.id), scopes.league(league.id)], () => build(league, type));
}

async function build(league: League, type: 'regular' | 'playoff'): Promise<RecordBook> {
  const [seasonRows, players, teamRows] = await Promise.all([
    db.select().from(seasons).where(eq(seasons.leagueId, league.id)).orderBy(asc(seasons.startDate), asc(seasons.id)),
    leaguePlayers(league.id),
    leagueTeams(league.id),
  ]);
  const team = (id: number) => {
    const t = teamRows.get(id);
    return t ? lite(t) : unknownTeam(id);
  };
  const gameLen = league.rules.periods.count * league.rules.periods.minutes * 60;

  type SeasonLine = { seasonName: string; soFar: boolean; pid: number; tid: number; gp: number; g: number; a: number; pts: number; pim: number; ppg: number; shg: number; pm: number };
  type GoalieSeason = { seasonName: string; soFar: boolean; pid: number; tid: number; gp: number; w: number; so: number; sa: number; ga: number; toi: number };
  type Career = { pid: number; tid: number; gp: number; g: number; a: number; pts: number; pim: number; seasons: number };
  type GoalieCareer = { pid: number; tid: number; gp: number; w: number; so: number; sa: number; ga: number; toi: number };
  type GameLine = { gameId: number; date: string; pid: number; tid: number; opp: number; g: number; a: number; pts: number };
  type GoalieGame = { gameId: number; date: string; pid: number; tid: number; opp: number; saves: number };
  type TeamGame = { gameId: number; date: string; tid: number; opp: number; goals: number; margin: number };
  type TeamSeason = { seasonName: string; soFar: boolean; tid: number; gp: number; w: number; pts: number; gf: number; ga: number; diff: number; pct: number; streak: number };
  type PlayoffYear = { seasonName: string; soFar: boolean; tid: number; w: number; gp: number };

  const seasonLines: SeasonLine[] = [];
  const goalieSeasons: GoalieSeason[] = [];
  const career = new Map<number, Career>();
  const goalieCareer = new Map<number, GoalieCareer>();
  const gameLines: GameLine[] = [];
  const goalieGames: GoalieGame[] = [];
  const teamGames: TeamGame[] = [];
  const teamSeasons: TeamSeason[] = [];
  const playoffYears: PlayoffYear[] = [];
  // the season still being played (games of this type left to play): its records are "so far"
  const current = seasonRows.find(s => s.isCurrent);
  const [left] = current ? await db.select({ id: gamesTable.id }).from(gamesTable)
    .where(and(eq(gamesTable.seasonId, current.id), eq(gamesTable.gameType, type), inArray(gamesTable.status, ['scheduled', 'live']))).limit(1) : [];
  const underwayId = left ? current!.id : null;
  let gamesCounted = 0;
  let seasonsCounted = 0;
  let through: string | null = null;

  for (const s of seasonRows) {
    const [sk, gk, sd, st] = await Promise.all([
      skaterStatsFor(league, s.id, type), goalieStatsFor(league, s.id, type), seasonData(league, s.id, type),
      type === 'regular' ? standingsFor(league, s.id) : null,
    ]);
    if (!sd.games.length) continue;
    seasonsCounted++;
    gamesCounted += sd.games.length;
    const last = sd.games[sd.games.length - 1].date;
    if (!through || last > through) through = last;
    const soFar = s.id === underwayId;

    // a skater's season, all teams together (shown with the team played for most); goalies have their own lists
    const bySkater = new Map<number, SkaterStat[]>();
    for (const r of sk) if (r.position !== 'G') bySkater.set(r.playerId, [...(bySkater.get(r.playerId) || []), r]);
    for (const [pid, rows] of bySkater) {
      const main = [...rows].sort((a, b) => b.gp - a.gp)[0];
      const line: SeasonLine = { seasonName: s.name, soFar, pid, tid: main.teamId, gp: 0, g: 0, a: 0, pts: 0, pim: 0, ppg: 0, shg: 0, pm: 0 };
      for (const r of rows) {
        line.gp += r.gp;
        line.g += r.g;
        line.a += r.a;
        line.pts += r.pts;
        line.pim += r.pim;
        line.ppg += r.ppg;
        line.shg += r.shg;
        line.pm += r.pm;
      }
      seasonLines.push(line);
      const c = career.get(pid) || { pid, tid: main.teamId, gp: 0, g: 0, a: 0, pts: 0, pim: 0, seasons: 0 };
      c.tid = main.teamId;
      c.gp += line.gp;
      c.g += line.g;
      c.a += line.a;
      c.pts += line.pts;
      c.pim += line.pim;
      c.seasons++;
      career.set(pid, c);
    }

    const byGoalie = new Map<number, GoalieStat[]>();
    for (const r of gk) byGoalie.set(r.playerId, [...(byGoalie.get(r.playerId) || []), r]);
    for (const [pid, rows] of byGoalie) {
      const main = [...rows].sort((a, b) => b.gp - a.gp)[0];
      const line: GoalieSeason = { seasonName: s.name, soFar, pid, tid: main.teamId, gp: 0, w: 0, so: 0, sa: 0, ga: 0, toi: 0 };
      for (const r of rows) {
        line.gp += r.gp;
        line.w += r.w;
        line.so += r.so;
        line.sa += r.sa;
        line.ga += r.ga;
        line.toi += r.toi;
      }
      if (!line.gp) continue;
      goalieSeasons.push(line);
      const c = goalieCareer.get(pid) || { pid, tid: main.teamId, gp: 0, w: 0, so: 0, sa: 0, ga: 0, toi: 0 };
      c.tid = main.teamId;
      c.gp += line.gp;
      c.w += line.w;
      c.so += line.so;
      c.sa += line.sa;
      c.ga += line.ga;
      c.toi += line.toi;
      goalieCareer.set(pid, c);
    }

    for (const g of sd.games) {
      const an = sd.analyses.get(g.id);
      if (!an) continue;
      const opp = (tid: number) => (tid === g.homeTeamId ? g.awayTeamId : g.homeTeamId);
      const pts = new Map<string, GameLine>();
      const P = (pid: number, tid: number) => {
        const k = `${pid}:${tid}`;
        let r = pts.get(k);
        if (!r) {
          r = { gameId: g.id, date: g.date, pid, tid, opp: opp(tid), g: 0, a: 0, pts: 0 };
          pts.set(k, r);
        }
        return r;
      };
      for (const gl of an.goals) {
        if (gl.playerId) {
          const r = P(gl.playerId, gl.teamId);
          r.g++;
          r.pts++;
        }
        for (const aid of [gl.assist1Id, gl.assist2Id]) {
          if (!aid) continue;
          const r = P(aid, gl.teamId);
          r.a++;
          r.pts++;
        }
      }
      gameLines.push(...pts.values());
      for (const gr of an.goalies) {
        if (gr.toi > 0) goalieGames.push({ gameId: g.id, date: g.date, pid: gr.playerId, tid: gr.teamId, opp: opp(gr.teamId), saves: gr.sa - gr.ga });
      }
      teamGames.push(
        { gameId: g.id, date: g.date, tid: g.homeTeamId, opp: g.awayTeamId, goals: g.homeScore, margin: g.homeScore - g.awayScore },
        { gameId: g.id, date: g.date, tid: g.awayTeamId, opp: g.homeTeamId, goals: g.awayScore, margin: g.awayScore - g.homeScore },
      );
    }

    const winner = (g: (typeof sd.games)[number]) => sd.analyses.get(g.id)?.winner ?? (g.homeScore > g.awayScore ? g.homeTeamId : g.awayScore > g.homeScore ? g.awayTeamId : null);
    const streaks = winStreaks(sd.games.map(g => ({ homeTeamId: g.homeTeamId, awayTeamId: g.awayTeamId, winner: winner(g) })));
    for (const r of st?.rows || []) {
      if (r.gp) teamSeasons.push({ seasonName: s.name, soFar, tid: r.team.id, gp: r.gp, w: r.w, pts: r.pts, gf: r.gf, ga: r.ga, diff: r.diff, pct: r.pct, streak: streaks.get(r.team.id) || 0 });
    }
    if (type === 'playoff') {
      const year = new Map<number, PlayoffYear>();
      for (const g of sd.games) {
        for (const t of [g.homeTeamId, g.awayTeamId]) {
          const y = year.get(t) || { seasonName: s.name, soFar, tid: t, w: 0, gp: 0 };
          y.gp++;
          if (winner(g) === t) y.w++;
          year.set(t, y);
        }
      }
      playoffYears.push(...year.values());
    }
  }

  const player = (pid: number) => players.get(pid) ?? null;
  const careers = [...career.values()];
  const gCareers = [...goalieCareer.values()];

  // rates need enough of a sample: a quarter of the busiest goalie's shots (career) or games (season)
  const careerShotsMin = Math.max(100, Math.round(Math.max(0, ...gCareers.map(c => c.sa)) / 4));
  const qualifiedCareer = gCareers.filter(c => c.sa >= careerShotsMin);
  const seasonGpMin = new Map<string, number>();
  for (const l of goalieSeasons) seasonGpMin.set(l.seasonName, Math.max(seasonGpMin.get(l.seasonName) || 0, l.gp));
  const qualifiedSeason = goalieSeasons.filter(l => l.gp >= Math.max(3, Math.ceil((seasonGpMin.get(l.seasonName) || 0) / 3)));
  const teamGpMin = Math.max(5, Math.ceil(Math.max(0, ...teamSeasons.map(t => t.gp)) / 3));

  const careerEntry = (c: { pid: number; tid: number; gp: number }) => ({ ...blank, player: player(c.pid), team: team(c.tid), detail: gp(c.gp) });
  const seasonEntry = (l: { pid: number; tid: number; gp: number; seasonName: string; soFar: boolean }) => ({ ...blank, player: player(l.pid), team: team(l.tid), season: l.seasonName, detail: gp(l.gp), soFar: l.soFar });
  const teamEntry = (t: { tid: number; gp: number; seasonName: string; soFar: boolean }) => ({ ...blank, player: null, team: team(t.tid), season: t.seasonName, detail: gp(t.gp), soFar: t.soFar });
  const hasPm = seasonLines.some(l => l.pm !== 0);
  const signed = (v: number) => (v > 0 ? `+${v}` : String(v));

  // championships: each team's titles, ties going to whoever got there first
  const titles = new Map<number, { tid: number; n: number; seasons: string[]; reached: number }>();
  if (type === 'playoff') {
    const archive = [...(await seasonArchive(league))].reverse();
    archive.forEach((x, i) => {
      if (!x.champion) return;
      const t = titles.get(x.champion.id) || { tid: x.champion.id, n: 0, seasons: [], reached: 0 };
      t.n++;
      t.seasons.push(x.season.name);
      t.reached = i;
      titles.set(t.tid, t);
    });
  }
  const titleRows = [...titles.values()].sort((a, b) => b.reached - a.reached);
  const gameEntry = (l: { pid: number; tid: number; gameId: number; date: string; opp: number }) => ({ ...blank, player: player(l.pid), team: team(l.tid), gameId: l.gameId, date: l.date, opponent: team(l.opp) });
  const n = (v: number) => String(v);
  // the categories of the league's player stats only (Office → Rules → Player stats)
  const keep = <T extends { key: string }>(kind: StatKind, cats: T[]) => cats.filter(c => statShown(league.rules.playerStats, kind, c.key === 'svpct' ? 'svPct' : c.key));

  return {
    type,
    seasons: seasonsCounted,
    games: gamesCounted,
    through,
    career: keep('skater', [
      { key: 'pts', title: 'Points', entries: rank(careers, c => c.pts, (c, v) => ({ ...careerEntry(c), shown: n(v) })) },
      { key: 'g', title: 'Goals', entries: rank(careers, c => c.g, (c, v) => ({ ...careerEntry(c), shown: n(v) })) },
      { key: 'a', title: 'Assists', entries: rank(careers, c => c.a, (c, v) => ({ ...careerEntry(c), shown: n(v) })) },
      { key: 'gp', title: 'Games played', entries: rank(careers, c => c.gp, (c, v) => ({ ...careerEntry(c), detail: `${c.seasons} season${c.seasons === 1 ? '' : 's'}`, shown: n(v) })) },
      { key: 'pim', title: 'Penalty minutes', entries: rank(careers, c => c.pim, (c, v) => ({ ...careerEntry(c), shown: n(v) })) },
    ]),
    careerGoalies: keep('goalie', [
      { key: 'w', title: 'Wins', entries: rank(gCareers, c => c.w, (c, v) => ({ ...careerEntry(c), shown: n(v) })) },
      { key: 'so', title: 'Shutouts', entries: rank(gCareers, c => c.so, (c, v) => ({ ...careerEntry(c), shown: n(v) })) },
      {
        key: 'svpct', title: 'Save percentage', note: `At least ${careerShotsMin} shots faced.`,
        entries: rank(qualifiedCareer, c => (c.sa ? (c.sa - c.ga) / c.sa : null), (c, v) => ({ ...careerEntry(c), shown: pct(v) })),
      },
      {
        key: 'gaa', title: 'Goals-against average', note: `At least ${careerShotsMin} shots faced.`,
        entries: rank(qualifiedCareer, c => (c.toi ? (c.ga * gameLen) / c.toi : null), (c, v) => ({ ...careerEntry(c), shown: fixed(v, 2) }), { low: true }),
      },
    ]),
    season: keep('skater', [
      { key: 'pts', title: 'Points', entries: rank(seasonLines, l => l.pts, (l, v) => ({ ...seasonEntry(l), shown: n(v) })) },
      { key: 'g', title: 'Goals', entries: rank(seasonLines, l => l.g, (l, v) => ({ ...seasonEntry(l), shown: n(v) })) },
      { key: 'a', title: 'Assists', entries: rank(seasonLines, l => l.a, (l, v) => ({ ...seasonEntry(l), shown: n(v) })) },
      { key: 'ppg', title: 'Power-play goals', entries: rank(seasonLines, l => l.ppg, (l, v) => ({ ...seasonEntry(l), shown: n(v) })) },
      { key: 'shg', title: 'Short-handed goals', entries: rank(seasonLines, l => l.shg, (l, v) => ({ ...seasonEntry(l), shown: n(v) })) },
      ...(hasPm ? [{ key: 'pm', title: 'Plus/minus', entries: rank(seasonLines, l => l.pm, (l, v) => ({ ...seasonEntry(l), shown: signed(v) })) }] : []),
      { key: 'pim', title: 'Penalty minutes', entries: rank(seasonLines, l => l.pim, (l, v) => ({ ...seasonEntry(l), shown: n(v) })) },
    ]),
    seasonGoalies: keep('goalie', [
      { key: 'w', title: 'Wins', entries: rank(goalieSeasons, l => l.w, (l, v) => ({ ...seasonEntry(l), shown: n(v) })) },
      { key: 'so', title: 'Shutouts', entries: rank(goalieSeasons, l => l.so, (l, v) => ({ ...seasonEntry(l), shown: n(v) })) },
      {
        key: 'svpct', title: 'Save percentage', note: 'At least a third of the most games a goalie played that season.',
        entries: rank(qualifiedSeason, l => (l.sa ? (l.sa - l.ga) / l.sa : null), (l, v) => ({ ...seasonEntry(l), shown: pct(v) })),
      },
      {
        key: 'gaa', title: 'Goals-against average', note: 'At least a third of the most games a goalie played that season.',
        entries: rank(qualifiedSeason, l => (l.toi ? (l.ga * gameLen) / l.toi : null), (l, v) => ({ ...seasonEntry(l), shown: fixed(v, 2) }), { low: true }),
      },
    ]),
    teamSeason: type === 'regular'
      ? [
        { key: 'pts', title: 'Points', entries: rank(teamSeasons, t => t.pts, (t, v) => ({ ...teamEntry(t), shown: n(v) })) },
        { key: 'w', title: 'Wins', entries: rank(teamSeasons, t => t.w, (t, v) => ({ ...teamEntry(t), shown: n(v) })) },
        { key: 'gf', title: 'Goals', entries: rank(teamSeasons, t => t.gf, (t, v) => ({ ...teamEntry(t), shown: n(v) })) },
        {
          key: 'pct', title: 'Points percentage', note: `At least ${teamGpMin} games.`,
          entries: rank(teamSeasons.filter(t => t.gp >= teamGpMin), t => t.pct, (t, v) => ({ ...teamEntry(t), shown: pct(v) })),
        },
        {
          key: 'diff', title: 'Goal differential', entries: rank(teamSeasons, t => t.diff, (t, v) => ({ ...teamEntry(t), shown: `+${v}` })),
        },
        {
          key: 'ga', title: 'Fewest goals against', note: `Whole seasons only, at least ${teamGpMin} games.`,
          entries: rank(teamSeasons.filter(t => !t.soFar && t.gp >= teamGpMin), t => t.ga, (t, v) => ({ ...teamEntry(t), shown: n(v) }), { low: true }),
        },
        { key: 'streak', title: 'Longest winning streak', entries: rank(teamSeasons, t => (t.streak >= 2 ? t.streak : 0), (t, v) => ({ ...teamEntry(t), shown: n(v) })) },
      ]
      : [
        {
          key: 'titles', title: 'Championships',
          entries: rank(titleRows, t => t.n, (t, v) => ({ ...blank, player: null, team: team(t.tid), detail: t.seasons.join(', '), shown: n(v) })),
        },
        { key: 'pw', title: 'Playoff wins in one year', entries: rank(playoffYears, y => y.w, (y, v) => ({ ...teamEntry(y), shown: n(v) })) },
      ],
    game: [
      { key: 'g', title: 'Goals by a player', entries: rank(gameLines, l => (l.g >= 2 ? l.g : 0), (l, v) => ({ ...gameEntry(l), shown: n(v) })) },
      { key: 'a', title: 'Assists by a player', entries: rank(gameLines, l => (l.a >= 2 ? l.a : 0), (l, v) => ({ ...gameEntry(l), shown: n(v) })) },
      { key: 'pts', title: 'Points by a player', entries: rank(gameLines, l => (l.pts >= 3 ? l.pts : 0), (l, v) => ({ ...gameEntry(l), shown: n(v) })) },
      { key: 'sv', title: 'Saves by a goalie', entries: rank(goalieGames, l => l.saves, (l, v) => ({ ...gameEntry(l), shown: n(v) })) },
      { key: 'tg', title: 'Goals by a team', entries: rank(teamGames, t => t.goals, (t, v) => ({ ...blank, player: null, team: team(t.tid), gameId: t.gameId, date: t.date, opponent: team(t.opp), shown: n(v) })) },
      { key: 'margin', title: 'Widest margin of victory', entries: rank(teamGames, t => t.margin, (t, v) => ({ ...blank, player: null, team: team(t.tid), gameId: t.gameId, date: t.date, opponent: team(t.opp), shown: `+${v}` })) },
    ],
  };
}

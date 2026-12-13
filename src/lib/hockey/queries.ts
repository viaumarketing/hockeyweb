// Loading a league's hockey data for pages: standings, stats, leaders, game detail, schedules,
// rosters, game logs, playoff brackets. Results are cached in memory and dropped when the league's
// data changes (src/lib/cache.ts): a final score clears its league's results on every instance.
import { and, asc, desc, eq, gte, inArray, lt, lte, notInArray, or, sql, type SQL } from 'drizzle-orm';
import { db } from '@/db';
import {
  divisions, gameEvents, gameLineups, gamePlayerStats, games, gameShots, goalOnIce, players, playoffSeries,
  playoffTeams, rookieSeasons, rosterEntries, seasons, seasonTeams, shootoutAttempts, teams,
} from '@/db/schema';
import { cached, scopes } from '@/lib/cache';
import { addDays, todayIn } from '@/lib/dates';
import type { League } from '@/lib/leagues';
import { analyzeGame, countsForPlusMinus, resultFor, type EventLike, type GameAnalysis } from './analyze';
import { decideMarks, limits, markLegend, type Mark, type TeamPlace } from './clinch';
import { mmss, periodLabel } from './format';
import { lengthNote, needsReview, penaltyRules } from './penalties';
import { statDef, statShown } from './stat-catalog';
import { normalizeFormat, planPlayoffs } from './playoffs';
import { computeStandings, type Standings, type TeamInfo } from './standings';
import {
  goalieTotals, pickLeaders, pimByTeam, skaterTotals, teamTotals,
  type LineupLike, type OnIce, type PlayerGameStatLike, type SeasonData, type SeasonGame, type ShootoutLike,
} from './stats';

export type GameRow = typeof games.$inferSelect;
export type TeamRow = typeof teams.$inferSelect;
export type TeamLite = Pick<TeamRow, 'id' | 'slug' | 'city' | 'name' | 'abbr' | 'primaryColor' | 'secondaryColor' | 'logoKey'>;
export interface PlayerLite {
  id: number;
  firstName: string;
  lastName: string;
  name: string;
  short: string;
  position: string;
  photoKey: string | null;
}
export type GameType = 'regular' | 'playoff' | 'exhibition';

const lite = (t: TeamRow): TeamLite => ({
  id: t.id, slug: t.slug, city: t.city, name: t.name, abbr: t.abbr, primaryColor: t.primaryColor, secondaryColor: t.secondaryColor, logoKey: t.logoKey,
});
const unknownTeam = (id: number): TeamLite => ({ id, slug: String(id), city: '', name: 'Team', abbr: 'TBD', primaryColor: '#64748b', secondaryColor: '#cbd5e1', logoKey: null });

function groupBy<T, K>(rows: T[], key: (r: T) => K): Map<K, T[]> {
  const m = new Map<K, T[]>();
  for (const r of rows) {
    const k = key(r);
    const list = m.get(k);
    if (list) list.push(r);
    else m.set(k, [r]);
  }
  return m;
}

// ---------------------------------------------------------------------------------------------
// Teams, players, rosters
// ---------------------------------------------------------------------------------------------

/** Every team of a league, by id. */
export function leagueTeams(leagueId: number): Promise<Map<number, TeamRow>> {
  return cached(`teams:${leagueId}`, [scopes.league(leagueId)], async () => {
    const rows = await db.select().from(teams).where(eq(teams.leagueId, leagueId)).orderBy(asc(teams.sortOrder), asc(teams.city), asc(teams.name));
    return new Map(rows.map(t => [t.id, t]));
  });
}

export async function teamLite(leagueId: number, id: number): Promise<TeamLite> {
  const t = (await leagueTeams(leagueId)).get(id);
  return t ? lite(t) : unknownTeam(id);
}

/** Every player of a league, by id (the parts lists and box scores show). */
export function leaguePlayers(leagueId: number): Promise<Map<number, PlayerLite>> {
  return cached(`players:${leagueId}`, [scopes.league(leagueId)], async () => {
    const rows = await db.select({ id: players.id, firstName: players.firstName, lastName: players.lastName, position: players.position, photoKey: players.photoKey })
      .from(players).where(eq(players.leagueId, leagueId));
    return new Map(rows.map(p => [p.id, {
      ...p, name: `${p.firstName} ${p.lastName}`.trim(), short: `${p.firstName.charAt(0)}. ${p.lastName}`.trim(),
    }]));
  });
}

export interface RosterInfo {
  number: string | null;
  status: string;
  letter: string | null;
  /** a rookie this season (Office → a team's roster, or the player's page) */
  rookie: boolean;
}

/** The players who count as rookies in a season. */
export function rookieIds(leagueId: number, seasonId: number): Promise<Set<number>> {
  return cached(`rookies:${seasonId}`, [scopes.league(leagueId)], async () => {
    const rows = await db.select({ playerId: rookieSeasons.playerId }).from(rookieSeasons)
      .where(and(eq(rookieSeasons.leagueId, leagueId), eq(rookieSeasons.seasonId, seasonId)));
    return new Set(rows.map(r => r.playerId));
  });
}

/** "team:player" → number, status and letter, for one season. */
export function rosterIndex(leagueId: number, seasonId: number): Promise<Map<string, RosterInfo>> {
  return cached(`rosteridx:${seasonId}`, [scopes.league(leagueId)], async () => {
    const [rows, rookies] = await Promise.all([
      db.select({ teamId: rosterEntries.teamId, playerId: rosterEntries.playerId, number: rosterEntries.number, status: rosterEntries.status, letter: rosterEntries.letter })
        .from(rosterEntries).where(eq(rosterEntries.seasonId, seasonId)).orderBy(asc(rosterEntries.id)),
      rookieIds(leagueId, seasonId),
    ]);
    const m = new Map<string, RosterInfo>();
    for (const r of rows) m.set(`${r.teamId}:${r.playerId}`, { number: r.number, status: r.status, letter: r.letter, rookie: rookies.has(r.playerId) });
    return m;
  });
}

/** The teams in a season, with their division and conference that season. */
export function seasonTeamList(leagueId: number, seasonId: number): Promise<TeamInfo[]> {
  return cached(`seasonteams:${seasonId}`, [scopes.league(leagueId)], async () => {
    const [aligned, inGames, inRosters, [season], all] = await Promise.all([
      db.select({ teamId: seasonTeams.teamId, divisionId: seasonTeams.divisionId, divisionName: divisions.name, conference: divisions.conference, divisionSort: divisions.sortOrder })
        .from(seasonTeams).leftJoin(divisions, eq(divisions.id, seasonTeams.divisionId)).where(eq(seasonTeams.seasonId, seasonId)),
      db.selectDistinct({ h: games.homeTeamId, a: games.awayTeamId }).from(games).where(eq(games.seasonId, seasonId)),
      db.selectDistinct({ teamId: rosterEntries.teamId }).from(rosterEntries).where(eq(rosterEntries.seasonId, seasonId)),
      db.select({ isCurrent: seasons.isCurrent }).from(seasons).where(eq(seasons.id, seasonId)).limit(1),
      leagueTeams(leagueId),
    ]);
    const ids = new Set<number>(aligned.map(a => a.teamId));
    for (const g of inGames) {
      ids.add(g.h);
      ids.add(g.a);
    }
    for (const r of inRosters) ids.add(r.teamId);
    if (season?.isCurrent && aligned.length === 0) for (const t of all.values()) if (t.active) ids.add(t.id);
    const div = new Map(aligned.map(a => [a.teamId, a]));
    const out: TeamInfo[] = [];
    for (const id of ids) {
      const t = all.get(id);
      if (!t) continue;
      const d = div.get(id);
      out.push({
        id: t.id, slug: t.slug, city: t.city, name: t.name, abbr: t.abbr, primaryColor: t.primaryColor, secondaryColor: t.secondaryColor,
        logoKey: t.logoKey, active: t.active, divisionId: d?.divisionId ?? null, divisionName: d?.divisionName ?? null,
        conference: d?.conference ?? null, divisionSort: d?.divisionSort ?? 99,
      });
    }
    return out.sort((a, b) => `${a.city} ${a.name}`.localeCompare(`${b.city} ${b.name}`));
  });
}

// ---------------------------------------------------------------------------------------------
// A season's final games, analysed
// ---------------------------------------------------------------------------------------------

export function seasonData(league: League, seasonId: number, gameType: GameType = 'regular'): Promise<SeasonData> {
  return cached(`sd:${seasonId}:${gameType}`, [scopes.results(league.id)], async () => {
    const inSeason = and(eq(games.seasonId, seasonId), eq(games.gameType, gameType), eq(games.status, 'final'));
    const [gameRows, evRows, shRows, luRows, psRows, oiRows, soRows, rules] = await Promise.all([
      db.select().from(games).where(inSeason).orderBy(asc(games.date), asc(games.time), asc(games.id)),
      db.select({ e: gameEvents }).from(gameEvents).innerJoin(games, eq(games.id, gameEvents.gameId)).where(inSeason)
        .orderBy(asc(gameEvents.period), asc(gameEvents.elapsed), asc(gameEvents.id)),
      db.select({ gameId: gameShots.gameId, teamId: gameShots.teamId, period: gameShots.period, shots: gameShots.shots })
        .from(gameShots).innerJoin(games, eq(games.id, gameShots.gameId)).where(inSeason),
      db.select({ gameId: gameLineups.gameId, teamId: gameLineups.teamId, playerId: gameLineups.playerId, starter: gameLineups.starter })
        .from(gameLineups).innerJoin(games, eq(games.id, gameLineups.gameId)).where(inSeason),
      db.select({
        gameId: gamePlayerStats.gameId, teamId: gamePlayerStats.teamId, playerId: gamePlayerStats.playerId, shots: gamePlayerStats.shots,
        toiSeconds: gamePlayerStats.toiSeconds, hits: gamePlayerStats.hits, blocks: gamePlayerStats.blocks, faceoffsWon: gamePlayerStats.faceoffsWon,
        faceoffsLost: gamePlayerStats.faceoffsLost, takeaways: gamePlayerStats.takeaways, giveaways: gamePlayerStats.giveaways,
      }).from(gamePlayerStats).innerJoin(games, eq(games.id, gamePlayerStats.gameId)).where(inSeason),
      db.select({ eventId: goalOnIce.eventId, teamId: goalOnIce.teamId, playerId: goalOnIce.playerId })
        .from(goalOnIce).innerJoin(gameEvents, eq(gameEvents.id, goalOnIce.eventId)).innerJoin(games, eq(games.id, gameEvents.gameId)).where(inSeason),
      db.select({ gameId: shootoutAttempts.gameId, teamId: shootoutAttempts.teamId, shooterId: shootoutAttempts.shooterId, goalieId: shootoutAttempts.goalieId, scored: shootoutAttempts.scored })
        .from(shootoutAttempts).innerJoin(games, eq(games.id, shootoutAttempts.gameId)).where(inSeason),
      penaltyRules(league.id),
    ]);
    const evBy = groupBy(evRows.map(r => r.e as EventLike & { gameId: number }), e => e.gameId);
    const shBy = groupBy(shRows, r => r.gameId);
    const analyses = new Map<number, GameAnalysis>();
    for (const g of gameRows) analyses.set(g.id, analyzeGame(g, evBy.get(g.id) || [], shBy.get(g.id) || [], league.rules, rules));
    return {
      games: gameRows as SeasonGame[],
      evBy,
      luBy: groupBy(luRows as LineupLike[], r => r.gameId),
      psBy: groupBy(psRows as PlayerGameStatLike[], r => r.gameId),
      oiBy: groupBy(oiRows as OnIce[], r => r.eventId),
      analyses,
      soBy: groupBy(soRows as ShootoutLike[], r => r.gameId),
      classById: new Map([...rules.classById].map(([id, c]) => [id, { name: c.name, minutes: c.minutes }])),
    };
  });
}

// ---------------------------------------------------------------------------------------------
// Standings, stats and leaders
// ---------------------------------------------------------------------------------------------

export function standingsFor(league: League, seasonId: number): Promise<Standings> {
  return cached(`standings:${seasonId}`, [scopes.results(league.id), scopes.league(league.id)], async () => {
    const [teamList, sd] = await Promise.all([seasonTeamList(league.id, seasonId), seasonData(league, seasonId, 'regular')]);
    return computeStandings(teamList, sd.games, pimByTeam(sd), league.rules);
  });
}

export interface PlayerStatExtras {
  player: PlayerLite;
  team: TeamLite;
  number: string | null;
  letter: string | null;
  rosterStatus: string | null;
  rookie: boolean;
  position: string;
  lastName: string;
}

export function skaterStatsFor(league: League, seasonId: number, gameType: GameType = 'regular') {
  return cached(`skaters:${seasonId}:${gameType}`, [scopes.results(league.id), scopes.league(league.id)], async () => {
    const [sd, pm, tm, ridx] = await Promise.all([
      seasonData(league, seasonId, gameType), leaguePlayers(league.id), leagueTeams(league.id), rosterIndex(league.id, seasonId),
    ]);
    const rookies = await rookieIds(league.id, seasonId);
    const rows: (ReturnType<typeof skaterTotals>[number] & PlayerStatExtras)[] = [];
    for (const r of skaterTotals(sd, league.rules.periods.count)) {
      const p = pm.get(r.playerId);
      const t = tm.get(r.teamId);
      if (!p || !t) continue;
      const ro = ridx.get(`${r.teamId}:${r.playerId}`);
      rows.push({ ...r, player: p, team: lite(t), number: ro?.number ?? null, letter: ro?.letter ?? null, rosterStatus: ro?.status ?? null, rookie: rookies.has(r.playerId), position: p.position, lastName: p.lastName });
    }
    rows.sort((a, b) => b.pts - a.pts || b.g - a.g || a.gp - b.gp || a.lastName.localeCompare(b.lastName));
    return rows;
  });
}
export type SkaterStat = Awaited<ReturnType<typeof skaterStatsFor>>[number];

export function goalieStatsFor(league: League, seasonId: number, gameType: GameType = 'regular') {
  return cached(`goalies:${seasonId}:${gameType}`, [scopes.results(league.id), scopes.league(league.id)], async () => {
    const [sd, pm, tm, ridx] = await Promise.all([
      seasonData(league, seasonId, gameType), leaguePlayers(league.id), leagueTeams(league.id), rosterIndex(league.id, seasonId),
    ]);
    const rookies = await rookieIds(league.id, seasonId);
    const rows: (ReturnType<typeof goalieTotals>[number] & PlayerStatExtras)[] = [];
    for (const r of goalieTotals(sd, league.rules)) {
      const p = pm.get(r.playerId);
      const t = tm.get(r.teamId);
      if (!p || !t) continue;
      const ro = ridx.get(`${r.teamId}:${r.playerId}`);
      rows.push({ ...r, player: p, team: lite(t), number: ro?.number ?? null, letter: ro?.letter ?? null, rosterStatus: ro?.status ?? null, rookie: rookies.has(r.playerId), position: p.position, lastName: p.lastName });
    }
    rows.sort((a, b) => b.w - a.w || (a.gaa ?? 99) - (b.gaa ?? 99));
    return rows;
  });
}
export type GoalieStat = Awaited<ReturnType<typeof goalieStatsFor>>[number];

export function teamStatsFor(league: League, seasonId: number, gameType: GameType = 'regular') {
  return cached(`teamstats:${seasonId}:${gameType}`, [scopes.results(league.id), scopes.league(league.id)], async () => {
    const [sd, list] = await Promise.all([seasonData(league, seasonId, gameType), seasonTeamList(league.id, seasonId)]);
    const byId = new Map(list.map(t => [t.id, t]));
    return teamTotals(sd, list.map(t => t.id))
      .map(r => ({ ...r, team: byId.get(r.teamId)! }))
      .sort((a, b) => b.gfpg - a.gfpg);
  });
}

export function leadersFor(league: League, seasonId: number, n = 5, gameType: GameType = 'regular') {
  return cached(`leaders:${seasonId}:${n}:${gameType}`, [scopes.results(league.id), scopes.league(league.id)], async () => {
    const [sk, gs, st] = await Promise.all([
      skaterStatsFor(league, seasonId, gameType), goalieStatsFor(league, seasonId, gameType), standingsFor(league, seasonId),
    ]);
    const maxGp = st.rows.reduce((m, r) => Math.max(m, r.gp), 0);
    return pickLeaders(sk, gs, maxGp, n, gameType === 'playoff');
  });
}

// ---------------------------------------------------------------------------------------------
// Clinch marks
// ---------------------------------------------------------------------------------------------

export interface ClinchStatus {
  marks: Map<number, { mark: Mark; title: string }>;
  legend: [Mark, string][];
  left: Map<number, number>;
  over: boolean;
  started: boolean;
  exact: boolean;
}

const NO_MARKS: ClinchStatus = { marks: new Map(), legend: [], left: new Map(), over: false, started: false, exact: false };

export async function clinchFor(league: League, seasonId: number): Promise<ClinchStatus> {
  if (!league.rules.clinch.show) return NO_MARKS;
  return cached(`clinch:${seasonId}`, [scopes.results(league.id), scopes.league(league.id)], async () => {
    const sd = await standingsFor(league, seasonId);
    const rows = sd.rows;
    const info = new Map<number, TeamPlace>();
    for (const d of sd.byDivision) d.rows.forEach((r, i) => info.set(r.team.id, { div: d.key, divFirst: i === 0, conf: '', confFirst: false }));
    for (const c of sd.byConference) c.rows.forEach((r, i) => Object.assign(info.get(r.team.id)!, { conf: c.key, confFirst: i === 0 }));
    const [season] = await db.select().from(seasons).where(eq(seasons.id, seasonId)).limit(1);
    // regular-season games each team has left: on the schedule, or still to be added
    const left = new Map(rows.map(r => [r.team.id, 0]));
    const pending = await db.select({ h: games.homeTeamId, a: games.awayTeamId }).from(games)
      .where(and(eq(games.seasonId, seasonId), eq(games.gameType, 'regular'), notInArray(games.status, ['final', 'cancelled'])));
    for (const g of pending) for (const id of [g.h, g.a]) if (left.has(id)) left.set(id, left.get(id)! + 1);
    const n = season?.gamesPerTeam || 0;
    if (n > 0) for (const r of rows) left.set(r.team.id, Math.max(left.get(r.team.id)!, n - r.gp));
    const over = rows.some(r => r.gp > 0) && rows.every(r => !left.get(r.team.id));
    const [{ c: seriesCount }] = await db.select({ c: sql<number>`count(*)::int` }).from(playoffSeries).where(eq(playoffSeries.seasonId, seasonId));
    const started = seriesCount > 0;
    const format = normalizeFormat(season?.playoffFormat);
    let inPlayoffs: Set<number> | null = null;
    if (started) {
      const pt = await db.select({ teamId: playoffTeams.teamId }).from(playoffTeams).where(eq(playoffTeams.seasonId, seasonId));
      inPlayoffs = new Set(pt.map(x => x.teamId));
    } else if (over) {
      inPlayoffs = new Set(planPlayoffs(sd, format).groups.flatMap(g => g.teams.map(t => t.team.id)));
    }
    const marks = decideMarks({
      rows, left, info, hasConf: sd.hasConferences, oneDivision: sd.byDivision.length < 2, format,
      settings: league.rules, key: sd.primary, over, inPlayoffs,
    });
    return {
      marks, legend: markLegend(marks), left, over, started,
      exact: !!limits(sd.primary, { pts: 0, gp: 0, w: 0, rw: 0, row: 0, l: 0 }, 0, league.rules),
    };
  });
}

// ---------------------------------------------------------------------------------------------
// Schedules
// ---------------------------------------------------------------------------------------------

export type ScheduleGame = GameRow & { home: TeamLite; away: TeamLite; ifNecessary: boolean };

export async function decorate(leagueId: number, rows: GameRow[]): Promise<ScheduleGame[]> {
  const tm = await leagueTeams(leagueId);
  const seriesIds = [...new Set(rows.map(g => g.seriesId).filter((x): x is number => !!x))];
  const bestOf = new Map<number, number>();
  if (seriesIds.length) {
    for (const s of await db.select({ id: playoffSeries.id, bestOf: playoffSeries.bestOf }).from(playoffSeries).where(inArray(playoffSeries.id, seriesIds))) {
      bestOf.set(s.id, s.bestOf);
    }
  }
  return rows.map(g => {
    const t = (id: number) => {
      const row = tm.get(id);
      return row ? lite(row) : unknownTeam(id);
    };
    // a playoff game the series may not need: "G5 · if necessary"
    const bo = g.seriesId ? bestOf.get(g.seriesId) : undefined;
    const num = Number.parseInt(String(g.gameNumber || '').replace(/\D/g, ''), 10) || 0;
    return { ...g, home: t(g.homeTeamId), away: t(g.awayTeamId), ifNecessary: !!(bo && g.status === 'scheduled' && num > Math.ceil(bo / 2)) };
  });
}

export interface ScheduleOptions {
  teamId?: number;
  gameType?: GameType;
  from?: string;
  to?: string;
  status?: string;
  /** include playoff games a series didn't need */
  withUnneeded?: boolean;
  limit?: number;
  order?: 'asc' | 'desc';
}

/** A season's games (playoff games a series didn't need are left out unless asked for). */
export function scheduleFor(league: Pick<League, 'id'>, seasonId: number, o: ScheduleOptions = {}): Promise<ScheduleGame[]> {
  const key = `sched:${seasonId}:${JSON.stringify(o)}`;
  return cached(key, [scopes.league(league.id), scopes.results(league.id)], async () => {
    const where: SQL[] = [eq(games.seasonId, seasonId)];
    if (!o.withUnneeded) where.push(eq(games.autoCancelled, false));
    if (o.teamId) where.push(or(eq(games.homeTeamId, o.teamId), eq(games.awayTeamId, o.teamId))!);
    if (o.gameType) where.push(eq(games.gameType, o.gameType));
    if (o.from) where.push(gte(games.date, o.from));
    if (o.to) where.push(lte(games.date, o.to));
    if (o.status) where.push(eq(games.status, o.status));
    const dir = o.order === 'desc' ? desc : asc;
    let q = db.select().from(games).where(and(...where)).orderBy(dir(games.date), dir(games.time), dir(games.id)).$dynamic();
    if (o.limit) q = q.limit(o.limit);
    return decorate(league.id, await q);
  }, 60_000);
}

/** The games around today, for score strips: recent results and what's next. */
export async function gamesAround(league: League, seasonId: number | null, days = { back: 4, ahead: 8 }): Promise<ScheduleGame[]> {
  const today = todayIn(league.timezone);
  const from = addDays(today, -days.back);
  const to = addDays(today, days.ahead);
  return cached(`around:${league.id}:${seasonId}:${from}:${to}`, [scopes.league(league.id), scopes.results(league.id)], async () => {
    const where: SQL[] = [eq(games.leagueId, league.id), gte(games.date, from), lte(games.date, to), eq(games.autoCancelled, false)];
    if (seasonId) where.push(eq(games.seasonId, seasonId));
    return decorate(league.id, await db.select().from(games).where(and(...where)).orderBy(asc(games.date), asc(games.time), asc(games.id)).limit(60));
  }, 30_000);
}

/** Live games, in one league or all of them. */
export async function liveGames(leagueId?: number): Promise<ScheduleGame[]> {
  const rows = await db.select().from(games)
    .where(leagueId ? and(eq(games.status, 'live'), eq(games.leagueId, leagueId)) : eq(games.status, 'live'))
    .orderBy(asc(games.startsAt), asc(games.id)).limit(200);
  const byLeague = groupBy(rows, g => g.leagueId);
  const out: ScheduleGame[] = [];
  for (const [lid, list] of byLeague) out.push(...(await decorate(lid, list)));
  return out;
}

export async function shotTotalsFor(gameIds: number[]): Promise<Map<string, number>> {
  const m = new Map<string, number>();
  if (!gameIds.length) return m;
  const rows = await db.select({ gameId: gameShots.gameId, teamId: gameShots.teamId, n: sql<number>`sum(${gameShots.shots})::int` })
    .from(gameShots).where(inArray(gameShots.gameId, gameIds)).groupBy(gameShots.gameId, gameShots.teamId);
  for (const r of rows) m.set(`${r.gameId}:${r.teamId}`, r.n);
  return m;
}

export async function headToHead(league: League, seasonId: number, t1: number, t2: number) {
  const rows = await db.select().from(games).where(and(
    eq(games.seasonId, seasonId), eq(games.autoCancelled, false),
    or(and(eq(games.homeTeamId, t1), eq(games.awayTeamId, t2)), and(eq(games.homeTeamId, t2), eq(games.awayTeamId, t1))),
  )).orderBy(asc(games.date), asc(games.time));
  const list = await decorate(league.id, rows);
  const rec: Record<number, number> = { [t1]: 0, [t2]: 0 };
  for (const g of list) {
    if (g.status === 'final' && g.homeScore !== g.awayScore) rec[g.homeScore > g.awayScore ? g.homeTeamId : g.awayTeamId]++;
  }
  return { games: list, rec };
}

// ---------------------------------------------------------------------------------------------
// One game
// ---------------------------------------------------------------------------------------------

export interface PlayerRef extends PlayerLite {
  number: string | null;
  letter: string | null;
  rosterStatus: string | null;
}

/** Season-to-date goal and assist counts at the moment of each goal in a game: "(5)". */
function goalCounts(leagueId: number, g: GameRow): Promise<Map<number, { g?: number; a1?: number; a2?: number }>> {
  return cached(`goalcounts:${g.id}`, [scopes.results(leagueId), scopes.game(g.id)], async () => {
    const rows = await db.select({ id: gameEvents.id, gid: games.id, playerId: gameEvents.playerId, assist1Id: gameEvents.assist1Id, assist2Id: gameEvents.assist2Id })
      .from(gameEvents).innerJoin(games, eq(games.id, gameEvents.gameId))
      .where(and(eq(games.seasonId, g.seasonId), eq(games.gameType, g.gameType), eq(gameEvents.type, 'goal'),
        or(lt(games.date, g.date), eq(games.id, g.id)), or(eq(games.status, 'final'), eq(games.id, g.id))))
      .orderBy(asc(games.date), asc(games.time), asc(games.id), asc(gameEvents.period), asc(gameEvents.elapsed), asc(gameEvents.id));
    const out = new Map<number, { g?: number; a1?: number; a2?: number }>();
    const gc = new Map<number, number>();
    const ac = new Map<number, number>();
    for (const r of rows) {
      const c: { g?: number; a1?: number; a2?: number } = {};
      if (r.playerId) gc.set(r.playerId, (c.g = (gc.get(r.playerId) || 0) + 1));
      if (r.assist1Id) ac.set(r.assist1Id, (c.a1 = (ac.get(r.assist1Id) || 0) + 1));
      if (r.assist2Id) ac.set(r.assist2Id, (c.a2 = (ac.get(r.assist2Id) || 0) + 1));
      if (r.gid === g.id) out.set(r.id, c);
    }
    return out;
  });
}

export async function getGame(gameId: number): Promise<GameRow | null> {
  const [g] = await db.select().from(games).where(eq(games.id, gameId)).limit(1);
  return g ?? null;
}

/** Everything a game page shows. Finished games are cached; live ones are worked out each time. */
export async function gameDetail(league: League, gameId: number) {
  const g = await getGame(gameId);
  if (!g || g.leagueId !== league.id) return null;
  if (g.status === 'live') return buildGameDetail(league, g);
  return cached(`game:${g.id}:${g.version}`, [scopes.game(g.id), scopes.league(league.id)], () => buildGameDetail(league, g));
}

/** The counts typed in for each player that a box score can show (beyond shots and time on ice). */
const BOX_COUNTS = ['hits', 'blk', 'fow', 'fol', 'foPct', 'tk', 'gv'] as const;
type BoxCount = (typeof BOX_COUNTS)[number];

async function buildGameDetail(league: League, g: GameRow) {
  const [tm, pm, ridx, rules, events, shotRows, lineupRows, onIceRows, pstats, counts] = await Promise.all([
    leagueTeams(league.id), leaguePlayers(league.id), rosterIndex(league.id, g.seasonId), penaltyRules(league.id),
    db.select().from(gameEvents).where(eq(gameEvents.gameId, g.id)).orderBy(asc(gameEvents.period), asc(gameEvents.elapsed), asc(gameEvents.id)),
    db.select().from(gameShots).where(eq(gameShots.gameId, g.id)),
    db.select().from(gameLineups).where(eq(gameLineups.gameId, g.id)),
    db.select({ eventId: goalOnIce.eventId, teamId: goalOnIce.teamId, playerId: goalOnIce.playerId })
      .from(goalOnIce).innerJoin(gameEvents, eq(gameEvents.id, goalOnIce.eventId)).where(eq(gameEvents.gameId, g.id)),
    db.select().from(gamePlayerStats).where(eq(gamePlayerStats.gameId, g.id)),
    goalCounts(league.id, g),
  ]);
  const N = league.rules.periods.count;
  const an = analyzeGame(g, events, shotRows, league.rules, rules);
  const shown = (k: string) => statShown(league.rules.playerStats, 'skater', k);
  const teamOf = (id: number) => {
    const t = tm.get(id);
    return t ? lite(t) : unknownTeam(id);
  };
  const home = teamOf(g.homeTeamId);
  const away = teamOf(g.awayTeamId);
  const pInfo = (pid: number | null | undefined, tid: number | null | undefined): PlayerRef | null => {
    if (!pid) return null;
    const p = pm.get(pid);
    if (!p) return null;
    const ro = tid ? ridx.get(`${tid}:${pid}`) : undefined;
    const lu = lineupRows.find(l => l.playerId === pid);
    return { ...p, number: lu?.number ?? ro?.number ?? null, letter: ro?.letter ?? null, rosterStatus: ro?.status ?? null };
  };
  const pl = (p: number) => periodLabel(p, N);

  const goals = an.goals.map(gl => ({
    ...gl, team: teamOf(gl.teamId), periodLabel: pl(gl.period), time: mmss(gl.elapsed),
    scorer: pInfo(gl.playerId, gl.teamId), a1: pInfo(gl.assist1Id, gl.teamId), a2: pInfo(gl.assist2Id, gl.teamId),
    counts: counts.get(gl.id) || {},
  }));
  const penalties = events.filter(e => e.type === 'penalty').map(e => ({
    ...e, team: teamOf(e.teamId), periodLabel: pl(e.period), time: mmss(e.elapsed), player: pInfo(e.playerId, e.teamId),
    servedBy: e.servedById ? pInfo(e.servedById, e.teamId) : null,
    lengthNote: lengthNote(rules, e), review: needsReview(rules, e),
  }));
  const goalieChanges = events.filter(e => e.type === 'goalie').map(e => ({
    ...e, team: teamOf(e.teamId), periodLabel: pl(e.period), time: mmss(e.elapsed), player: pInfo(e.playerId, e.teamId),
  }));
  const goalies = an.goalies.map(r => ({
    ...r, team: teamOf(r.teamId), player: pInfo(r.playerId, r.teamId),
    sv: r.sa - r.ga, svPct: r.sa ? (r.sa - r.ga) / r.sa : null, toiText: mmss(r.toi),
  }));

  // each player's line for the game
  type Counts = Record<BoxCount, number | null>;
  type Line = { pid: number; tid: number; g: number; a: number; pim: number; pm: number; sog: number | null; toi: number | null } & Counts;
  const line = new Map<number, Line>();
  const L = (pid: number, tid: number) => {
    let r = line.get(pid);
    if (!r) {
      r = { pid, tid, g: 0, a: 0, pim: 0, pm: 0, sog: null, toi: null, hits: null, blk: null, fow: null, fol: null, foPct: null, tk: null, gv: null };
      line.set(pid, r);
    }
    return r;
  };
  for (const l of lineupRows) L(l.playerId, l.teamId);
  const onIce = groupBy(onIceRows, r => r.eventId);
  for (const gl of an.goals) {
    if (gl.playerId) L(gl.playerId, gl.teamId).g++;
    if (gl.assist1Id) L(gl.assist1Id, gl.teamId).a++;
    if (gl.assist2Id) L(gl.assist2Id, gl.teamId).a++;
    if (countsForPlusMinus(gl)) for (const o of onIce.get(gl.id) || []) L(o.playerId, o.teamId).pm += o.teamId === gl.teamId ? 1 : -1;
  }
  for (const e of events) if (e.type === 'penalty' && e.playerId) L(e.playerId, e.teamId).pim += e.pim || 0;
  for (const ps of pstats) {
    const r = L(ps.playerId, ps.teamId);
    r.sog = ps.shots;
    r.toi = ps.toiSeconds;
    const fo = (ps.faceoffsWon ?? 0) + (ps.faceoffsLost ?? 0);
    Object.assign(r, { hits: ps.hits, blk: ps.blocks, fow: ps.faceoffsWon, fol: ps.faceoffsLost, foPct: fo ? (ps.faceoffsWon ?? 0) / fo : null, tk: ps.takeaways, gv: ps.giveaways });
  }
  const posOrder: Record<string, number> = { C: 0, LW: 0, RW: 0, F: 0, D: 1, G: 2 };
  const lineups: Record<number, (PlayerRef & { g: number; a: number; pts: number; pim: number; pm: number; sog: number | null; toi: number | null; starter: boolean } & Counts)[]> = {
    [g.homeTeamId]: [], [g.awayTeamId]: [],
  };
  for (const r of line.values()) {
    const info = pInfo(r.pid, r.tid);
    if (!info || !lineups[r.tid]) continue;
    const starter = !!lineupRows.find(l => l.playerId === r.pid)?.starter;
    lineups[r.tid].push({
      ...info, g: r.g, a: r.a, pts: r.g + r.a, pim: r.pim, pm: r.pm, sog: r.sog, toi: r.toi, starter,
      hits: r.hits, blk: r.blk, fow: r.fow, fol: r.fol, foPct: r.foPct, tk: r.tk, gv: r.gv,
    });
  }
  for (const k of Object.keys(lineups)) {
    lineups[Number(k)].sort((a, b) => (posOrder[a.position] ?? 0) - (posOrder[b.position] ?? 0)
      || (Number.parseInt(a.number || '', 10) || 99) - (Number.parseInt(b.number || '', 10) || 99));
  }

  const periods: { n: number; label: string }[] = [];
  const maxP = Math.max(N, an.lastPeriod);
  for (let p = 1; p <= maxP; p++) periods.push({ n: p, label: pl(p) });
  const summaryPeriods = g.status === 'live' ? periods.filter(p => p.n <= Math.max(1, g.period)) : periods;

  const stars = [g.star1Id, g.star2Id, g.star3Id].map(pid => {
    if (!pid) return null;
    const lu = lineupRows.find(l => l.playerId === pid);
    const ev = events.find(e => e.playerId === pid || e.assist1Id === pid || e.assist2Id === pid);
    const tid = lu ? lu.teamId : ev ? ev.teamId : null;
    const info = pInfo(pid, tid);
    if (!info) return null;
    const ln = line.get(pid);
    const gl = an.goalies.find(x => x.playerId === pid);
    return { ...info, team: tid ? teamOf(tid) : null, line: ln ? { g: ln.g, a: ln.a } : null, goalie: gl ? { sa: gl.sa, ga: gl.ga } : null };
  });

  return {
    game: g, home, away, goals, penalties, goalieChanges, goalies, periods, summaryPeriods, stars,
    shots: an.shots, shotTotals: an.shotTotals, scoreByPeriod: an.scoreByPeriod, ppOpp: an.ppOpp,
    ppGoals: {
      [g.homeTeamId]: an.goals.filter(x => x.teamId === g.homeTeamId && x.strength === 'PP').length,
      [g.awayTeamId]: an.goals.filter(x => x.teamId === g.awayTeamId && x.strength === 'PP').length,
    } as Record<number, number>,
    pim: {
      [g.homeTeamId]: penalties.filter(x => x.teamId === g.homeTeamId).reduce((s, x) => s + (x.pim || 0), 0),
      [g.awayTeamId]: penalties.filter(x => x.teamId === g.awayTeamId).reduce((s, x) => s + (x.pim || 0), 0),
    } as Record<number, number>,
    lineups, hasLineups: lineupRows.length > 0, analysis: an,
    // the league's stats (Office → Rules → Player stats) that this game has numbers for
    hasPlusMinus: onIce.size > 0 && shown('pm'), hasPlayerShots: pstats.some(x => x.shots != null) && shown('sog'),
    hasToi: pstats.some(x => x.toiSeconds != null) && shown('atoi'), hasPim: shown('pim'),
    counts: BOX_COUNTS.filter(k => shown(k) && [...line.values()].some(r => r[k] != null))
      .map(k => ({ key: k, label: statDef('skater', k)?.label ?? k, title: statDef('skater', k)?.title ?? k, pct: k === 'foPct' })),
    hasSO: g.finalType === 'SO', regulation: N,
  };
}
export type GameDetail = NonNullable<Awaited<ReturnType<typeof gameDetail>>>;

// ---------------------------------------------------------------------------------------------
// Players and teams
// ---------------------------------------------------------------------------------------------

/** A team's roster for a season: forwards, then defence, then goalies, by number. */
export async function teamRoster(leagueId: number, seasonId: number, teamId: number) {
  const rows = await db.select({
    rosterId: rosterEntries.id, number: rosterEntries.number, status: rosterEntries.status, letter: rosterEntries.letter,
    rookie: sql<boolean>`exists (select 1 from ${rookieSeasons} where ${rookieSeasons.seasonId} = ${rosterEntries.seasonId} and ${rookieSeasons.playerId} = ${rosterEntries.playerId})`,
    player: players,
  }).from(rosterEntries).innerJoin(players, eq(players.id, rosterEntries.playerId))
    .where(and(eq(rosterEntries.leagueId, leagueId), eq(rosterEntries.seasonId, seasonId), eq(rosterEntries.teamId, teamId)));
  const grp = (p: string) => (p === 'G' ? 2 : p === 'D' ? 1 : 0);
  return rows.sort((a, b) => grp(a.player.position) - grp(b.player.position)
    || (Number.parseInt(a.number || '', 10) || 999) - (Number.parseInt(b.number || '', 10) || 999)
    || a.player.lastName.localeCompare(b.player.lastName));
}

/** Every season a player was on a roster, newest first. */
export async function playerSeasons(playerId: number) {
  return db.select({
    rosterId: rosterEntries.id, seasonId: rosterEntries.seasonId, teamId: rosterEntries.teamId, number: rosterEntries.number,
    status: rosterEntries.status, letter: rosterEntries.letter, seasonName: seasons.name, startDate: seasons.startDate, isCurrent: seasons.isCurrent,
    rookie: sql<boolean>`exists (select 1 from ${rookieSeasons} where ${rookieSeasons.seasonId} = ${rosterEntries.seasonId} and ${rookieSeasons.playerId} = ${rosterEntries.playerId})`,
  }).from(rosterEntries).innerJoin(seasons, eq(seasons.id, rosterEntries.seasonId))
    .where(eq(rosterEntries.playerId, playerId))
    .orderBy(desc(seasons.startDate), desc(seasons.id), sql`case when ${rosterEntries.status} in ('traded', 'released') then 1 else 0 end`, desc(rosterEntries.id));
}

/** A player's games in a season, newest first. */
export async function playerGameLog(league: League, playerId: number, seasonId: number, gameType: GameType = 'regular') {
  const [sd, tm] = await Promise.all([seasonData(league, seasonId, gameType), leagueTeams(league.id)]);
  const log = [];
  for (const g of sd.games) {
    const lu = (sd.luBy.get(g.id) || []).find(l => l.playerId === playerId);
    const evs = sd.evBy.get(g.id) || [];
    const an = sd.analyses.get(g.id)!;
    const involvedEvent = evs.find(e => e.playerId === playerId || e.assist1Id === playerId || e.assist2Id === playerId);
    if (!lu && !involvedEvent) continue;
    let tid = lu ? lu.teamId : involvedEvent!.teamId;
    const goalie = an.goalies.find(x => x.playerId === playerId);
    if (goalie) tid = goalie.teamId;
    const opp = tid === g.homeTeamId ? g.awayTeamId : g.homeTeamId;
    const gf = (tid === g.homeTeamId ? g.homeScore : g.awayScore) ?? 0;
    const ga = (tid === g.homeTeamId ? g.awayScore : g.homeScore) ?? 0;
    let gl = 0;
    let a = 0;
    let pim = 0;
    let pm = 0;
    for (const x of an.goals) {
      if (x.playerId === playerId) gl++;
      if (x.assist1Id === playerId || x.assist2Id === playerId) a++;
      if (countsForPlusMinus(x)) for (const o of sd.oiBy.get(x.id) || []) if (o.playerId === playerId) pm += o.teamId === x.teamId ? 1 : -1;
    }
    for (const e of evs) if (e.type === 'penalty' && e.playerId === playerId) pim += e.pim || 0;
    const ps = (sd.psBy.get(g.id) || []).find(x => x.playerId === playerId);
    const res = resultFor(g, tid);
    const extra = g.finalType && g.finalType !== 'REG' ? ` ${g.finalType}` : '';
    const team = tm.get(tid);
    const oppTeam = tm.get(opp);
    log.push({
      game: g, home: tid === g.homeTeamId, team: team ? lite(team) : unknownTeam(tid), opp: oppTeam ? lite(oppTeam) : unknownTeam(opp),
      result: `${res} ${gf}-${ga}${extra}`, g: gl, a, pts: gl + a, pim, pm, sog: ps?.shots ?? null, toi: ps?.toiSeconds ?? null,
      hits: ps?.hits ?? null, blk: ps?.blocks ?? null, fow: ps?.faceoffsWon ?? null, fol: ps?.faceoffsLost ?? null, tk: ps?.takeaways ?? null, gv: ps?.giveaways ?? null,
      goalie: goalie ? { ...goalie, svPct: goalie.sa ? (goalie.sa - goalie.ga) / goalie.sa : null } : null,
    });
  }
  return log.reverse();
}

// ---------------------------------------------------------------------------------------------
// Playoffs
// ---------------------------------------------------------------------------------------------

/** The bracket: rounds of series with wins so far (from the series table, or grouped from games). */
export async function playoffBracket(league: League, seasonId: number) {
  const [series, list] = await Promise.all([
    db.select().from(playoffSeries).where(eq(playoffSeries.seasonId, seasonId)).orderBy(asc(playoffSeries.round), asc(playoffSeries.slot)),
    scheduleFor(league, seasonId, { gameType: 'playoff' }),
  ]);
  const tm = await leagueTeams(league.id);
  const t = (id: number | null) => (id ? (tm.get(id) ? lite(tm.get(id)!) : unknownTeam(id)) : null);
  if (series.length) {
    const rounds = new Map<number, { round: number; name: string; series: unknown[] }>();
    for (const s of series) {
      const sg = list.filter(g => g.seriesId === s.id);
      const wins: Record<number, number> = {};
      if (s.highTeamId) wins[s.highTeamId] = 0;
      if (s.lowTeamId) wins[s.lowTeamId] = 0;
      for (const g of sg) {
        if (g.status === 'final' && g.homeScore !== g.awayScore) {
          const w = g.homeScore > g.awayScore ? g.homeTeamId : g.awayTeamId;
          wins[w] = (wins[w] || 0) + 1;
        }
      }
      const need = Math.ceil(s.bestOf / 2);
      const winnerTeamId = Object.entries(wins).find(([, n]) => n >= need)?.[0];
      if (!rounds.has(s.round)) rounds.set(s.round, { round: s.round, name: s.roundName, series: [] });
      rounds.get(s.round)!.series.push({
        id: s.id, slot: s.slot, group: s.groupName, bestOf: s.bestOf, high: t(s.highTeamId), low: t(s.lowTeamId),
        wins, games: sg, winnerTeamId: winnerTeamId ? Number(winnerTeamId) : null,
      });
    }
    return [...rounds.values()];
  }
  // games without a bracket (an imported season): one series per pair of teams
  const pairs = new Map<string, { high: TeamLite; low: TeamLite; wins: Record<number, number>; games: ScheduleGame[]; first: string }>();
  for (const g of list) {
    const key = [g.homeTeamId, g.awayTeamId].sort((a, b) => a - b).join('-');
    let p = pairs.get(key);
    if (!p) {
      p = { high: g.home, low: g.away, wins: { [g.homeTeamId]: 0, [g.awayTeamId]: 0 }, games: [], first: g.date };
      pairs.set(key, p);
    }
    p.games.push(g);
    if (g.status === 'final' && g.homeScore !== g.awayScore) p.wins[g.homeScore > g.awayScore ? g.homeTeamId : g.awayTeamId]++;
  }
  return pairs.size ? [{ round: 1, name: 'Playoffs', series: [...pairs.values()].sort((a, b) => a.first.localeCompare(b.first)) }] : [];
}

/** Did a team play in a season? (for team pages of past seasons) */
export async function teamInSeason(leagueId: number, seasonId: number, teamId: number): Promise<boolean> {
  return (await seasonTeamList(leagueId, seasonId)).some(t => t.id === teamId);
}



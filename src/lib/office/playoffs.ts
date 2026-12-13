// Running the playoffs from the office: seeding from the standings (planPlayoffs), creating the
// playoff teams, the first round's series and their games, then each next round as series end,
// undoing the last round, editing a series, and keeping a decided series' extra games out of the
// way (syncSeries, also run by the game-event listener when a playoff game is made final).
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { db, type Tx } from '@/db';
import { inTx, withActor } from '@/db/actor';
import { gameEvents, games, playoffSeries, playoffTeams, seasons, teams } from '@/db/schema';
import { invalidateLeague } from '@/lib/cache';
import { zonedToUtc } from '@/lib/dates';
import { leagueTeams, standingsFor } from '@/lib/hockey/queries';
import { firstRound, normalizeFormat, planPlayoffs, type Format, type Plan } from '@/lib/hockey/playoffs';
import type { Standings } from '@/lib/hockey/standings';
import type { League, SeasonRow } from '@/lib/leagues';
import { emitGameEvent } from '@/lib/game-events';
import { publishGame } from '@/lib/live/publish';
import { teamName } from '@/lib/text';
import {
  gameNo, nextMatchups, seriesGames, seriesStatus, seriesWinner, seriesWins, suggestedStart, type Entrant, type ScheduleOptions,
} from './bracket';
import { actorFor, type Office } from './context';
import { gamesChanged, type GameRow } from './games';

export type SeriesRow = typeof playoffSeries.$inferSelect;
export type PlayoffTeamRow = typeof playoffTeams.$inferSelect;

export interface SeriesView extends SeriesRow {
  games: GameRow[];
  wins: Record<number, number>;
  winnerTeamId: number | null;
  status: string;
  /** games played (final) */
  played: number;
}

export interface PlayoffState {
  format: Format;
  started: boolean;
  teams: PlayoffTeamRow[];
  rounds: { round: number; name: string; series: SeriesView[] }[];
  lastRound: number;
  /** every series of the last round has a winner */
  roundDone: boolean;
  champion: number | null;
  /** the date of the last playoff (or regular-season) game, for the next round's start */
  lastGameDate: string | null;
}

/** Where a season's playoffs are. */
export async function playoffState(league: League, season: SeasonRow): Promise<PlayoffState> {
  const [series, pteams, pgames, tm, [last]] = await Promise.all([
    db.select().from(playoffSeries).where(eq(playoffSeries.seasonId, season.id)).orderBy(asc(playoffSeries.round), asc(playoffSeries.slot)),
    db.select().from(playoffTeams).where(eq(playoffTeams.seasonId, season.id)).orderBy(asc(playoffTeams.groupName), asc(playoffTeams.seed)),
    db.select().from(games).where(and(eq(games.seasonId, season.id), sql`${games.seriesId} is not null`)).orderBy(asc(games.date), asc(games.time), asc(games.id)),
    leagueTeams(league.id),
    db.select({ d: sql<string>`max(${games.date})` }).from(games).where(and(eq(games.seasonId, season.id), sql`${games.status} <> 'cancelled'`)),
  ]);
  const name = (id: number) => tm.get(id)?.name || 'Team';
  const rounds = new Map<number, { round: number; name: string; series: SeriesView[] }>();
  for (const s of series) {
    const sg = pgames.filter(g => g.seriesId === s.id).sort((a, b) => gameNo(a.gameNumber) - gameNo(b.gameNumber) || a.date.localeCompare(b.date));
    const view: SeriesView = {
      ...s, games: sg, wins: seriesWins(s, sg), winnerTeamId: seriesWinner(s, sg), status: seriesStatus(s, sg, name),
      played: sg.filter(g => g.status === 'final').length,
    };
    if (!rounds.has(s.round)) rounds.set(s.round, { round: s.round, name: s.roundName, series: [] });
    rounds.get(s.round)!.series.push(view);
  }
  const list = [...rounds.values()];
  const lastRound = list.length ? list[list.length - 1].round : 0;
  const lastSeries = list.length ? list[list.length - 1].series : [];
  const roundDone = lastSeries.length > 0 && lastSeries.every(s => s.winnerTeamId);
  const champion = roundDone && lastSeries.length === 1 && lastSeries[0].lowTeamId ? lastSeries[0].winnerTeamId : null;
  return {
    format: normalizeFormat(season.playoffFormat), started: series.length > 0, teams: pteams, rounds: list, lastRound, roundDone, champion,
    lastGameDate: last?.d ?? null,
  };
}

/** The seeded bracket if the season ended now, with the office's changes to who takes which seed. */
export async function previewPlan(league: League, season: SeasonRow, format: Format, overrides: Record<string, number> = {}): Promise<{ plan: Plan; standings: Standings; error?: string }> {
  const standings = await standingsFor(league, season.id);
  const base = planPlayoffs(standings, format);
  const rowOf = new Map(standings.rows.map(r => [r.team.id, r]));
  let changed = false;
  const groups = base.groups.map((g, gi) => ({
    ...g,
    teams: g.teams.map(t => {
      const want = overrides[`${gi}:${t.seed}`];
      if (!want || want === t.team.id) return t;
      const r = rowOf.get(want);
      if (!r) return t;
      changed = true;
      return { team: r.team, row: r, seed: t.seed, rank: r.rank, how: 'Placed by the league office' };
    }),
  }));
  const plan = changed ? { ...base, groups } : base;
  const ids = plan.groups.flatMap(g => g.teams.map(t => t.team.id));
  const error = new Set(ids).size !== ids.length ? 'A team holds two places in the bracket. Give each place a different team.' : undefined;
  return { plan, standings, error };
}

/** Insert a series' games (G1 to G<bestOf>, or from a later number). Returns their ids. */
async function insertSeriesGames(tx: Tx, league: League, seasonId: number, s: { id: number; high: number; low: number; bestOf: number }, format: Format, o: ScheduleOptions, from = 1): Promise<number[]> {
  const planned = seriesGames(s.high, s.low, s.bestOf, format.home, o, from);
  if (!planned.length) return [];
  const homeIds = [...new Set(planned.map(p => p.homeTeamId))];
  const venueRows = await tx.select({ id: teams.id, v: teams.homeVenueId }).from(teams).where(inArray(teams.id, homeIds));
  const venue = new Map(venueRows.map(r => [r.id, r.v]));
  const rows = await tx.insert(games).values(planned.map(p => ({
    leagueId: league.id, seasonId, gameType: 'playoff', gameNumber: `G${p.n}`, date: p.date, time: p.time,
    startsAt: zonedToUtc(p.date, p.time, league.timezone), homeTeamId: p.homeTeamId, awayTeamId: p.awayTeamId,
    venueId: venue.get(p.homeTeamId) ?? null, seriesId: s.id,
  }))).returning({ id: games.id });
  return rows.map(r => r.id);
}

export interface StartInput {
  format: Format;
  overrides: Record<string, number>;
  schedule: (ScheduleOptions & { on: boolean });
}

/** Seed the playoffs and create the first round. */
export async function startPlayoffs(o: Office, season: SeasonRow, input: StartInput): Promise<{ error?: string; ok?: string }> {
  const { plan, error } = await previewPlan(o.league, season, input.format, input.overrides);
  if (error) return { error };
  const matchups = firstRound(plan);
  if (!matchups.length || plan.groups.reduce((n, g) => n + g.teams.length, 0) < 2) {
    return { error: 'Fewer than two teams qualify. Check the playoff format and the standings.' };
  }
  const first = plan.rounds[0] ?? { name: 'Round 1', bestOf: 7 };
  let created: number[] = [];
  const result = await withActor(await actorFor(o, 'playoffs'), async tx => {
    const [exists] = await tx.select({ id: playoffSeries.id }).from(playoffSeries).where(eq(playoffSeries.seasonId, season.id)).limit(1);
    if (exists) return 'started';
    await tx.delete(playoffTeams).where(eq(playoffTeams.seasonId, season.id));
    await tx.insert(playoffTeams).values(plan.groups.flatMap(g => g.teams.map(t => ({
      seasonId: season.id, teamId: t.team.id, leagueId: o.league.id, seed: t.seed, groupName: plan.groups.length > 1 ? g.name || null : null, rank: t.rank, how: t.how,
    }))));
    for (const m of matchups) {
      const [s] = await tx.insert(playoffSeries).values({
        leagueId: o.league.id, seasonId: season.id, round: 1, slot: m.slot, roundName: first.name, groupName: m.group || null, bestOf: first.bestOf,
        highTeamId: m.high.team.id, lowTeamId: m.low?.team.id ?? null,
      }).returning({ id: playoffSeries.id });
      if (input.schedule.on && m.low) {
        created = created.concat(await insertSeriesGames(tx, o.league, season.id, { id: s.id, high: m.high.team.id, low: m.low.team.id, bestOf: first.bestOf }, input.format, input.schedule));
      }
    }
    await tx.update(seasons).set({ playoffFormat: { ...input.format, rounds: plan.rounds } }).where(and(eq(seasons.id, season.id), eq(seasons.leagueId, o.league.id)));
    return 'ok';
  });
  if (result === 'started') return { error: 'The playoffs have already started.' };
  await gamesChanged(o, created.map(id => ({ id, kind: 'scheduled' })));
  return { ok: `The playoffs are on: ${matchups.length} series in the ${first.name}${created.length ? `, ${created.length} games scheduled` : ''}.` };
}

/** The next round, once every series of the last one has a winner. */
export async function startNextRound(o: Office, season: SeasonRow, schedule: ScheduleOptions & { on: boolean }): Promise<{ error?: string; ok?: string }> {
  const st = await playoffState(o.league, season);
  if (!st.started) return { error: 'The playoffs haven’t started.' };
  if (st.champion) return { error: 'The playoffs are over.' };
  const last = st.rounds[st.rounds.length - 1];
  if (!st.roundDone) return { error: `Every series of the ${last.name} needs a winner first.` };
  const seedOf = new Map(st.teams.map(t => [t.teamId, t]));
  const winners = last.series.map(s => {
    const id = s.winnerTeamId!;
    const pt = seedOf.get(id);
    const entrant: Entrant = { teamId: id, seed: pt?.seed ?? 99, rank: pt?.rank ?? 99, group: pt?.groupName ?? null };
    return { slot: s.slot, group: s.groupName, entrant };
  });
  const matchups = nextMatchups(winners, st.format.reseed);
  if (!matchups.length) return { error: 'There is no next round: the last series decided the champion.' };
  const round = st.lastRound + 1;
  const left = Math.ceil(Math.log2(Math.max(2, winners.length)));
  const info = st.format.rounds[round - 1] ?? { name: left <= 1 ? 'Final' : left === 2 ? 'Semifinals' : `Round ${round}`, bestOf: 7 };
  let created: number[] = [];
  const result = await withActor(await actorFor(o, 'playoffs'), async tx => {
    const [exists] = await tx.select({ id: playoffSeries.id }).from(playoffSeries)
      .where(and(eq(playoffSeries.seasonId, season.id), eq(playoffSeries.round, round))).limit(1);
    if (exists) return 'exists';
    for (const m of matchups) {
      const [s] = await tx.insert(playoffSeries).values({
        leagueId: o.league.id, seasonId: season.id, round, slot: m.slot, roundName: info.name, groupName: m.group, bestOf: info.bestOf,
        highTeamId: m.high.teamId, lowTeamId: m.low?.teamId ?? null,
      }).returning({ id: playoffSeries.id });
      if (schedule.on && m.low) {
        created = created.concat(await insertSeriesGames(tx, o.league, season.id, { id: s.id, high: m.high.teamId, low: m.low.teamId, bestOf: info.bestOf }, st.format, schedule));
      }
    }
    return 'ok';
  });
  if (result === 'exists') return { error: 'That round already exists. Reload the page.' };
  await gamesChanged(o, created.map(id => ({ id, kind: 'scheduled' })));
  return { ok: `${info.name} created: ${matchups.length} series${created.length ? `, ${created.length} games scheduled` : ''}.` };
}

/** Take back the last round (its series and games), if none of its games has been played. */
export async function undoLastRound(o: Office, season: SeasonRow): Promise<{ error?: string; ok?: string }> {
  const series = await db.select().from(playoffSeries).where(eq(playoffSeries.seasonId, season.id));
  if (!series.length) return { error: 'The playoffs haven’t started.' };
  const round = Math.max(...series.map(s => s.round));
  const ids = series.filter(s => s.round === round).map(s => s.id);
  const roundGames = await db.select({ id: games.id, status: games.status, homeTeamId: games.homeTeamId, awayTeamId: games.awayTeamId })
    .from(games).where(inArray(games.seriesId, ids));
  if (roundGames.some(g => g.status === 'live' || g.status === 'final')) {
    return { error: 'A game of this round has been played, so the round can’t be undone. Reopen its games in the scoring console first.' };
  }
  const gameIds = roundGames.map(g => g.id);
  if (gameIds.length) {
    const [ev] = await db.select({ id: gameEvents.id }).from(gameEvents).where(inArray(gameEvents.gameId, gameIds)).limit(1);
    if (ev) return { error: 'A game of this round has goals or penalties recorded. Clear them in the scoring console first.' };
  }
  const name = series.find(s => s.round === round)?.roundName || `Round ${round}`;
  await withActor(await actorFor(o, 'playoffs'), async tx => {
    if (gameIds.length) await tx.delete(games).where(and(inArray(games.id, gameIds), eq(games.leagueId, o.league.id)));
    await tx.delete(playoffSeries).where(and(inArray(playoffSeries.id, ids), eq(playoffSeries.leagueId, o.league.id)));
    if (round === 1) await tx.delete(playoffTeams).where(and(eq(playoffTeams.seasonId, season.id), eq(playoffTeams.leagueId, o.league.id)));
  });
  invalidateLeague(o.league.id);
  return { ok: round === 1 ? 'The playoffs were reset: the first round and its games are gone.' : `The ${name} was undone.` };
}

export interface SeriesEdit {
  roundName: string;
  bestOf: number;
  /** give the other team home ice (only before a game is played) */
  swap: boolean;
  /** days between games added to a longer series */
  gap: number;
}

/** Change a series: its name, its length (games are added or removed) or who has home ice. */
export async function editSeries(o: Office, season: SeasonRow, seriesId: number, e: SeriesEdit): Promise<{ error?: string; ok?: string }> {
  const [s] = await db.select().from(playoffSeries)
    .where(and(eq(playoffSeries.id, seriesId), eq(playoffSeries.seasonId, season.id), eq(playoffSeries.leagueId, o.league.id))).limit(1);
  if (!s) return { error: 'That series is gone. Reload the page.' };
  const sg = await db.select().from(games).where(eq(games.seriesId, s.id));
  const playedGames = sg.filter(g => g.status === 'final' || g.status === 'live');
  if (e.swap && playedGames.length) return { error: 'Home ice can’t change once a game of the series has been played.' };
  if (e.swap && !s.lowTeamId) return { error: 'A bye has no opponent to swap with.' };
  if (playedGames.some(g => gameNo(g.gameNumber) > e.bestOf)) return { error: `Games past game ${e.bestOf} have been played: the series can’t be that short.` };
  const format = normalizeFormat(season.playoffFormat);
  const high = e.swap ? s.lowTeamId! : s.highTeamId!;
  const low = e.swap ? s.highTeamId! : s.lowTeamId;
  const changed: number[] = [];
  let created: number[] = [];
  await withActor(await actorFor(o, 'playoffs'), async tx => {
    await tx.update(playoffSeries).set({ roundName: e.roundName, bestOf: e.bestOf, highTeamId: high, lowTeamId: low }).where(eq(playoffSeries.id, s.id));
    if (!low) return;
    const open = sg.filter(g => g.status !== 'final' && g.status !== 'live');
    const removeIds = open.filter(g => gameNo(g.gameNumber) > e.bestOf).map(g => g.id);
    if (removeIds.length) await tx.delete(games).where(inArray(games.id, removeIds));
    // unplayed games follow the home-ice pattern of the new length
    for (const g of open) {
      const n = gameNo(g.gameNumber);
      if (!n || n > e.bestOf) continue;
      const planned = seriesGames(high, low, e.bestOf, format.home, { startDate: g.date, gap: 1, time: null }, n)[0];
      if (planned.homeTeamId !== g.homeTeamId) {
        const [venue] = await tx.select({ v: teams.homeVenueId }).from(teams).where(eq(teams.id, planned.homeTeamId));
        await tx.update(games).set({ homeTeamId: planned.homeTeamId, awayTeamId: planned.awayTeamId, venueId: venue?.v ?? null, version: sql`${games.version} + 1` }).where(eq(games.id, g.id));
        changed.push(g.id);
      }
    }
    const have = Math.max(0, ...sg.filter(g => !removeIds.includes(g.id)).map(g => gameNo(g.gameNumber)));
    if (have < e.bestOf && sg.length) {
      const lastDate = sg.map(g => g.date).sort().at(-1)!;
      const lastTime = sg.find(g => g.time)?.time?.slice(0, 5) ?? null;
      const start = new Date(`${lastDate}T00:00:00Z`);
      start.setUTCDate(start.getUTCDate() + e.gap);
      created = await insertSeriesGames(tx, o.league, season.id, { id: s.id, high, low, bestOf: e.bestOf }, format,
        { startDate: start.toISOString().slice(0, 10), gap: e.gap, time: lastTime }, have + 1);
    }
  });
  const synced = await syncSeries(o.league.id, s.id);
  await gamesChanged(o, [
    ...changed.map(id => ({ id, kind: 'scheduled' as const })),
    ...created.map(id => ({ id, kind: 'scheduled' as const })),
    ...synced.filter(x => !changed.includes(x.id)),
  ]);
  return { ok: 'Series saved.' };
}

/**
 * Once a series has a winner its unplayed games are not needed: they are cancelled (and marked
 * as cancelled by the series, so they come back if a result is reopened and the series is open
 * again). Returns the games it changed and what happened to them.
 */
export async function syncSeries(leagueId: number, seriesId: number): Promise<{ id: number; kind: 'cancelled' | 'scheduled'; change: string }[]> {
  const [s] = await db.select().from(playoffSeries).where(and(eq(playoffSeries.id, seriesId), eq(playoffSeries.leagueId, leagueId))).limit(1);
  if (!s) return [];
  return inTx(async tx => {
    const sg = await tx.select().from(games).where(eq(games.seriesId, s.id)).for('update');
    const winner = seriesWinner(s, sg);
    const out: { id: number; kind: 'cancelled' | 'scheduled'; change: string }[] = [];
    for (const g of sg) {
      if (winner && g.status === 'scheduled' && !g.autoCancelled) {
        await tx.update(games).set({ status: 'cancelled', autoCancelled: true, version: sql`${games.version} + 1` }).where(eq(games.id, g.id));
        out.push({ id: g.id, kind: 'cancelled', change: 'status' });
      } else if (!winner && g.autoCancelled && g.status === 'cancelled') {
        await tx.update(games).set({ status: 'scheduled', autoCancelled: false, version: sql`${games.version} + 1` }).where(eq(games.id, g.id));
        out.push({ id: g.id, kind: 'scheduled', change: 'status' });
      }
    }
    return out;
  });
}

/** After a playoff game's result changed: keep its series' extra games in step (the listener). */
export async function syncAfterResult(gameId: number): Promise<void> {
  const [g] = await db.select({ seriesId: games.seriesId, leagueId: games.leagueId }).from(games).where(eq(games.id, gameId)).limit(1);
  if (!g?.seriesId) return;
  const changed = await syncSeries(g.leagueId, g.seriesId);
  if (!changed.length) return;
  invalidateLeague(g.leagueId);
  for (const c of changed) {
    await publishGame(c.id, c.change).catch(() => {});
    await emitGameEvent({ kind: c.kind, gameId: c.id, leagueId: g.leagueId }).catch(() => {});
  }
}

/** The series' teams as names, for confirmations. */
export async function seriesTitle(leagueId: number, s: Pick<SeriesRow, 'highTeamId' | 'lowTeamId'>): Promise<string> {
  const tm = await leagueTeams(leagueId);
  const h = s.highTeamId ? teamName(tm.get(s.highTeamId)) : 'TBD';
  return s.lowTeamId ? `${h} vs ${teamName(tm.get(s.lowTeamId))}` : `${h} (bye)`;
}

export { suggestedStart };

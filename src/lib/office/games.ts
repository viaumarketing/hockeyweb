// Games in the league office: adding, changing, postponing, cancelling and deleting them. Each
// change runs inside withActor (the change history), bumps the game's version (live pages and
// caches compare it) and, once committed, tells open pages and the other modules (gamesChanged).
// Played games are the scoring console's: the office reopens them there.
import { and, count, eq, inArray, ne, notInArray, or, sql } from 'drizzle-orm';
import { db } from '@/db';
import { withActor } from '@/db/actor';
import { gameEvents, games, seasons, seasonTeams, teams, venues } from '@/db/schema';
import { invalidateLeague } from '@/lib/cache';
import { formatTime, todayIn, zonedToUtc } from '@/lib/dates';
import { emitGameEvent, type GameEventKind } from '@/lib/game-events';
import { leagueTeams } from '@/lib/hockey/queries';
import { publish, publishGame } from '@/lib/live/publish';
import { teamName } from '@/lib/text';
import { actorFor, type Office } from './context';
import { hhmm } from './parse';

export type GameRow = typeof games.$inferSelect;
export type GameType = 'regular' | 'playoff' | 'exhibition';

export interface GameInput {
  seasonId: number;
  gameType: GameType;
  gameNumber: string | null;
  date: string;
  /** HH:MM, or null: to be announced */
  time: string | null;
  homeTeamId: number;
  awayTeamId: number;
  /** null: the home team's arena */
  venueId: number | null;
  /** a place that isn't one of the league's venues */
  venueName: string | null;
  notes: string | null;
  streamUrl: string | null;
  /** a camera of the league (null: the one at the game's rink); left out: unchanged */
  cameraId?: number | null;
  /** free to watch with an account even when the league's video needs a package; left out: unchanged */
  freeVideo?: boolean;
}

export interface GameChange {
  id: number;
  /** what the other modules hear (null: nothing for them) */
  kind: GameEventKind | null;
  /** what open pages hear: 'edit' | 'status' */
  change?: string;
}

/** After a commit: drop the league's caches, tell open pages, hand the change to the other modules. */
export async function gamesChanged(o: Pick<Office, 'league' | 'viewer'>, changes: GameChange[]): Promise<void> {
  invalidateLeague(o.league.id);
  for (const c of changes) {
    try {
      await publishGame(c.id, c.change ?? 'edit');
      if (c.kind) await emitGameEvent({ kind: c.kind, gameId: c.id, leagueId: o.league.id, actorId: o.viewer.id });
    } catch (err) {
      console.error(`[office] telling others about game ${c.id} failed:`, (err as Error).message);
    }
  }
}

/** A game of this league, or null. */
export async function leagueGame(leagueId: number, gameId: number | null): Promise<GameRow | null> {
  if (!gameId) return null;
  const [g] = await db.select().from(games).where(and(eq(games.id, gameId), eq(games.leagueId, leagueId))).limit(1);
  return g ?? null;
}

export async function eventCount(gameId: number): Promise<number> {
  const [r] = await db.select({ n: count() }).from(gameEvents).where(eq(gameEvents.gameId, gameId));
  return Number(r?.n ?? 0);
}

/** What's wrong with a game's season, teams and venue in this league, by field (empty: nothing). */
export async function checkGameRefs(leagueId: number, g: Pick<GameInput, 'seasonId' | 'homeTeamId' | 'awayTeamId' | 'venueId'>): Promise<Record<string, string>> {
  const errs: Record<string, string> = {};
  const [[season], teamRows, venueRows] = await Promise.all([
    db.select({ id: seasons.id }).from(seasons).where(and(eq(seasons.id, g.seasonId), eq(seasons.leagueId, leagueId))).limit(1),
    db.select({ id: teams.id }).from(teams).where(and(eq(teams.leagueId, leagueId), inArray(teams.id, [g.homeTeamId, g.awayTeamId]))),
    g.venueId ? db.select({ id: venues.id }).from(venues).where(and(eq(venues.id, g.venueId), eq(venues.leagueId, leagueId))).limit(1) : Promise.resolve([{ id: 0 }]),
  ]);
  if (!season) errs.seasonId = 'Pick a season of this league.';
  const ok = new Set(teamRows.map(t => t.id));
  if (!ok.has(g.homeTeamId)) errs.homeTeamId = 'Pick a team of this league.';
  if (!ok.has(g.awayTeamId)) errs.awayTeamId = 'Pick a team of this league.';
  if (g.homeTeamId === g.awayTeamId) errs.awayTeamId = 'A team can’t play itself: pick another visitor.';
  if (!venueRows.length) errs.venueId = 'Pick a venue of this league.';
  return errs;
}

/** The home team's arena, for a game saved without a venue. */
async function homeVenue(leagueId: number, homeTeamId: number): Promise<number | null> {
  const [t] = await db.select({ v: teams.homeVenueId }).from(teams).where(and(eq(teams.id, homeTeamId), eq(teams.leagueId, leagueId))).limit(1);
  return t?.v ?? null;
}

/**
 * Games that collide with this one: a team already playing that day, or the venue already booked
 * at that time. Plain sentences, for a warning the office can overrule.
 */
export async function gameClashes(
  leagueId: number,
  g: { date: string; time: string | null; homeTeamId: number; awayTeamId: number; venueId: number | null },
  exceptId?: number,
): Promise<string[]> {
  const rows = await db.select({ id: games.id, homeTeamId: games.homeTeamId, awayTeamId: games.awayTeamId, time: games.time, venueId: games.venueId })
    .from(games)
    .where(and(
      eq(games.leagueId, leagueId), eq(games.date, g.date), notInArray(games.status, ['cancelled']), eq(games.autoCancelled, false),
      exceptId ? ne(games.id, exceptId) : undefined,
    ));
  if (!rows.length) return [];
  const tm = await leagueTeams(leagueId);
  const abbr = (id: number) => tm.get(id)?.abbr || '?';
  const out: string[] = [];
  for (const r of rows) {
    const what = `${abbr(r.awayTeamId)} at ${abbr(r.homeTeamId)}${r.time ? `, ${formatTime(r.time)}` : ''}`;
    for (const t of [g.homeTeamId, g.awayTeamId]) {
      if (r.homeTeamId === t || r.awayTeamId === t) out.push(`${teamName(tm.get(t)) || 'A team'} already play that day (${what}).`);
    }
    const venue = g.venueId ?? null;
    if (venue && r.venueId === venue && g.time && r.time && hhmm(r.time) === g.time) {
      out.push(`The venue already has a game at ${formatTime(g.time)} (${what}).`);
    }
  }
  return [...new Set(out)];
}

/** Add a game. Returns its id. */
export async function createGame(o: Office, input: GameInput): Promise<number> {
  const venueId = input.venueId ?? (input.venueName ? null : await homeVenue(o.league.id, input.homeTeamId));
  const startsAt = zonedToUtc(input.date, input.time, o.league.timezone);
  const id = await withActor(await actorFor(o, 'games/new'), async tx => {
    const [row] = await tx.insert(games).values({ ...input, venueId, leagueId: o.league.id, startsAt }).returning({ id: games.id });
    return row.id;
  });
  await gamesChanged(o, [{ id, kind: 'scheduled' }]);
  return id;
}

/** Change a game's details. Teams and season stay once a game is played or belongs to a series. */
export async function updateGame(o: Office, g: GameRow, input: GameInput): Promise<{ error?: string; field?: string }> {
  const played = g.status === 'live' || g.status === 'final';
  const teamsChanged = g.homeTeamId !== input.homeTeamId || g.awayTeamId !== input.awayTeamId;
  if (g.seriesId && (teamsChanged || input.gameType !== 'playoff' || input.seasonId !== g.seasonId)) {
    return { error: 'This game belongs to a playoff series: its teams, type and season come from the series. Edit the series on the Playoffs page.' };
  }
  if (teamsChanged && (played || (await eventCount(g.id)) > 0)) {
    return { error: 'The teams can’t change once the game has a scoresheet. Reopen it in the scoring console first.', field: 'homeTeamId' };
  }
  if (played && input.seasonId !== g.seasonId) return { error: 'A played game stays in its season.', field: 'seasonId' };
  const venueId = input.venueId ?? (input.venueName ? null : (g.homeTeamId === input.homeTeamId && !g.venueName ? g.venueId : await homeVenue(o.league.id, input.homeTeamId)));
  const when = g.date !== input.date || (g.time ? hhmm(g.time) : null) !== input.time || g.venueId !== venueId || (g.venueName || null) !== input.venueName;
  await withActor(await actorFor(o, `games/${g.id}`), async tx => {
    await tx.update(games).set({
      ...input,
      venueId,
      startsAt: zonedToUtc(input.date, input.time, o.league.timezone),
      version: sql`${games.version} + 1`,
    }).where(and(eq(games.id, g.id), eq(games.leagueId, o.league.id)));
  });
  await gamesChanged(o, [{ id: g.id, kind: when && !played ? 'scheduled' : 'edit' }]);
  return {};
}

export type StatusAction = 'postpone' | 'cancel' | 'restore';
const TARGET: Record<StatusAction, 'postponed' | 'cancelled' | 'scheduled'> = { postpone: 'postponed', cancel: 'cancelled', restore: 'scheduled' };

/** Postpone, cancel or restore a game that hasn't been played. */
export async function setGameStatus(o: Office, g: GameRow, action: StatusAction): Promise<{ error?: string; ok?: string }> {
  if (g.status === 'live' || g.status === 'final') {
    return { error: 'This game has been played. Open it in the scoring console to reopen or correct it.' };
  }
  const target = TARGET[action];
  if (g.status === target && !g.autoCancelled) return { ok: 'Nothing changed: the game already was.' };
  if (target !== 'cancelled' && (await eventCount(g.id)) > 0) {
    return { error: 'This game already has goals or penalties on its scoresheet. Reopen it in the scoring console instead.' };
  }
  await withActor(await actorFor(o, `games/${g.id}`), async tx => {
    await tx.update(games).set({
      status: target, autoCancelled: false, period: 0, intermission: false, clockRunning: false, clockStartedAt: null, clockRemainingMs: null,
      officialAt: null, officialBy: null, version: sql`${games.version} + 1`,
    }).where(and(eq(games.id, g.id), eq(games.leagueId, o.league.id)));
  });
  await gamesChanged(o, [{ id: g.id, kind: target === 'scheduled' ? 'scheduled' : target, change: 'status' }]);
  return { ok: target === 'postponed' ? 'Game postponed. Change its date when it’s rescheduled.' : target === 'cancelled' ? 'Game cancelled.' : 'Game back on the schedule.' };
}

/** Delete a game that was never played. */
export async function deleteGame(o: Office, g: GameRow): Promise<{ error?: string }> {
  if (g.status === 'live' || g.status === 'final') return { error: 'A played game can’t be deleted. Reopen it in the scoring console, or cancel it.' };
  if ((await eventCount(g.id)) > 0) return { error: 'This game has a scoresheet, so it can’t be deleted. Cancel it instead.' };
  await withActor(await actorFor(o, `games/${g.id}`), async tx => {
    await tx.delete(games).where(and(eq(games.id, g.id), eq(games.leagueId, o.league.id)));
  });
  invalidateLeague(o.league.id);
  await publish([`game:${g.id}`, `league:${o.league.id}`, `team:${g.homeTeamId}`, `team:${g.awayTeamId}`], 'game', {
    id: g.id, leagueId: o.league.id, deleted: true, change: 'deleted',
  }).catch(() => {});
  return {};
}

/** Unplayed games in a season of one type, without a scoresheet (what "replace the schedule" removes). */
export async function replaceableGames(leagueId: number, seasonId: number, gameType: GameType): Promise<number[]> {
  const rows = await db.select({ id: games.id }).from(games)
    .where(and(
      eq(games.leagueId, leagueId), eq(games.seasonId, seasonId), eq(games.gameType, gameType),
      inArray(games.status, ['scheduled', 'postponed']), sql`${games.seriesId} is null`,
      sql`not exists (select 1 from ${gameEvents} where ${gameEvents.gameId} = ${games.id})`,
    ));
  return rows.map(r => r.id);
}

/** Games of a team pair on given dates (for import duplicate checks). */
export async function gamesOn(leagueId: number, dates: string[]): Promise<{ id: number; date: string; homeTeamId: number; awayTeamId: number; time: string | null; venueId: number | null }[]> {
  if (!dates.length) return [];
  return db.select({ id: games.id, date: games.date, homeTeamId: games.homeTeamId, awayTeamId: games.awayTeamId, time: games.time, venueId: games.venueId })
    .from(games)
    .where(and(eq(games.leagueId, leagueId), inArray(games.date, [...new Set(dates)]), notInArray(games.status, ['cancelled']), eq(games.autoCancelled, false)));
}

export const isTeamInGame = (g: Pick<GameRow, 'homeTeamId' | 'awayTeamId'>, teamIds: number[]) =>
  teamIds.includes(g.homeTeamId) || teamIds.includes(g.awayTeamId);

/** SQL: games of these teams. */
export const teamGamesWhere = (teamIds: number[]) =>
  or(inArray(games.homeTeamId, teamIds.length ? teamIds : [0]), inArray(games.awayTeamId, teamIds.length ? teamIds : [0]));

// ---------------------------------------------------------------------------------------------
// Lists
// ---------------------------------------------------------------------------------------------

/** How the games list can be narrowed by status (the keys go in ?status=). */
export const STATUS_FILTERS = {
  upcoming: 'Upcoming',
  late: 'No result yet',
  live: 'Live',
  final: 'Final',
  unsigned: 'Not signed',
  postponed: 'Postponed',
  cancelled: 'Cancelled',
} as const;
export type StatusFilter = keyof typeof STATUS_FILTERS;

export const readStatusFilter = (v: string): StatusFilter | null => (v in STATUS_FILTERS ? (v as StatusFilter) : null);

type ListGame = Pick<GameRow, 'status' | 'date' | 'time' | 'startsAt' | 'autoCancelled' | 'officialAt'>;

/**
 * A game that should have a final score by now: still scheduled (or left live) on an earlier day,
 * or three hours past its start today. The dashboard counts the same games.
 */
export function isLate(g: ListGame, today: string, now = Date.now()): boolean {
  if (g.autoCancelled || (g.status !== 'scheduled' && g.status !== 'live')) return false;
  if (g.date < today) return true;
  return g.date === today && !!g.time && !!g.startsAt && g.startsAt.getTime() < now - 3 * 3600_000;
}

export function matchesStatus(g: ListGame, filter: StatusFilter | null, today: string, now = Date.now()): boolean {
  switch (filter) {
    case 'upcoming': return g.status === 'scheduled' && g.date >= today && !isLate(g, today, now);
    case 'late': return isLate(g, today, now);
    case 'live': return g.status === 'live';
    case 'final': return g.status === 'final';
    case 'unsigned': return g.status === 'final' && !g.officialAt;
    case 'postponed': return g.status === 'postponed';
    case 'cancelled': return g.status === 'cancelled';
    default: return true;
  }
}

// ---------------------------------------------------------------------------------------------
// Results from the office: a final score without a scoresheet, making a result official, and
// clearing the games a season didn't play
// ---------------------------------------------------------------------------------------------

export interface FinalScore {
  homeScore: number;
  awayScore: number;
  finalType: 'REG' | 'OT' | 'SO';
}

/** What's wrong with a final score typed in the office, or null. */
export function finalScoreProblem(g: Pick<GameRow, 'gameType' | 'date'>, s: FinalScore, o: { today: string; shootout: boolean }): string | null {
  const ok = (n: number) => Number.isInteger(n) && n >= 0 && n <= 99;
  if (!ok(s.homeScore) || !ok(s.awayScore)) return 'Type each team’s goals (0 to 99).';
  if (g.date > o.today) return 'This game hasn’t been played yet: enter its score on game day or after.';
  const tied = s.homeScore === s.awayScore;
  if (s.finalType === 'SO' && g.gameType === 'playoff') return 'A playoff game has no shootout.';
  if (s.finalType === 'SO' && !o.shootout) return 'This league has no shootout.';
  if (tied && s.finalType !== 'REG') return 'A game decided in overtime or a shootout has a winner: the score can’t be tied.';
  if (tied && g.gameType === 'playoff') return 'A playoff game needs a winner.';
  if (s.finalType !== 'REG' && Math.abs(s.homeScore - s.awayScore) !== 1) return 'A game decided in overtime or a shootout is won by one goal (the shootout counts as one).';
  return null;
}

/**
 * Make a game final with only its score: it counts in the standings and the teams' goals, and no
 * player gets stats. For a game nobody scored in the console (a sheet on paper, a forfeit). A game
 * with goals on its scoresheet is finished in the console instead.
 */
export async function enterFinalScore(o: Office, g: GameRow, s: FinalScore): Promise<{ error?: string; ok?: string }> {
  if (g.status === 'final') return { error: 'This game is final already. To correct it, reopen it in the scoring console.' };
  if (g.status === 'live') return { error: 'This game is being scored in the console: make it final there.' };
  if (g.status === 'cancelled') return { error: 'This game is cancelled. Put it back on the schedule first.' };
  const problem = finalScoreProblem(g, s, { today: todayIn(o.league.timezone), shootout: o.league.rules.periods.shootout });
  if (problem) return { error: problem };
  const [goals] = await db.select({ n: count() }).from(gameEvents).where(and(eq(gameEvents.gameId, g.id), eq(gameEvents.type, 'goal')));
  if (Number(goals?.n ?? 0) > 0) return { error: 'This game has goals on its scoresheet: finish it in the scoring console.' };
  const regulation = o.league.rules.periods.count;
  const so = s.finalType === 'SO' ? (s.homeScore > s.awayScore ? g.homeTeamId : g.awayTeamId) : null;
  const done = await withActor(await actorFor(o, `games/${g.id}`), tx => tx.update(games).set({
    status: 'final', homeScore: s.homeScore, awayScore: s.awayScore, finalType: s.finalType, soWinnerTeamId: so,
    period: s.finalType === 'REG' ? regulation : regulation + 1, intermission: false, clockRunning: false, clockStartedAt: null, clockRemainingMs: null,
    autoCancelled: false, version: sql`${games.version} + 1`,
  }).where(and(eq(games.id, g.id), eq(games.leagueId, o.league.id), eq(games.version, g.version))).returning({ id: games.id }));
  if (!done.length) return { error: 'The game changed while you typed. Reload the page and try again.' };
  await gamesChanged(o, [{ id: g.id, kind: 'final', change: 'status' }]);
  return { ok: `Final score saved: it counts in the standings.${s.finalType === 'REG' ? '' : ` (${s.finalType})`}` };
}

/**
 * Make a final game's result official without the referee's signature (the office confirmed it),
 * or take that back. A referee's signature in the console is changed there.
 */
export async function setOfficial(o: Office, g: GameRow, on: boolean): Promise<{ error?: string; ok?: string }> {
  if (g.status !== 'final') return { error: 'Only a final game is made official.' };
  if (on && g.officialAt) return { ok: 'The result is official already.' };
  if (!on && !g.officialAt) return { ok: 'The result isn’t official.' };
  if (!on && !g.officialBy) return { error: 'The referee signed this game sheet: take the signature off in the scoring console.' };
  await withActor(await actorFor(o, `games/${g.id}`), tx => tx.update(games).set({
    officialAt: on ? new Date() : null, officialBy: on ? o.viewer.id : null, version: sql`${games.version} + 1`,
  }).where(and(eq(games.id, g.id), eq(games.leagueId, o.league.id))));
  await gamesChanged(o, [{ id: g.id, kind: null, change: 'status' }]);
  return { ok: on ? 'The result is official.' : 'The result isn’t official any more.' };
}

/** Games of a season (or one of its divisions) never played: scheduled or postponed, no scoresheet, not a playoff series game. */
export async function unplayedGames(leagueId: number, seasonId: number, divisionId: number | null = null): Promise<number[]> {
  const rows = await db.select({ id: games.id }).from(games)
    .where(and(
      eq(games.leagueId, leagueId), eq(games.seasonId, seasonId), inArray(games.status, ['scheduled', 'postponed']), sql`${games.seriesId} is null`,
      sql`not exists (select 1 from ${gameEvents} where ${gameEvents.gameId} = ${games.id})`,
      ...(divisionId ? [sql`exists (select 1 from ${seasonTeams} st where st.season_id = ${games.seasonId} and st.division_id = ${divisionId}
        and st.team_id in (${games.homeTeamId}, ${games.awayTeamId}))`] : []),
    ));
  return rows.map(r => r.id);
}

/** Delete a season's (or a division's) unplayed games in one go. Returns how many went. */
export async function clearUnplayed(o: Office, seasonId: number, divisionId: number | null = null): Promise<number> {
  const ids = await unplayedGames(o.league.id, seasonId, divisionId);
  if (!ids.length) return 0;
  const gone = await withActor(await actorFor(o, 'games/clear'), async tx => {
    let n = 0;
    for (let i = 0; i < ids.length; i += 500) {
      n += (await tx.delete(games).where(and(eq(games.leagueId, o.league.id), inArray(games.id, ids.slice(i, i + 500)),
        inArray(games.status, ['scheduled', 'postponed']))).returning({ id: games.id })).length;
    }
    return n;
  });
  invalidateLeague(o.league.id);
  await publish([`league:${o.league.id}`], 'schedule', { leagueId: o.league.id, change: 'cleared' }).catch(() => {});
  return gone;
}

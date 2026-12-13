// Games in the league office: adding, changing, postponing, cancelling and deleting them. Each
// change runs inside withActor (the change history), bumps the game's version (live pages and
// caches compare it) and, once committed, tells open pages and the other modules (gamesChanged).
// Played games are the scoring console's: the office reopens them there.
import { and, count, eq, inArray, ne, notInArray, or, sql } from 'drizzle-orm';
import { db } from '@/db';
import { withActor } from '@/db/actor';
import { gameEvents, games, seasons, teams, venues } from '@/db/schema';
import { invalidateLeague } from '@/lib/cache';
import { formatTime, zonedToUtc } from '@/lib/dates';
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

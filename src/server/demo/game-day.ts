// Game day in a demo league: where the shots of its finished games came from (settings.shotMap,
// shot_locations) and a lineup a team sent for its next game (settings.lineups, lineup_submissions).
// Runs after the league's games are in, outside the seed's transaction, and again at any time: a
// game that has its spots keeps them, and a lineup waiting for a game to come is left alone. Nothing
// here is real: the spots are drawn at random around what the game sheet says, and the lineup is the
// team's own roster.
import { and, asc, eq, gte, inArray, isNotNull, lte, or, sql } from 'drizzle-orm';
import { db } from '@/db';
import { gameEvents, gameLineups, gamePlayerStats, games, gameShots, leagueMembers, leagues, lineupSubmissions, players, shotLocations } from '@/db/schema';
import { invalidateLeague } from '@/lib/cache';
import { addDays, todayIn } from '@/lib/dates';
import { resolveSettings } from '@/lib/hockey/settings';
import { LINEUP_DAYS } from '@/lib/people/lineups';
import { loadContext, loadDefaultStarters, loadSheet } from '@/lib/scoring/server';
import { demoGameSpots } from '@/lib/scoring/spots';
import { checkLineup, lineupLock, lineupSettings, type LineupDraft, type PickPlayer } from '@/lib/scoring/submissions';
import { periodLengths } from '@/lib/scoring/time';
import type { RosterPlayer } from '@/lib/scoring/types';

/** pg advisory lock (two-key form): one league's spots written once, whoever runs it */
const SPOTS_LOCK = 730_194_714;

type SpotRow = typeof shotLocations.$inferInsert;

/**
 * Turns shot locations on and gives each final game without spots its own: a 'goal' spot for every
 * goal (linked to it, where the scorer scored from), spots on goal up to each team's shots in each
 * period (the goals are among those shots), shooters as the players' shots allow, and some shots
 * that missed the net or were blocked. Mostly from the slot and the points. Returns how many games
 * got spots.
 */
export async function seedDemoShots(leagueId: number): Promise<number> {
  const made = await db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(${SPOTS_LOCK}, ${leagueId})`);
    const [lg] = await tx.select({ settings: leagues.settings }).from(leagues).where(eq(leagues.id, leagueId)).limit(1);
    if (!lg) return null;
    if (lg.settings?.shotMap !== true) {
      await tx.update(leagues).set({ settings: sql`coalesce(${leagues.settings}, '{}'::jsonb) || '{"shotMap":true}'::jsonb` }).where(eq(leagues.id, leagueId));
    }
    const p = resolveSettings(lg.settings).periods;
    const finals = await tx.select({ id: games.id, gameType: games.gameType }).from(games)
      .where(and(
        eq(games.leagueId, leagueId), eq(games.status, 'final'),
        sql`not exists (select 1 from ${shotLocations} where ${shotLocations.gameId} = ${games.id})`,
      ))
      .orderBy(asc(games.id));
    let n = 0;
    for (let i = 0; i < finals.length; i += 100) {
      const chunk = finals.slice(i, i + 100);
      const ids = chunk.map(g => g.id);
      // one after another: a transaction is one connection
      const goals = await tx.select({
        id: gameEvents.id, gameId: gameEvents.gameId, teamId: gameEvents.teamId, period: gameEvents.period, elapsed: gameEvents.elapsed,
        playerId: gameEvents.playerId, strength: gameEvents.strength,
      }).from(gameEvents).where(and(inArray(gameEvents.gameId, ids), eq(gameEvents.type, 'goal')))
        .orderBy(asc(gameEvents.period), asc(gameEvents.elapsed), asc(gameEvents.id));
      const shots = await tx.select().from(gameShots).where(inArray(gameShots.gameId, ids));
      const lineups = await tx.select({ gameId: gameLineups.gameId, teamId: gameLineups.teamId, playerId: gameLineups.playerId, position: players.position })
        .from(gameLineups).innerJoin(players, eq(players.id, gameLineups.playerId)).where(inArray(gameLineups.gameId, ids));
      const pstats = await tx.select({ gameId: gamePlayerStats.gameId, teamId: gamePlayerStats.teamId, playerId: gamePlayerStats.playerId, shots: gamePlayerStats.shots })
        .from(gamePlayerStats).where(and(inArray(gamePlayerStats.gameId, ids), isNotNull(gamePlayerStats.shots)));
      const rows: SpotRow[] = [];
      for (const g of chunk) {
        const spots = demoGameSpots({
          gameId: g.id,
          lengths: periodLengths(p.count, p.minutes, p.otMinutes, p.playoffOtMinutes, g.gameType),
          regulation: p.count,
          goals: goals.filter(x => x.gameId === g.id),
          shots: shots.filter(x => x.gameId === g.id),
          lineup: lineups.filter(x => x.gameId === g.id),
          pstats: pstats.filter(x => x.gameId === g.id),
        });
        rows.push(...spots.map(x => ({ ...x, leagueId, gameId: g.id })));
        if (spots.length) n++;
      }
      for (let j = 0; j < rows.length; j += 1000) await tx.insert(shotLocations).values(rows.slice(j, j + 1000)).onConflictDoNothing();
    }
    return n;
  });
  if (made == null) return 0;
  invalidateLeague(leagueId);
  return made;
}

const letterOf = (v: string | null | undefined): 'C' | 'A' | null => (v === 'C' || v === 'A' ? v : null);

/**
 * Turns team lineups on and sends one lineup: for the next game of the team a demo team manager runs
 * (or of the next game's home team), that can still take one, unless a lineup already waits for a
 * game to come. The team's active players with their roster numbers and letters, the usual starting
 * goalie, within the league's limits on the players dressed. Returns the game and team, or null when
 * nothing was sent.
 */
export async function seedDemoLineups(leagueId: number, now: Date | number = Date.now()): Promise<{ gameId: number; teamId: number } | null> {
  const at = typeof now === 'number' ? now : now.getTime();
  const [lg] = await db.select({ settings: leagues.settings, timezone: leagues.timezone }).from(leagues).where(eq(leagues.id, leagueId)).limit(1);
  if (!lg) return null;
  const settings = lineupSettings(lg.settings?.lineups);
  if (!settings.teams) {
    const lineups = { teams: true, lockMinutes: settings.lockMinutes };
    await db.update(leagues).set({ settings: sql`coalesce(${leagues.settings}, '{}'::jsonb) || ${JSON.stringify({ lineups })}::jsonb` }).where(eq(leagues.id, leagueId));
    invalidateLeague(leagueId);
  }
  const today = todayIn(lg.timezone, at);
  const [waiting] = await db.select({ gameId: lineupSubmissions.gameId }).from(lineupSubmissions)
    .innerJoin(games, eq(games.id, lineupSubmissions.gameId))
    .where(and(eq(lineupSubmissions.leagueId, leagueId), eq(games.status, 'scheduled'), gte(games.date, today)))
    .limit(1);
  if (waiting) return null;

  const [manager] = await db.select({ userId: leagueMembers.userId, teamId: leagueMembers.teamId }).from(leagueMembers)
    .where(and(eq(leagueMembers.leagueId, leagueId), eq(leagueMembers.role, 'team'), isNotNull(leagueMembers.teamId)))
    .orderBy(asc(leagueMembers.id)).limit(1);
  const coming = await db.select({
    id: games.id, time: games.time, startsAt: games.startsAt, status: games.status, homeTeamId: games.homeTeamId, awayTeamId: games.awayTeamId,
  }).from(games)
    .where(and(
      eq(games.leagueId, leagueId), eq(games.status, 'scheduled'), gte(games.date, today), lte(games.date, addDays(today, LINEUP_DAYS)),
      manager?.teamId ? or(eq(games.homeTeamId, manager.teamId), eq(games.awayTeamId, manager.teamId)) : undefined,
    ))
    .orderBy(asc(games.date), asc(games.time), asc(games.id)).limit(20);
  const game = coming.find(g => !lineupLock({ status: g.status, startsAt: g.time && g.startsAt ? g.startsAt.getTime() : null }, null, settings.lockMinutes, at).locked);
  if (!game) return null;
  const teamId = manager?.teamId ?? game.homeTeamId;

  const loaded = await loadSheet(db, game.id);
  if (!loaded) return null;
  const ctx = await loadContext(db, loaded.row, loaded.sheet);
  const limits = ctx.rules.lineup;
  if (!limits) return null;
  const starters = await loadDefaultStarters(db, loaded.row, ctx.roster);
  const team = ctx.roster.filter(p => p.teamId === teamId);
  const ready = team.filter(p => p.status === 'active' && !p.suspended);
  const max = (n: number | null, list: RosterPlayer[]) => (n == null ? list : list.slice(0, n));
  const goalies = ready.filter(p => p.position === 'G');
  const starterId = starters[teamId] && goalies.some(p => p.playerId === starters[teamId]) ? starters[teamId]! : goalies[0]?.playerId ?? null;
  // the starter first, so a limit on the goalies dressed keeps him
  const dressed = [
    ...max(limits.limits.maxDressedSkaters, ready.filter(p => p.position !== 'G')),
    ...max(limits.limits.maxDressedGoalies, [...goalies].sort((a, b) => Number(b.playerId === starterId) - Number(a.playerId === starterId))),
  ];
  // one captain and two alternates (three without a captain), as the roster has them
  const lettered = (p: RosterPlayer) => (p.position === 'G' ? null : letterOf(p.letter));
  const maxA = dressed.some(p => lettered(p) === 'C') ? 2 : 3;
  let cs = 0;
  let as = 0;
  const draft: LineupDraft = {
    players: dressed.map(p => {
      let letter = lettered(p);
      if (letter === 'C' && ++cs > 1) letter = null;
      if (letter === 'A' && ++as > maxA) letter = null;
      return { playerId: p.playerId, number: p.number, letter };
    }),
    starterId: dressed.some(p => p.playerId === starterId) ? starterId : null,
    note: teamId === game.homeTeamId ? 'We wear our dark jerseys.' : 'We wear our white jerseys.',
  };
  const roster: PickPlayer[] = team.map(p => ({
    playerId: p.playerId, firstName: p.firstName, lastName: p.lastName, position: p.position, number: p.number, status: p.status,
    suspended: p.suspended, birthdate: p.birthdate ?? null, isImport: !!p.isImport,
  }));
  const check = checkLineup(draft, roster, limits);
  if (check.errors.length) {
    console.warn(`[demo] no lineup sent for game ${game.id}: ${check.errors.join(' ')}`);
    return null;
  }
  const [sent] = await db.insert(lineupSubmissions).values({
    gameId: game.id, teamId, leagueId, players: check.players, note: check.note,
    submittedBy: manager?.teamId === teamId ? manager.userId : null,
    // sent a little while ago
    submittedAt: new Date(at - 40 * 60_000),
  }).onConflictDoNothing().returning({ gameId: lineupSubmissions.gameId });
  return sent ? { gameId: game.id, teamId } : null;
}

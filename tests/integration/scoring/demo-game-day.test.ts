// The demo league's game day against the test database: shot locations turned on and believable
// spots for its final games, true to their game sheets (a spot linked to each goal, spots on goal up
// to each period's shots), and team lineups turned on with one lineup sent for a team's next game.
// Both can run again: nothing twice.
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { dbAvailable, truncateAll } from '../../helpers/db';

const ok = await dbAvailable();

describe.skipIf(!ok)('the demo league’s game day', async () => {
  const { db } = await import('@/db');
  const S = await import('@/db/schema');
  const { seedDemoLineups, seedDemoShots } = await import('@/server/demo/game-day');

  let leagueId = 0;
  let home = 0;
  let away = 0;
  let coachId = 0;
  const pid: Record<string, number> = {};
  const gid: Record<string, number> = {};
  const goalIds: number[] = [];
  const now = Date.now();
  const shots: [team: 'h' | 'a', period: number, n: number][] = [['h', 1, 10], ['h', 2, 8], ['h', 3, 9], ['h', 4, 2], ['a', 1, 7], ['a', 2, 9], ['a', 3, 6], ['a', 4, 1]];

  beforeAll(async () => {
    await truncateAll();
    const [lg] = await db.insert(S.leagues).values({ slug: 'demol', name: 'Demo League', abbreviation: 'DEM', timezone: 'America/Toronto', settings: { periods: { count: 3, minutes: 20 } } }).returning();
    leagueId = lg.id;
    const [season] = await db.insert(S.seasons).values({ leagueId, name: '2026-27', isCurrent: true }).returning();
    home = (await db.insert(S.teams).values({ leagueId, slug: 'home', city: 'Hometown', name: 'Hawks', abbr: 'HOM' }).returning())[0].id;
    away = (await db.insert(S.teams).values({ leagueId, slug: 'away', city: 'Awayville', name: 'Owls', abbr: 'AWY' }).returning())[0].id;
    const letters: Record<string, string> = { a1: 'C', a2: 'A', a3: 'A', a4: 'A' };
    const add = async (key: string, teamId: number, number: string, position: string, status = 'active') => {
      const [p] = await db.insert(S.players).values({ leagueId, firstName: key, lastName: `Player${key}`, searchName: `${key} player${key}`.toLowerCase(), position }).returning();
      await db.insert(S.rosterEntries).values({ leagueId, seasonId: season.id, teamId, playerId: p.id, number, status, letter: letters[key] ?? null });
      pid[key] = p.id;
    };
    for (let i = 1; i <= 6; i++) await add(`h${i}`, home, String(i), i > 4 ? 'D' : 'F');
    await add('hg', home, '30', 'G');
    for (let i = 1; i <= 6; i++) await add(`a${i}`, away, String(10 + i), i > 4 ? 'D' : 'F');
    await add('ag', away, '35', 'G');
    await add('ag2', away, '1', 'G');
    await add('aHurt', away, '44', 'F', 'injured');

    const game = async (key: string, values: Partial<typeof S.games.$inferInsert>) => {
      gid[key] = (await db.insert(S.games).values({ leagueId, seasonId: season.id, date: '2026-12-01', time: '19:00', homeTeamId: home, awayTeamId: away, ...values }).returning())[0].id;
      return gid[key];
    };
    // a final game, won in overtime: who dressed, the goals, each period's shots, the players' shots
    const g = await game('final', { status: 'final', period: 4, homeScore: 2, awayScore: 1, finalType: 'OT' });
    await db.insert(S.gameLineups).values(Object.entries(pid).filter(([k]) => k !== 'ag2' && k !== 'aHurt')
      .map(([k, id]) => ({ gameId: g, teamId: k.startsWith('h') ? home : away, playerId: id, starter: k === 'hg' || k === 'ag' })));
    const goals = await db.insert(S.gameEvents).values([
      { leagueId, gameId: g, type: 'goal', teamId: home, period: 1, elapsed: 100, playerId: pid.h1, strength: 'EV' },
      { leagueId, gameId: g, type: 'goal', teamId: away, period: 3, elapsed: 1150, playerId: pid.a1, strength: 'EN' },
      { leagueId, gameId: g, type: 'goal', teamId: home, period: 4, elapsed: 120, playerId: pid.h2, strength: 'EV' },
    ]).returning({ id: S.gameEvents.id });
    goalIds.push(...goals.map(x => x.id));
    // the starting goalies, in net from the opening face-off
    await db.insert(S.gameEvents).values([
      { leagueId, gameId: g, type: 'goalie', teamId: home, period: 1, elapsed: 0, playerId: pid.hg },
      { leagueId, gameId: g, type: 'goalie', teamId: away, period: 1, elapsed: 0, playerId: pid.ag },
    ]);
    await db.insert(S.gameShots).values(shots.map(([t, period, n]) => ({ gameId: g, teamId: t === 'h' ? home : away, period, shots: n })));
    await db.insert(S.gamePlayerStats).values([
      { gameId: g, playerId: pid.h1, teamId: home, shots: 5 }, { gameId: g, playerId: pid.h2, teamId: home, shots: 3 },
    ]);
    // a final game the scorekeeper logged spots for: left as it is
    const kept = await game('kept', { status: 'final', period: 3, homeScore: 0, awayScore: 0, finalType: 'REG', date: '2026-12-02' });
    await db.insert(S.gameShots).values({ gameId: kept, teamId: home, period: 1, shots: 4 });
    await db.insert(S.shotLocations).values({ leagueId, gameId: kept, teamId: home, period: 1, x: 700, y: 500, kind: 'shot' });
    // games to come: one too close to its start for a lineup, then the next ones
    const at = (ms: number) => ({ startsAt: new Date(ms), date: new Date(ms).toISOString().slice(0, 10) });
    await game('tooSoon', { ...at(now + 10 * 60_000) });
    await game('next', { ...at(now + 2 * 86_400_000) });
    await game('after', { ...at(now + 5 * 86_400_000), homeTeamId: away, awayTeamId: home });
    const [u] = await db.insert(S.users).values({ email: 'coach@example.com', name: 'Chris Coach' }).returning();
    coachId = u.id;
    await db.insert(S.leagueMembers).values({ leagueId, userId: coachId, role: 'team', teamId: away });
  });

  it('turns shot locations on and gives each final game spots true to its sheet, once', async () => {
    expect(await seedDemoShots(leagueId)).toBe(1);
    const [lg] = await db.select({ s: S.leagues.settings }).from(S.leagues).where(eq(S.leagues.id, leagueId));
    expect(lg.s?.shotMap).toBe(true);
    expect(lg.s?.periods).toEqual({ count: 3, minutes: 20 });
    const rows = await db.select().from(S.shotLocations).where(eq(S.shotLocations.gameId, gid.final));
    // a spot for each goal, linked to it, with its scorer and time
    const goalSpots = rows.filter(r => r.kind === 'goal').sort((a, b) => a.eventId! - b.eventId!);
    expect(goalSpots.map(r => [r.eventId, r.playerId, r.period, r.elapsed])).toEqual([
      [goalIds[0], pid.h1, 1, 100], [goalIds[1], pid.a1, 3, 1150], [goalIds[2], pid.h2, 4, 120],
    ]);
    // the spots on goal and the goals make each period's shots
    for (const [t, period, n] of shots) {
      const teamId = t === 'h' ? home : away;
      expect(rows.filter(r => r.teamId === teamId && r.period === period && (r.kind === 'shot' || r.kind === 'goal'))).toHaveLength(n);
    }
    expect(rows.filter(r => r.kind === 'miss').length).toBeGreaterThan(5);
    expect(rows.filter(r => r.kind === 'block').length).toBeGreaterThan(3);
    for (const r of rows) {
      expect(r.leagueId).toBe(leagueId);
      expect(r.x >= 0 && r.x <= 1000 && r.y >= 0 && r.y <= 1000).toBe(true);
    }
    // no player has more spots on goal than shots; nothing after the overtime winner
    expect(rows.filter(r => r.playerId === pid.h1 && (r.kind === 'shot' || r.kind === 'goal')).length).toBeLessThanOrEqual(5);
    expect(rows.filter(r => r.playerId === pid.h2 && (r.kind === 'shot' || r.kind === 'goal')).length).toBeLessThanOrEqual(3);
    expect(rows.filter(r => r.period === 4).every(r => (r.elapsed ?? 0) <= 120)).toBe(true);
    // the game the scorekeeper logged keeps its own spot
    expect(await db.select().from(S.shotLocations).where(eq(S.shotLocations.gameId, gid.kept))).toHaveLength(1);
    // again: nothing more
    expect(await seedDemoShots(leagueId)).toBe(0);
    expect(await db.select().from(S.shotLocations).where(eq(S.shotLocations.gameId, gid.final))).toHaveLength(rows.length);
  });

  it('turns team lineups on and sends one lineup for the demo team manager’s next game, once', async () => {
    const out = await seedDemoLineups(leagueId, now);
    expect(out).toEqual({ gameId: gid.next, teamId: away });
    const [lg] = await db.select({ s: S.leagues.settings }).from(S.leagues).where(eq(S.leagues.id, leagueId));
    expect(lg.s?.lineups).toEqual({ teams: true, lockMinutes: 30 });
    expect(lg.s?.shotMap).toBe(true);
    const [row] = await db.select().from(S.lineupSubmissions).where(eq(S.lineupSubmissions.gameId, gid.next));
    expect(row).toMatchObject({ teamId: away, leagueId, submittedBy: coachId, appliedAt: null, note: 'We wear our white jerseys.' });
    expect(row.submittedAt.getTime()).toBeLessThan(now);
    // the active players, with their numbers; the injured one stays home
    expect(row.players.map(p => p.playerId).sort()).toEqual(['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'ag', 'ag2'].map(k => pid[k]).sort());
    expect(row.players.find(p => p.playerId === pid.a1)).toMatchObject({ number: '11', letter: 'C' });
    // one starting goalie: the one who started before; a captain and two alternates
    expect(row.players.filter(p => p.starter).map(p => p.playerId)).toEqual([pid.ag]);
    expect(row.players.filter(p => p.letter === 'A')).toHaveLength(2);
    // again: the lineup waiting for its game is left as it is
    expect(await seedDemoLineups(leagueId, now)).toBeNull();
    expect(await db.select().from(S.lineupSubmissions).where(eq(S.lineupSubmissions.leagueId, leagueId))).toHaveLength(1);
  });

  it('sends for the next game’s home team where no team manager is set up', async () => {
    await db.delete(S.lineupSubmissions).where(eq(S.lineupSubmissions.leagueId, leagueId));
    await db.delete(S.leagueMembers).where(and(eq(S.leagueMembers.leagueId, leagueId), eq(S.leagueMembers.userId, coachId)));
    expect(await seedDemoLineups(leagueId, now)).toEqual({ gameId: gid.next, teamId: home });
    const [row] = await db.select().from(S.lineupSubmissions).where(eq(S.lineupSubmissions.gameId, gid.next));
    expect(row).toMatchObject({ teamId: home, submittedBy: null, note: 'We wear our dark jerseys.' });
    expect(row.players.filter(p => p.starter).map(p => p.playerId)).toEqual([pid.hg]);
  });
});

// Results the league office keeps without a scoresheet: a final score typed in the office (it
// counts in the standings with no player stats), making a result official without the referee's
// signature, and clearing a season's unplayed games, against a real database.
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { dbAvailable, truncateAll } from '../../helpers/db';

// actorFor() reads the request's address: there is no request in a test
vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));

const ok = await dbAvailable();

describe.skipIf(!ok)('game results in the office', async () => {
  const { db } = await import('@/db');
  const schema = await import('@/db/schema');
  const { getLeagueById } = await import('@/lib/leagues');
  const games = await import('@/lib/office/games');
  const { standingsFor } = await import('@/lib/hockey/queries');
  type Office = import('@/lib/office/context').Office;

  let o: Office;
  let seasonId: number;
  let t: number[];
  let east: number;

  const game = async (over: Partial<typeof schema.games.$inferInsert> = {}) => {
    const [g] = await db.insert(schema.games).values({
      leagueId: o.league.id, seasonId, gameType: 'regular', date: '2026-11-06', homeTeamId: t[0], awayTeamId: t[1], status: 'scheduled', ...over,
    }).returning();
    return g;
  };
  const row = async (id: number) => (await games.leagueGame(o.league.id, id))!;

  beforeAll(async () => {
    await truncateAll();
    const [lg] = await db.insert(schema.leagues).values({ slug: 'testl', name: 'Test League', abbreviation: 'TL', timezone: 'UTC' }).returning();
    const [s] = await db.insert(schema.seasons).values({ leagueId: lg.id, name: '2026-27', isCurrent: true }).returning();
    seasonId = s.id;
    const [e, w] = await db.insert(schema.divisions).values([{ leagueId: lg.id, name: 'East' }, { leagueId: lg.id, name: 'West' }]).returning();
    east = e.id;
    const ts = await db.insert(schema.teams).values(['Avon', 'Brant', 'Cobourg', 'Dundas'].map(city => ({
      leagueId: lg.id, slug: city.toLowerCase(), city, name: 'Club', abbr: city.slice(0, 3).toUpperCase(),
    }))).returning();
    t = ts.map(x => x.id);
    await db.insert(schema.seasonTeams).values(t.map((teamId, i) => ({ seasonId, teamId, leagueId: lg.id, divisionId: i < 2 ? e.id : w.id })));
    const [u] = await db.insert(schema.users).values({ email: 'admin@example.com', name: 'Test Admin' }).returning();
    const league = (await getLeagueById(lg.id))!;
    o = {
      league, base: '/office/testl', isAdmin: true, isScorekeeper: true, isEditor: true, teamIds: [], role: 'admin', roleName: 'League admin',
      viewer: { id: u.id, email: 'admin@example.com', name: 'Test Admin', platformRole: null, emailVerified: true, twoStepOn: false, memberships: [], impersonatorId: null },
    };
  });

  it('saves a final score that counts in the standings, and refuses what can’t be', async () => {
    const g = await game();
    expect(await games.enterFinalScore(o, await row(g.id), { homeScore: 2, awayScore: 2, finalType: 'OT' })).toHaveProperty('error');
    expect(await games.enterFinalScore(o, await row(g.id), { homeScore: 5, awayScore: 3, finalType: 'OT' })).toHaveProperty('error');
    const later = await game({ date: '2099-01-01' });
    expect((await games.enterFinalScore(o, await row(later.id), { homeScore: 1, awayScore: 0, finalType: 'REG' })).error).toMatch(/hasn’t been played/);

    const res = await games.enterFinalScore(o, await row(g.id), { homeScore: 4, awayScore: 1, finalType: 'REG' });
    expect(res.ok).toMatch(/counts in the standings/);
    const saved = await row(g.id);
    expect(saved).toMatchObject({ status: 'final', homeScore: 4, awayScore: 1, finalType: 'REG', officialAt: null });
    expect(saved.version).toBe(g.version + 1);

    const st = await standingsFor(o.league, seasonId);
    const home = st.rows.find(r => r.team.id === t[0])!;
    const away = st.rows.find(r => r.team.id === t[1])!;
    expect(home).toMatchObject({ gp: 1, w: 1, gf: 4, ga: 1 });
    expect(away).toMatchObject({ gp: 1, l: 1, gf: 1, ga: 4 });

    expect((await games.enterFinalScore(o, saved, { homeScore: 1, awayScore: 0, finalType: 'REG' })).error).toMatch(/final already/);
  });

  it('gives a shootout to the higher score, and leaves a scored game to the console', async () => {
    const g = await game({ homeTeamId: t[2], awayTeamId: t[3] });
    expect((await games.enterFinalScore(o, await row(g.id), { homeScore: 2, awayScore: 3, finalType: 'SO' })).ok).toBeTruthy();
    expect(await row(g.id)).toMatchObject({ status: 'final', finalType: 'SO', soWinnerTeamId: t[3] });

    const scored = await game({ homeTeamId: t[2], awayTeamId: t[3] });
    await db.insert(schema.gameEvents).values({ gameId: scored.id, leagueId: o.league.id, type: 'goal', teamId: t[2], period: 1 } as typeof schema.gameEvents.$inferInsert);
    expect((await games.enterFinalScore(o, await row(scored.id), { homeScore: 1, awayScore: 0, finalType: 'REG' })).error).toBeTruthy();
    expect((await row(scored.id)).status).toBe('scheduled');
    await db.delete(schema.games).where(eq(schema.games.id, scored.id));
  });

  it('makes a result official without the referee, and takes it back', async () => {
    const g = await game({ status: 'final', homeScore: 3, awayScore: 2, finalType: 'REG' });
    expect(await games.setOfficial(o, await row(g.id), true)).toHaveProperty('ok');
    expect(await row(g.id)).toMatchObject({ officialBy: o.viewer.id });
    expect((await row(g.id)).officialAt).toBeInstanceOf(Date);
    expect(await games.setOfficial(o, await row(g.id), false)).toHaveProperty('ok');
    expect(await row(g.id)).toMatchObject({ officialAt: null, officialBy: null });

    // the referee's signature is taken off in the scoring console, not here
    await db.update(schema.games).set({ officialAt: new Date() }).where(eq(schema.games.id, g.id));
    expect(await games.setOfficial(o, await row(g.id), false)).toHaveProperty('error');
    expect(await games.setOfficial(o, await row(await game().then(x => x.id)), true)).toHaveProperty('error');
  });

  it('clears the unplayed games of a division, then of the whole season', async () => {
    await db.delete(schema.games);
    const eastGame = await game();
    const westGame = await game({ homeTeamId: t[2], awayTeamId: t[3], status: 'postponed' });
    const played = await game({ status: 'final', homeScore: 1, awayScore: 0, finalType: 'REG' });
    const cancelled = await game({ status: 'cancelled' });
    const scored = await game({ homeTeamId: t[2], awayTeamId: t[3] });
    await db.insert(schema.gameEvents).values({ gameId: scored.id, leagueId: o.league.id, type: 'penalty', teamId: t[2], period: 1 } as typeof schema.gameEvents.$inferInsert);

    expect((await games.unplayedGames(o.league.id, seasonId)).sort()).toEqual([eastGame.id, westGame.id].sort());
    expect(await games.clearUnplayed(o, seasonId, east)).toBe(1);
    expect(await games.leagueGame(o.league.id, eastGame.id)).toBeNull();
    expect(await games.clearUnplayed(o, seasonId)).toBe(1);
    expect(await games.leagueGame(o.league.id, westGame.id)).toBeNull();
    for (const keep of [played, cancelled, scored]) expect(await games.leagueGame(o.league.id, keep.id)).not.toBeNull();
    expect(await games.clearUnplayed(o, seasonId)).toBe(0);
  });
});

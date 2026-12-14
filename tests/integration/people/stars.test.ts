// Players of the week and month against the test database: the job picks the week that just ended
// from its games (and tells the league's admins), keeps the picks up to date with a game scored late,
// and the office swaps a player, leaves a pick out, approves the week for the site, takes it back off
// and has the stats pick again.
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { dbAvailable, truncateAll } from '../../helpers/db';

const office = vi.hoisted(() => ({ current: null as unknown }));
// audited() reads the request's address, redirect() ends a server action: there is none in a test
vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock('next/cache', async orig => ({ ...(await orig<typeof import('next/cache')>()), refresh: () => {} }));
vi.mock('next/navigation', async orig => ({
  ...(await orig<typeof import('next/navigation')>()),
  redirect: (url: string) => {
    throw new Error(`redirect ${url}`);
  },
}));
vi.mock('@/lib/people/context', async orig => ({ ...(await orig<typeof import('@/lib/people/context')>()), adminOffice: async () => office.current }));

const ok = await dbAvailable();

describe.skipIf(!ok)('players of the week and month', async () => {
  const { db } = await import('@/db');
  const S = await import('@/db/schema');
  const { invalidateLeague } = await import('@/lib/cache');
  const { getLeagueById } = await import('@/lib/leagues');
  const stars = await import('@/lib/people/stars');
  const A = await import('@/app/office/[league]/awards/stars/actions');

  let leagueId = 0;
  let seasonId = 0;
  let home = 0;
  let away = 0;
  const pid: Record<string, number> = {};
  const league = async () => (await getLeagueById(leagueId))!;
  const picks = async (period = 'week', start = '2026-12-07') => {
    const rows = await db.select().from(S.starPicks).where(and(eq(S.starPicks.leagueId, leagueId), eq(S.starPicks.period, period), eq(S.starPicks.startsOn, start)));
    return Object.fromEntries(rows.map(r => [r.slot, r]));
  };
  const who = (id: number | null | undefined) => Object.entries(pid).find(([, v]) => v === id)?.[0] ?? null;
  const form = (v: Record<string, string>) => {
    const fd = new FormData();
    for (const [k, x] of Object.entries(v)) fd.set(k, x);
    return fd;
  };
  const redirected = async (p: Promise<unknown>) => decodeURIComponent(String((await p.then(() => null, e => e as Error))?.message ?? '').replace(/\+/g, ' '));

  /** A final game: goals as [team, scorer, first assist, second assist]; shots on goal for each team. */
  async function game(date: string, goals: [number, string, string?, string?][], shots: { home: number; away: number }) {
    const hs = goals.filter(g => g[0] === home).length, as = goals.length - hs;
    const [g] = await db.insert(S.games).values({ leagueId, seasonId, date, time: '19:00', homeTeamId: home, awayTeamId: away, status: 'final', period: 3, homeScore: hs, awayScore: as, finalType: 'REG' }).returning();
    const lineup = Object.entries(pid).map(([k, id]) => ({ gameId: g.id, teamId: k.startsWith('h') ? home : away, playerId: id, starter: k === 'hg' || k === 'ag' }))
      .filter(l => !['ag2'].includes(who(l.playerId)!));
    await db.insert(S.gameLineups).values(lineup);
    // each team's starting goalie in net from the opening faceoff
    await db.insert(S.gameEvents).values([
      { leagueId, gameId: g.id, type: 'goalie', teamId: home, period: 1, elapsed: 0, playerId: pid.hg },
      { leagueId, gameId: g.id, type: 'goalie', teamId: away, period: 1, elapsed: 0, playerId: pid.ag },
    ]);
    if (goals.length) {
      await db.insert(S.gameEvents).values(goals.map(([teamId, s, a1, a2], i) => ({
        leagueId, gameId: g.id, type: 'goal', teamId, period: 1 + (i % 3), elapsed: 60 * (i + 1), playerId: pid[s], assist1Id: a1 ? pid[a1] : null, assist2Id: a2 ? pid[a2] : null, strength: 'EV',
      })));
    }
    await db.insert(S.gameShots).values([{ gameId: g.id, teamId: home, period: 1, shots: shots.home }, { gameId: g.id, teamId: away, period: 1, shots: shots.away }]);
    invalidateLeague(leagueId);
    return g.id;
  }

  beforeAll(async () => {
    await truncateAll();
    const [lg] = await db.insert(S.leagues).values({ slug: 'starl', name: 'Star League', abbreviation: 'STL', timezone: 'America/Toronto', settings: { periods: { count: 3, minutes: 20 } } }).returning();
    leagueId = lg.id;
    const [season] = await db.insert(S.seasons).values({ leagueId, name: '2026-27', isCurrent: true }).returning();
    seasonId = season.id;
    const [hm] = await db.insert(S.teams).values({ leagueId, slug: 'home', city: 'Hometown', name: 'Hawks', abbr: 'HOM' }).returning();
    const [aw] = await db.insert(S.teams).values({ leagueId, slug: 'away', city: 'Awayville', name: 'Owls', abbr: 'AWY' }).returning();
    home = hm.id;
    away = aw.id;
    for (const [k, pos] of [['hc', 'C'], ['hd', 'D'], ['hw', 'LW'], ['hg', 'G'], ['ac', 'C'], ['ad', 'D'], ['ag', 'G'], ['ag2', 'G']] as const) {
      const [p] = await db.insert(S.players).values({ leagueId, firstName: k.toUpperCase(), lastName: `Player${k}`, searchName: `${k} player${k}`, position: pos }).returning();
      await db.insert(S.rosterEntries).values({ leagueId, seasonId, teamId: k.startsWith('h') ? home : away, playerId: p.id, number: String(Object.keys(pid).length + 2), status: 'active' });
      pid[k] = p.id;
    }
    await db.insert(S.rookieSeasons).values([{ leagueId, seasonId, playerId: pid.hw }, { leagueId, seasonId, playerId: pid.ad }]);
    // the week before: the Owls win 4-0, a hat trick and a shutout
    await game('2026-12-02', [[away, 'ac', 'ad'], [away, 'ac'], [away, 'ac', 'ad'], [away, 'ad']], { home: 18, away: 33 });
    // the week of Dec 7 to 13
    await game('2026-12-08', [[home, 'hc', 'hd', 'hw'], [home, 'hc', 'hw'], [home, 'hw', 'hc'], [away, 'ac', 'ad']], { home: 30, away: 20 });
    await game('2026-12-12', [[home, 'hd', 'hc'], [away, 'ad', 'ac'], [away, 'ac', 'ad']], { home: 25, away: 15 });
    const [u] = await db.insert(S.users).values({ email: 'admin@example.com', name: 'Ada Admin', emailVerifiedAt: new Date() }).returning();
    await db.insert(S.leagueMembers).values({ leagueId, userId: u.id, role: 'admin' });
    office.current = {
      league: await league(), base: '/office/starl',
      viewer: { id: u.id, email: 'admin@example.com', name: 'Ada Admin', platformRole: null, emailVerified: true, twoStepOn: false, memberships: [], impersonatorId: null },
    };
  });

  it('picks the week that just ended, once, and tells the league’s admins', async () => {
    // Monday morning in Toronto: the week of Dec 7 is over; November had no games
    expect(await stars.suggestDueStars(new Date('2026-12-14T15:00:00Z'), leagueId)).toBe(1);
    const p = await picks();
    expect(Object.fromEntries(Object.entries(p).map(([slot, r]) => [slot, who(r.playerId)]))).toEqual({ forward: 'hc', defence: 'ad', rookie: 'hw', goalie: 'ag' });
    expect(p.forward.line).toEqual({ gp: 2, g: 2, a: 2, pts: 4, pm: expect.any(Number), gwg: expect.any(Number), ppg: 0, shg: 0 });
    // the Owls' goalie stopped 51 of 55; the Hawks' 32 of 35
    expect(p.goalie.line).toMatchObject({ gp: 2, w: 1, l: 1, sa: 55, ga: 4 });
    expect(Object.values(p).every(r => r.auto && !r.approvedAt)).toBe(true);
    const [alert] = await db.select().from(S.alertsSent).where(eq(S.alertsSent.key, `stars:${leagueId}:week:2026-12-07`));
    expect(alert).toMatchObject({ kind: 'office-stars', emails: 1 });
    // nothing new the second time
    expect(await stars.suggestDueStars(new Date('2026-12-14T18:00:00Z'), leagueId)).toBe(0);
    expect(Object.keys(await picks())).toHaveLength(4);
    // the picks are no one's change: not in the history
    expect(await db.select().from(S.auditLog).where(eq(S.auditLog.tableName, 'star_picks'))).toHaveLength(0);
  });

  it('brings the stats’ picks up to date with a game scored late', async () => {
    await game('2026-12-13', [[home, 'hd', 'hc'], [home, 'hd'], [home, 'hd', 'hw']], { home: 20, away: 10 });
    const r = await stars.suggestStars(await league(), seasonId, 'week', '2026-12-09');
    expect(r).toMatchObject({ games: 3, created: false, changed: true, approved: false });
    const p = await picks();
    expect(who(p.defence.playerId)).toBe('hd');
    expect(p.defence.line).toMatchObject({ gp: 3, g: 4, a: 1, pts: 5 });
    // with Ad no longer the defenceman, the rookies tie on points: the first by goals, then name
    expect(['hw', 'ad']).toContain(who(p.rookie.playerId));
  });

  it('lets the office swap a player, but only for a pick they fit', async () => {
    const S7 = '2026-12-07';
    expect(await redirected(A.chooseStar('starl', 'week', S7, 'forward', seasonId, form({ playerId: String(pid.hg) })))).toMatch(/err=HG Playerhg is a goalie: pick a skater/);
    expect(await redirected(A.chooseStar('starl', 'week', S7, 'defence', seasonId, form({ playerId: String(pid.hc) })))).toMatch(/isn’t a defenceman/);
    expect(await redirected(A.chooseStar('starl', 'week', S7, 'rookie', seasonId, form({ playerId: String(pid.hc) })))).toMatch(/isn’t a rookie/);
    expect(await redirected(A.chooseStar('starl', 'week', S7, 'goalie', seasonId, form({ playerId: String(pid.ag2) })))).toMatch(/didn’t play in a game that week/);
    const taken = (await picks()).rookie.playerId!;
    expect(await redirected(A.chooseStar('starl', 'week', S7, 'forward', seasonId, form({ playerId: String(taken) })))).toMatch(/is the rookie of the week already/);

    expect(await redirected(A.chooseStar('starl', 'week', S7, 'forward', seasonId, form({ playerId: String(pid.ac) })))).toMatch(/ok=ACPLAYER|ok=AC Playerac: forward of the week, Dec 7–13, 2026/);
    expect(await redirected(A.chooseStar('starl', 'week', S7, 'rookie', seasonId, form({ playerId: 'none' })))).toMatch(/ok=No rookie of the week for Dec 7–13, 2026/);
    let p = await picks();
    expect(p.forward).toMatchObject({ playerId: pid.ac, auto: false });
    expect(p.rookie).toMatchObject({ playerId: null, line: null, auto: false });
    // the stats leave the office's choices alone
    await stars.suggestStars(await league(), seasonId, 'week', S7);
    p = await picks();
    expect(p.forward.playerId).toBe(pid.ac);
    expect(p.rookie.playerId).toBeNull();
    const log = await db.select().from(S.auditLog).where(eq(S.auditLog.tableName, 'star_picks'));
    expect(log.length).toBe(2);
    expect(log.every(l => l.via === 'office: players of the week')).toBe(true);
  });

  it('shows the week on the site once approved, and nothing changes it after', async () => {
    const L = await league();
    expect(await stars.approvedStars(L, 'week', seasonId)).toEqual([]);
    expect(await redirected(A.approveStars('starl', 'week', '2026-12-07'))).toMatch(/ok=Players of the week, Dec 7–13, 2026: approved and on the site/);
    const shown = await stars.approvedStars(L, 'week', seasonId);
    expect(shown).toHaveLength(1);
    expect(shown[0]).toMatchObject({ period: 'week', start: '2026-12-07', end: '2026-12-13', name: 'Dec 7–13, 2026' });
    // the pick left out isn't shown; the rest in their order, with team and number
    expect(shown[0].picks.map(x => x.slot)).toEqual(['forward', 'defence', 'goalie']);
    expect(shown[0].picks[0]).toMatchObject({ playerId: pid.ac, team: { abbr: 'AWY' }, number: expect.any(String) });
    expect((await stars.latestStars(L))?.start).toBe('2026-12-07');
    expect((await stars.playerStars(leagueId, pid.ac)).map(h => [h.slot, h.name])).toEqual([['forward', 'Dec 7–13, 2026']]);
    // a game scored even later changes nothing now
    await game('2026-12-13', [[away, 'ac'], [away, 'ac']], { home: 10, away: 10 });
    expect(await stars.suggestStars(L, seasonId, 'week', '2026-12-07')).toMatchObject({ approved: true, changed: false });
    expect(await redirected(A.pickFromStats('starl', 'week', '2026-12-07', seasonId))).toMatch(/err=.*approved already/);
  });

  it('takes the week back off the site, and the stats pick again from scratch', async () => {
    expect(await redirected(A.unapproveStars('starl', 'week', '2026-12-07'))).toMatch(/ok=.*taken off the site/);
    expect(await stars.approvedStars(await league(), 'week', seasonId)).toEqual([]);
    expect(await redirected(A.pickFromStats('starl', 'week', '2026-12-07', seasonId))).toMatch(/ok=.*picked from the stats/);
    const p = await picks();
    expect(Object.values(p).every(r => r.auto && r.playerId)).toBe(true);
    // Ac's two late goals: 5 points, as many as Hc, but more goals
    expect(who(p.forward.playerId)).toBe('ac');
  });

  it('picks a month on request, and the office can turn the weekly picks off', async () => {
    const r = await stars.suggestStars(await league(), seasonId, 'month', '2026-12-31');
    expect(r).toMatchObject({ games: 5, created: true });
    const m = await picks('month', '2026-12-01');
    expect(m.forward.endsOn).toBe('2026-12-31');
    // the shutout counts like a win: the Owls' goalie
    expect(who(m.goalie.playerId)).toBe('ag');
    expect(await redirected(A.saveStarSettings('starl', form({ month: 'on' })))).toMatch(/ok=Players of the month are on; players of the week are off/);
    const L = await league();
    expect(L.settings.stars).toEqual({ week: false, month: true });
    expect(stars.starsOn(L, 'week')).toBe(false);
    // turned back on, nothing is stored
    await redirected(A.saveStarSettings('starl', form({ week: 'on', month: 'on' })));
    expect((await league()).settings.stars).toBeUndefined();
  });
});

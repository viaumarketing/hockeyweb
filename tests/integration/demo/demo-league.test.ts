// The public demo league (DEMO_LEAGUE, npm run db:demo-league) against the test database: one league
// with its season under way and the schedule into the spring, free video, a free plan and the demo
// simulator on, but no account anyone can sign in to and nothing for sale; loaded once, then left alone.
import { eq, sql } from 'drizzle-orm';
import type { AnyPgTable } from 'drizzle-orm/pg-core';
import { beforeAll, describe, expect, it } from 'vitest';
import { dbAvailable, truncateAll } from '../../helpers/db';

const ok = await dbAvailable();

describe.skipIf(!ok)('the public demo league', async () => {
  const { db } = await import('@/db');
  const S = await import('@/db/schema');
  const { seedShowcase, liveStart, demoRoles } = await import('@/server/demo/seed');
  const { DEMO_VOTERS } = await import('@/server/demo/fans');
  const { featuresFor, standingOf, PLAN_FEATURE_KEYS } = await import('@/lib/billing/rules');
  const { addDays, todayIn } = await import('@/lib/dates');

  const count = async (t: AnyPgTable) => (await db.select({ n: sql<number>`count(*)::int` }).from(t))[0].n;

  beforeAll(async () => {
    await truncateAll();
  });

  it('loads one league with its season under way, and nothing that signs in or sells', async () => {
    const r = await seedShowcase('gljhl');
    expect(r.loaded).toBe(true);
    const [league] = await db.select().from(S.leagues).where(eq(S.leagues.slug, 'gljhl'));
    expect(league.id).toBe(r.leagueId);
    expect(league.settings).toMatchObject({ demo: true, video: { access: 'free' }, recaps: { mode: 'publish', writer: 'template' }, languages: { default: 'en', switcher: true } });
    expect(league.social).toEqual({});

    // no staff, store or sales, and no account anyone can sign in to: the fans who voted are
    // switched-off demo accounts on example.com without a password
    for (const t of [S.leagueMembers, S.packages, S.packagePrices, S.purchases, S.payments, S.promoCodes]) expect(await count(t)).toBe(0);
    const accounts = await db.select({ email: S.users.email, passwordHash: S.users.passwordHash, disabledAt: S.users.disabledAt }).from(S.users);
    expect(accounts.length).toBe(DEMO_VOTERS);
    expect(accounts.every(a => a.passwordHash === null && a.disabledAt !== null && a.email.endsWith('.demo@example.com'))).toBe(true);

    // results up to yesterday, the schedule well into the spring
    const today = todayIn(league.timezone);
    const games = await db.select({ status: S.games.status, date: S.games.date }).from(S.games).where(eq(S.games.leagueId, league.id));
    const finals = games.filter(g => g.status === 'final');
    const upcoming = games.filter(g => g.status === 'scheduled');
    expect(finals.length).toBeGreaterThan(80);
    expect(finals.every(g => g.date < today)).toBe(true);
    expect(upcoming.length).toBeGreaterThan(100);
    expect(upcoming.some(g => g.date >= addDays(today, 100))).toBe(true);
    expect(games.filter(g => g.status === 'live').length).toBeLessThanOrEqual(1);
    expect(games.some(g => g.date === today)).toBe(true);

    // free video: replays of the latest games; news by the league office (no account); officials
    expect((await db.select().from(S.videos).where(eq(S.videos.status, 'ready'))).length).toBe(8);
    const news = await db.select().from(S.news).where(eq(S.news.leagueId, league.id));
    expect(news.length).toBeGreaterThanOrEqual(3);
    expect(news.every(n => n.createdBy === null)).toBe(true);
    expect(news.find(n => n.slug === 'video-is-here')?.summary).toMatch(/free/);
    expect(await count(S.officials)).toBe(10);

    // a free plan: active, every feature, nothing paused
    const [billing] = await db.select().from(S.leagueBilling).where(eq(S.leagueBilling.leagueId, league.id));
    expect(billing).toMatchObject({ source: 'comp', status: 'active', planId: null, amount: 0 });
    const standing = standingOf(billing);
    expect(standing.kind).toBe('active');
    expect(standing.sitePaused).toBe(false);
    expect(featuresFor(billing, null).features.size).toBe(PLAN_FEATURE_KEYS.length);
  });

  it('loads nothing when the league is already there', async () => {
    const before = await count(S.games);
    const r = await seedShowcase('gljhl');
    expect(r.loaded).toBe(false);
    expect(await count(S.leagues)).toBe(1);
    expect(await count(S.games)).toBe(before);
  });

  it('has the numbers typed in after each game, and who was on the ice for its goals', async () => {
    const [league] = await db.select().from(S.leagues).where(eq(S.leagues.slug, 'gljhl'));
    expect(league.settings?.playerStats).toEqual({ skater: { hits: true, blk: true, foPct: true }, goalie: { gs: true } });
    const finals = await db.select({ id: S.games.id }).from(S.games).where(sql`${S.games.leagueId} = ${league.id} and ${S.games.status} = 'final'`);
    const stats = await db.select().from(S.gamePlayerStats);
    expect(new Set(stats.map(r => r.gameId)).size).toBe(finals.length);
    expect(stats.every(r => r.hits != null && r.toiSeconds != null && r.shots != null)).toBe(true);
    // one team's faceoff wins are the other's losses
    const g = finals[0].id;
    const [home, away] = (await db.select({ h: S.games.homeTeamId, a: S.games.awayTeamId }).from(S.games).where(eq(S.games.id, g))).map(x => [x.h, x.a])[0];
    const sum = (tid: number, k: 'faceoffsWon' | 'faceoffsLost') => stats.filter(r => r.gameId === g && r.teamId === tid).reduce((n, r) => n + (r[k] ?? 0), 0);
    expect(sum(home, 'faceoffsWon')).toBe(sum(away, 'faceoffsLost'));
    expect(sum(home, 'faceoffsWon')).toBeGreaterThan(0);
    // a player has at least as many shots as goals
    const goals = await db.select({ gameId: S.gameEvents.gameId, playerId: S.gameEvents.playerId }).from(S.gameEvents).where(eq(S.gameEvents.type, 'goal'));
    for (const x of goals.filter(x => x.gameId === g)) expect(stats.find(r => r.gameId === g && r.playerId === x.playerId)!.shots!).toBeGreaterThanOrEqual(1);
    expect(await count(S.goalOnIce)).toBeGreaterThan(goals.length * 8);
  });

  it('fills in the player stats of a demo league loaded before them, once', async () => {
    const [league] = await db.select().from(S.leagues).where(eq(S.leagues.slug, 'gljhl'));
    // the players on the ice for the finished games' goals (the live game's are the simulator's)
    const onIceOfFinals = async () => (await db.select({ n: sql<number>`count(*)::int` }).from(S.goalOnIce)
      .innerJoin(S.gameEvents, eq(S.gameEvents.id, S.goalOnIce.eventId)).innerJoin(S.games, eq(S.games.id, S.gameEvents.gameId))
      .where(eq(S.games.status, 'final')))[0].n;
    const full = await onIceOfFinals();
    // as an earlier version left it: shots kept by the simulator in one game, nothing else
    const [kept] = await db.select().from(S.gamePlayerStats).limit(1);
    await db.delete(S.goalOnIce);
    await db.delete(S.gamePlayerStats).where(sql`${S.gamePlayerStats.gameId} <> ${kept.gameId}`);
    await db.update(S.gamePlayerStats).set({ shots: 9, toiSeconds: null, hits: null, blocks: null, faceoffsWon: null, faceoffsLost: null, takeaways: null, giveaways: null })
      .where(eq(S.gamePlayerStats.gameId, kept.gameId));
    const { playerStats: _drop, ...rest } = league.settings ?? {};
    await db.update(S.leagues).set({ settings: rest }).where(eq(S.leagues.id, league.id));

    // not a demo league: left alone
    await db.update(S.leagues).set({ settings: { ...rest, demo: false } }).where(eq(S.leagues.id, league.id));
    await seedShowcase('gljhl');
    expect(await count(S.goalOnIce)).toBe(0);
    await db.update(S.leagues).set({ settings: rest }).where(eq(S.leagues.id, league.id));

    expect((await seedShowcase('gljhl')).loaded).toBe(false);
    const stats = await db.select().from(S.gamePlayerStats);
    expect(stats.every(r => r.hits != null && r.toiSeconds != null)).toBe(true);
    // what was kept stays
    expect(stats.find(r => r.gameId === kept.gameId && r.playerId === kept.playerId)?.shots).toBe(9);
    expect(await onIceOfFinals()).toBe(full);
    const [after] = await db.select({ settings: S.leagues.settings }).from(S.leagues).where(eq(S.leagues.id, league.id));
    expect(after.settings?.playerStats).toEqual({ skater: { hits: true, blk: true, foPct: true }, goalie: { gs: true } });

    // again: nothing more to do
    const rows = await count(S.gamePlayerStats);
    await seedShowcase('gljhl');
    expect(await count(S.gamePlayerStats)).toBe(rows);
  });

  it('has captains, assistants and rookies, and fights that come with a game misconduct', async () => {
    const entries = await db.select().from(S.rosterEntries);
    const teams = [...new Set(entries.map(e => e.teamId))];
    const rookies = new Set((await db.select().from(S.rookieSeasons)).map(r => r.playerId));
    for (const t of teams) {
      const mine = entries.filter(e => e.teamId === t);
      expect(mine.filter(e => e.letter === 'C')).toHaveLength(1);
      expect(mine.filter(e => e.letter === 'A')).toHaveLength(2);
      const n = mine.filter(e => rookies.has(e.playerId)).length;
      expect(n).toBeGreaterThanOrEqual(4);
      expect(n).toBeLessThanOrEqual(6);
      // no rookie wears a letter
      expect(mine.some(e => e.letter && rookies.has(e.playerId))).toBe(false);
    }
    const gm = (await db.select().from(S.penaltyClasses).where(eq(S.penaltyClasses.name, 'Game misconduct')))[0];
    expect(gm.minutes).toBe(10);
    expect(await count(S.penaltyLinks)).toBe(1);
    const pens = await db.select().from(S.gameEvents).where(eq(S.gameEvents.type, 'penalty'));
    const fights = pens.filter(e => e.infraction === 'Fighting' && e.penaltyClassId !== gm.id);
    expect(fights.length).toBeGreaterThan(0);
    const extras = pens.filter(e => e.linkedToId);
    expect(extras).toHaveLength(fights.length);
    for (const f of fights) {
      expect(extras.find(x => x.linkedToId === f.id)).toMatchObject({ playerId: f.playerId, period: f.period, elapsed: f.elapsed, penaltyClassId: gm.id, pim: 10 });
    }
  });

  it('gives a demo league loaded before them its rookies, assistants and fight misconducts, once', async () => {
    const [league] = await db.select().from(S.leagues).where(eq(S.leagues.slug, 'gljhl'));
    const finalFights = async () => (await db.select({ n: sql<number>`count(*)::int` }).from(S.gameEvents)
      .innerJoin(S.games, eq(S.games.id, S.gameEvents.gameId))
      .where(sql`${S.games.status} = 'final' and ${S.gameEvents.infraction} = 'Fighting' and ${S.gameEvents.linkedToId} is null`))[0].n;
    // as an earlier version left it
    await db.delete(S.gameEvents).where(sql`${S.gameEvents.linkedToId} is not null`);
    await db.delete(S.penaltyLinks);
    await db.delete(S.rookieSeasons);
    await db.update(S.rosterEntries).set({ letter: null }).where(eq(S.rosterEntries.letter, 'A'));
    await db.update(S.penaltyClasses).set({ minutes: 20 }).where(eq(S.penaltyClasses.name, 'Game misconduct'));

    expect((await seedShowcase('gljhl')).loaded).toBe(false);
    expect(await count(S.penaltyLinks)).toBe(1);
    const [gm] = await db.select().from(S.penaltyClasses).where(eq(S.penaltyClasses.name, 'Game misconduct'));
    expect(gm.minutes).toBe(10);
    const extras = await db.select().from(S.gameEvents).where(sql`${S.gameEvents.linkedToId} is not null`);
    expect(extras.length).toBe(await finalFights());
    expect(extras.every(x => x.pim === 10 && x.penaltyClassId === gm.id)).toBe(true);
    const teamCount = (await db.select().from(S.teams).where(eq(S.teams.leagueId, league.id))).length;
    expect((await db.select().from(S.rosterEntries).where(eq(S.rosterEntries.letter, 'A'))).length).toBe(teamCount * 2);
    const rookies = await count(S.rookieSeasons);
    expect(rookies).toBeGreaterThanOrEqual(teamCount * 4);

    // again, or once the league has changed them: nothing more
    await db.delete(S.rookieSeasons);
    await seedShowcase('gljhl');
    expect(await count(S.rookieSeasons)).toBe(0);
    expect(await count(S.penaltyLinks)).toBe(1);
    expect((await db.select().from(S.gameEvents).where(sql`${S.gameEvents.linkedToId} is not null`)).length).toBe(extras.length);
  });

  it('picks letters and rookies from the roster order and birthdates', () => {
    const r = demoRoles([
      { playerId: 1, teamId: 3, position: 'G', birthdate: '2009-01-01' },
      { playerId: 2, teamId: 3, position: 'C', birthdate: '2005-01-01' },
      { playerId: 3, teamId: 3, position: 'LW', birthdate: '2006-01-01' },
      { playerId: 4, teamId: 3, position: 'D', birthdate: '2006-05-01' },
      ...[5, 6, 7, 8, 9].map(i => ({ playerId: i, teamId: 3, position: 'RW', birthdate: `2008-0${i}-01` })),
      { playerId: 10, teamId: 4, position: 'D', birthdate: '2007-01-01', letter: 'C' },
      { playerId: 11, teamId: 4, position: 'F', birthdate: '2007-01-01', letter: 'A' },
    ]);
    expect([...r.letters]).toEqual([[2, 'C'], [4, 'A'], [3, 'A'], [10, 'C'], [11, 'A']]);
    // team 3 (3 % 3 = 0): its four youngest without a letter, the goalie among them; team 4 has none left
    expect(r.rookies).toEqual([1, 9, 8, 7]);
  });

  it('only loads the demo leagues', async () => {
    await expect(seedShowcase('my-league')).rejects.toThrow(/no demo league "my-league"/);
  });

  it('starts the live game about fifty minutes back, in the afternoon or evening only', () => {
    // 17:16 in Toronto: puck drop at 16:25
    expect(liveStart('America/Toronto', Date.UTC(2026, 11, 13, 22, 16))).toBe('16:25');
    // 06:30: too early for a game
    expect(liveStart('America/Toronto', Date.UTC(2026, 11, 13, 11, 30))).toBeNull();
    // 00:20: fifty minutes back is yesterday
    expect(liveStart('America/Toronto', Date.UTC(2026, 11, 14, 5, 20))).toBeNull();
  });
});

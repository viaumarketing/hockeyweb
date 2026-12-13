// The public demo league (DEMO_LEAGUE, npm run db:demo-league) against the test database: one league
// with its season under way and the schedule into the spring, free video, a free plan and the demo
// simulator on, but no accounts and nothing for sale; loaded once, then left alone.
import { eq, sql } from 'drizzle-orm';
import type { AnyPgTable } from 'drizzle-orm/pg-core';
import { beforeAll, describe, expect, it } from 'vitest';
import { dbAvailable, truncateAll } from '../../helpers/db';

const ok = await dbAvailable();

describe.skipIf(!ok)('the public demo league', async () => {
  const { db } = await import('@/db');
  const S = await import('@/db/schema');
  const { seedShowcase, liveStart } = await import('@/server/demo/seed');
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
    expect(league.settings).toMatchObject({ demo: true, video: { access: 'free' }, recaps: { mode: 'publish', writer: 'template' } });
    expect(league.social).toEqual({});

    // no accounts, staff, store or sales
    for (const t of [S.users, S.leagueMembers, S.packages, S.packagePrices, S.purchases, S.payments, S.promoCodes]) expect(await count(t)).toBe(0);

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

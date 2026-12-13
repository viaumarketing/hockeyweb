// Connected penalties in the office rules against the test database: what the form refuses, what it
// saves (with the change history), what the scoring console then gets, and taking a link away.
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { dbAvailable, truncateAll } from '../../helpers/db';

const office = vi.hoisted(() => ({ current: null as unknown }));
// actorFor() reads the request's address, refresh() needs a server action, redirect() ends one: there is none in a test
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

describe.skipIf(!ok)('connected penalties', async () => {
  const { db } = await import('@/db');
  const S = await import('@/db/schema');
  const { getLeagueById } = await import('@/lib/leagues');
  const { createDefaultPenalties } = await import('@/lib/hockey/penalties');
  const { saveLink, deleteLink } = await import('@/app/office/[league]/rules/actions');
  const { loadRules } = await import('@/lib/scoring/server');

  let leagueId = 0;
  const cls: Record<string, number> = {};
  const typ: Record<string, number> = {};
  const form = (v: Record<string, number | string>) => {
    const fd = new FormData();
    for (const [k, x] of Object.entries(v)) fd.set(k, String(x));
    return fd;
  };
  const save = (v: Record<string, number | string>) => saveLink('links', { ok: false }, form(v));
  const redirected = async (p: Promise<unknown>) => {
    const err = await p.then(() => null, e => e as Error);
    return decodeURIComponent(String(err?.message ?? ''));
  };

  beforeAll(async () => {
    await truncateAll();
    const [lg] = await db.insert(S.leagues).values({ slug: 'links', name: 'Links League', abbreviation: 'LL', timezone: 'UTC' }).returning();
    leagueId = lg.id;
    await createDefaultPenalties(db, leagueId);
    for (const c of await db.select().from(S.penaltyClasses).where(eq(S.penaltyClasses.leagueId, leagueId))) cls[c.name] = c.id;
    for (const t of await db.select().from(S.penaltyTypes).where(eq(S.penaltyTypes.leagueId, leagueId))) typ[t.name] = t.id;
    // another league's length
    const [other] = await db.insert(S.leagues).values({ slug: 'other', name: 'Other League', abbreviation: 'OL' }).returning();
    await createDefaultPenalties(db, other.id);
    const [theirs] = await db.select().from(S.penaltyClasses).where(eq(S.penaltyClasses.leagueId, other.id)).limit(1);
    cls.theirs = theirs.id;
    const [u] = await db.insert(S.users).values({ email: 'admin@example.com', name: 'Ada Admin' }).returning();
    office.current = {
      league: (await getLeagueById(leagueId))!, base: '/office/links',
      viewer: { id: u.id, email: 'admin@example.com', name: 'Ada Admin', platformRole: null, emailVerified: true, twoStepOn: false, memberships: [], impersonatorId: null },
    };
  });

  it('refuses what can’t be connected', async () => {
    expect((await save({ typeId: typ.Fighting, classId: cls.Major })).error).toMatch(/length of the penalty that comes with it/);
    expect((await save({ addClassId: cls['Game misconduct'] })).error).toMatch(/infraction, the length or both/);
    expect((await save({ classId: cls.Major, addClassId: cls.theirs })).error).toMatch(/this league’s penalty lengths/);
    expect((await save({ typeId: 999_999, addClassId: cls.Misconduct })).error).toMatch(/this league’s infractions/);
    expect((await save({ typeId: typ.Fighting, classId: cls.Major, addClassId: cls.Major })).error).toMatch(/can’t come with itself/);
    expect(await db.select().from(S.penaltyLinks)).toHaveLength(0);
  });

  it('connects a fighting major to a game misconduct, once, with its history', async () => {
    const res = await save({ typeId: typ.Fighting, classId: cls.Major, addClassId: cls['Game misconduct'] });
    expect(res).toMatchObject({ ok: true, message: 'Connected: Fighting called as a major also gives Game misconduct (20 min).' });
    expect((await save({ typeId: typ.Fighting, classId: cls.Major, addClassId: cls['Game misconduct'] })).error).toMatch(/already connected/);
    // any major for checking from behind also gives a misconduct, for "Misconduct"
    expect((await save({ typeId: typ['Checking from Behind'], addClassId: cls.Misconduct, addTypeId: typ.Misconduct })).message)
      .toBe('Connected: Checking from Behind, at any length also gives Misconduct (10 min) for Misconduct.');
    const log = await db.select().from(S.auditLog).where(eq(S.auditLog.tableName, 'penalty_links'));
    expect(log).toHaveLength(2);
    expect(log[0]).toMatchObject({ op: 'insert', via: 'office: connected penalties', leagueId });

    // the scoring console gets them by name; a length no longer in use brings nothing
    const { rules } = await loadRules(db, { leagueId, gameType: 'regular' });
    expect(rules.links).toEqual([
      { infraction: 'Fighting', classId: cls.Major, addClassId: cls['Game misconduct'], addInfraction: null },
      { infraction: 'Checking from Behind', classId: null, addClassId: cls.Misconduct, addInfraction: 'Misconduct' },
    ]);
    await db.update(S.penaltyClasses).set({ active: false }).where(eq(S.penaltyClasses.id, cls.Misconduct));
    expect((await loadRules(db, { leagueId, gameType: 'regular' })).rules.links).toHaveLength(1);
    await db.update(S.penaltyClasses).set({ active: true }).where(eq(S.penaltyClasses.id, cls.Misconduct));
  });

  it('takes a link away, and says so when it is already gone', async () => {
    const [link] = await db.select().from(S.penaltyLinks).where(eq(S.penaltyLinks.addClassId, cls.Misconduct));
    // back to the card, with the message before the #links (so the page shows it)
    expect(await redirected(deleteLink('links', link.id)))
      .toBe('redirect /office/links/rules/penalties?ok=The+penalties+are+no+longer+connected.+Penalties+already+on+game+sheets+stay.#links');
    expect(await redirected(deleteLink('links', link.id))).toMatch(/\?err=Those\+penalties\+are\+no\+longer\+connected\.#links$/);
    expect(await db.select().from(S.penaltyLinks)).toHaveLength(1);
  });
});

// A league's buyers from its office: stopping a monthly pass's renewal, cancelling it, refunding a
// purchase, and never touching another league's or the platform's sales. Demo purchases: no money
// moves and nothing leaves the test.
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { dbAvailable, truncateAll } from '../../helpers/db';

const h = vi.hoisted(() => ({
  viewer: null as unknown,
  Redirect: class Redirect extends Error {
    constructor(public url: string) { super(url); }
  },
}));
vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock('@/lib/auth/viewer', async orig => ({ ...(await orig<typeof import('@/lib/auth/viewer')>()), requireLeagueAdmin: async () => h.viewer }));
vi.mock('next/navigation', async orig => ({
  ...(await orig<typeof import('next/navigation')>()),
  redirect: (url: string) => { throw new h.Redirect(url); },
}));

const ok = await dbAvailable();

describe.skipIf(!ok)('the league office’s buyers', async () => {
  const { db } = await import('@/db');
  const { payments, purchases } = await import('@/db/schema');
  const fx = await import('../commerce/fixtures');
  const { saleAction } = await import('@/app/office/[league]/store/actions');

  let mine: number;
  let theirs: number;
  let platform: number;
  let buyer: { id: number; email: string };

  /** Where the action sent the person, and its flash message. */
  const run = async (fields: Record<string, string | number>) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries({ league: 'aaa', ...fields })) fd.set(k, String(v));
    try {
      await saleAction(fd);
    } catch (err) {
      if (err instanceof h.Redirect) {
        const u = new URL(err.url, 'http://x');
        return { path: u.pathname, ok: u.searchParams.get('ok'), err: u.searchParams.get('err') };
      }
      throw err;
    }
    throw new Error('the action did not redirect');
  };
  const row = async (id: number) => (await db.select().from(purchases).where(eq(purchases.id, id)))[0];

  beforeAll(async () => {
    await truncateAll();
    const a = await fx.makeLeague('aaa');
    const b = await fx.makeLeague('bbb');
    const admin = await fx.makeUser('office@example.test');
    h.viewer = fx.viewerOf(admin);
    buyer = await fx.makeUser('fan@example.test');
    mine = (await fx.makePackage('aaa-season', { ownerLeagueId: a.id, leagueIds: [a.id] })).id;
    theirs = (await fx.makePackage('bbb-season', { ownerLeagueId: b.id, leagueIds: [b.id] })).id;
    platform = (await fx.makePackage('all-access', { scope: 'all' })).id;
  });

  const monthly = async (packageId: number) => {
    const p = await fx.makePurchase({
      userId: buyer.id, email: buyer.email, packageId, source: 'demo', amount: 999, currency: 'cad', label: 'Season pass · Monthly',
      currentPeriodEnd: new Date(Date.now() + 20 * fx.DAY), accessUntil: new Date(Date.now() + 23 * fx.DAY),
    });
    await db.insert(payments).values({ purchaseId: p.id, userId: buyer.id, kind: 'charge', amount: 999, currency: 'cad', occurredAt: new Date() } as typeof payments.$inferInsert);
    return p;
  };

  it('leaves other leagues’ and the platform’s sales alone', async () => {
    for (const pkg of [theirs, platform]) {
      const p = await monthly(pkg);
      expect(await run({ id: p.id, op: 'refund' })).toMatchObject({ path: '/office/aaa/store', err: 'That sale was not found.' });
      expect((await row(p.id)).status).toBe('active');
    }
  });

  it('stops and resumes a monthly pass’s renewal', async () => {
    const p = await monthly(mine);
    expect(await run({ id: p.id, op: 'stop-renewal' })).toMatchObject({ path: `/office/aaa/store/sales/${p.id}`, err: null });
    expect((await row(p.id)).cancelAtPeriodEnd).toBe(true);
    expect((await run({ id: p.id, op: 'resume-renewal' })).ok).toMatch(/renews again/);
    expect((await row(p.id)).cancelAtPeriodEnd).toBe(false);
    expect((await run({ id: p.id, op: 'nothing' })).err).toBe('Choose what to do.');
  });

  it('cancels a monthly pass now, with who did it in its note', async () => {
    const p = await monthly(mine);
    expect((await run({ id: p.id, op: 'cancel-now', reason: 'Moved away' })).ok).toMatch(/Cancelled/);
    const r = await row(p.id);
    expect(r.status).toBe('canceled');
    expect(r.note).toMatch(/^Cancelled by office \(league office\), .+: Moved away$/);
  });

  it('refunds a purchase once', async () => {
    const p = await monthly(mine);
    expect((await run({ id: p.id, op: 'refund' })).ok).toMatch(/Refunded/);
    expect((await row(p.id)).status).toBe('refunded');
    const refunds = await db.select().from(payments).where(eq(payments.purchaseId, p.id));
    expect(refunds.map(x => x.kind).sort()).toEqual(['charge', 'refund']);
    expect((await run({ id: p.id, op: 'refund' })).err).toBe('There is nothing left to refund.');
  });
});

// Demo data for the commerce module, added after the core demo (src/server/demo/seed.ts) in the
// same transaction. Keep it deterministic: use ctx.random, not Math.random.
//
// A year of store history so the console, the league reports and the revenue share have
// something real to show: about sixty buyers with subscriptions (renewing, cancelled, one whose
// card failed), season and parent passes, single-game passes, a refund, the office's gifts,
// a second promo code, receipts in the email log, and watch time for the games they watched.
import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  emailLog, games, packagePrices, packages, payments, platformSettings, promoCodes, purchases, teams, users, videoViews,
} from '@/db/schema';
import { formatDay } from '@/lib/dates';
import { addInterval, RENEWAL_GRACE_MS } from '@/lib/commerce/pricing';
import type { DemoContext } from '../context';

const FIRST = ['Alex', 'Sam', 'Jordan', 'Taylor', 'Casey', 'Riley', 'Morgan', 'Jamie', 'Avery', 'Quinn', 'Drew', 'Reese', 'Parker',
  'Hayden', 'Rowan', 'Emerson', 'Logan', 'Blake', 'Cameron', 'Dakota', 'Kendall', 'Skyler', 'Charlie', 'Finley', 'Peyton', 'Sage',
  'Marie', 'Luc', 'Priya', 'Owen', 'Nadia', 'Ethan', 'Chloé', 'Mateo', 'Grace', 'Noah', 'Aisha', 'Liam', 'Sofia', 'Ben'];
const LAST = ['Bouchard', 'MacLeod', 'Singh', 'Tremblay', 'Nguyen', 'Kowalski', 'Fraser', 'Leblanc', 'Okafor', 'Lindqvist', 'Murphy',
  'Chen', 'Gagnon', 'Harper', 'Patel', 'Roy', 'Sutherland', 'Desrosiers', 'Morrison', 'Bergeron', 'Campbell', 'Côté', 'Wong', 'Ahmed'];

const DAY = 86_400_000;

export async function seed(ctx: DemoContext): Promise<void> {
  const { tx, leagueIds, random } = ctx;
  const now = Date.now();
  const int = (a: number, b: number) => a + Math.floor(random() * (b - a + 1));
  const pick = <T>(xs: T[]): T => xs[Math.floor(random() * xs.length)];
  const chance = (p: number) => random() < p;

  // the store's packages and prices, as the core demo made them
  const pkgs = await tx.select().from(packages);
  const prices = await tx.select().from(packagePrices);
  const bySlug = (s: string) => pkgs.find(p => p.slug === s)!;
  const priceOf = (slug: string, label: string) => prices.find(p => p.packageId === bySlug(slug).id && p.label === label)!;
  const all = bySlug('all-access');
  const gl = bySlug('great-lakes-pass');
  const west = bySlug('western-bundle');
  const parent = bySlug('coastal-parent-pass');
  const covers: Record<number, number[]> = {
    [all.id]: leagueIds, [gl.id]: [leagueIds[0]], [west.id]: [leagueIds[1], leagueIds[2]], [parent.id]: [leagueIds[2]],
  };
  const passPrice: Record<number, number> = { [leagueIds[0]]: 799, [leagueIds[1]]: 599, [leagueIds[2]]: 499 };

  // finished games, for watch time and game passes
  const finals = await tx.select({ id: games.id, leagueId: games.leagueId, startsAt: games.startsAt, date: games.date, home: games.homeTeamId, away: games.awayTeamId })
    .from(games).where(and(inArray(games.leagueId, leagueIds), eq(games.status, 'final')));
  const abbr = new Map((await tx.select({ id: teams.id, abbr: teams.abbr }).from(teams).where(inArray(teams.leagueId, leagueIds))).map(t => [t.id, t.abbr]));

  // a second promo code, for the Great Lakes pass
  await tx.insert(promoCodes).values({
    code: 'LAKES5', description: '$5 off the first three months of the Great Lakes pass', amountOff: 500, currency: 'cad',
    duration: 'repeating', durationMonths: 3, maxRedemptions: 200, packageIds: [gl.id], createdBy: ctx.users.ownerId,
  });

  // the platform's settings
  await tx.insert(platformSettings).values([
    { key: 'general', value: {
      supportEmail: 'help@example.com', timezone: 'America/Toronto',
      termsText: 'Packages and passes give the account that bought them access to the games they cover, for the time paid for. Subscriptions renew until cancelled from the account page; cancelling stops the next renewal and keeps access until the end of the period already paid for. Single-game passes cover one game, live and its replay. Streams depend on each rink’s camera and connection: if a covered game isn’t streamed, contact support for a credit. Accounts are personal and streams may not be rebroadcast.',
      privacyText: 'We keep your name, email address, what you follow and what you buy, to run your account and send the emails you ask for. Card details are handled by Stripe and never reach us. Watch time is counted per game to share revenue with the leagues. We don’t sell your information. Delete your account at any time from the account page.',
    } },
    { key: 'store', value: { currency: 'cad', leagueSharePct: 50, platformFeePct: 10, storeNotice: null } },
  ]).onConflictDoNothing();

  // the demo fan's subscription: renewing, so access runs a day past the period
  const [fanSub] = await tx.select().from(purchases).where(eq(purchases.userId, ctx.users.fanId)).limit(1);
  if (fanSub?.currentPeriodEnd) {
    await tx.update(purchases).set({ accessUntil: new Date(fanSub.currentPeriodEnd.getTime() + RENEWAL_GRACE_MS) }).where(eq(purchases.id, fanSub.id));
  }

  // buyers
  const used = new Set<string>();
  const buyers: { id: number; email: string; name: string }[] = [];
  for (let i = 0; i < 60; i++) {
    const first = pick(FIRST);
    const last = pick(LAST);
    let email = `${first}.${last}`.toLowerCase().normalize('NFD').replace(/[^a-z.]/g, '');
    while (used.has(email)) email = `${email}${int(1, 9)}`;
    used.add(email);
    const created = new Date(now - (i < 9 ? int(1, 29) : int(30, 400)) * DAY - int(0, 86_000) * 1000);
    const [u] = await tx.insert(users).values({
      email: `${email}@example.com`, name: `${first} ${last}`, emailVerifiedAt: created, createdAt: created, updatedAt: created,
      lastLoginAt: new Date(Math.max(created.getTime(), now - int(0, 40) * DAY)),
    }).returning({ id: users.id, email: users.email });
    buyers.push({ id: u.id, email: u.email, name: `${first} ${last}` });
  }

  type NewPurchase = typeof purchases.$inferInsert;
  type NewPayment = typeof payments.$inferInsert;
  const newPayments: NewPayment[] = [];
  const watchers: { purchaseId: number; userId: number; leagues: number[]; from: number; to: number; gameId?: number }[] = [];
  const receipts: { to: string; userId: number; subject: string; at: Date; leagueId: number | null }[] = [];

  const add = async (row: NewPurchase, pays: { amount: number; at: number; description?: string }[]) => {
    const [p] = await tx.insert(purchases).values(row).returning();
    const leagueId = row.kind === 'game_pass' ? row.leagueId ?? null : row.packageId === parent.id ? leagueIds[2] : null;
    for (const x of pays) {
      if (x.amount > 0) {
        newPayments.push({
          purchaseId: p.id, userId: row.userId ?? null, packageId: row.packageId ?? null, leagueId, kind: 'charge', amount: x.amount,
          currency: 'cad', description: x.description ?? `${row.label} (demo)`, occurredAt: new Date(x.at),
        });
      }
    }
    return p;
  };

  // a subscription from `start`, renewing each period until now or until it was cancelled
  const subscribe = async (b: (typeof buyers)[number], pkg: typeof all, price: typeof prices[number], start: number, opts: { cancelAfter?: number; stopping?: boolean; pastDue?: boolean; promo?: string } = {}) => {
    const pays: { amount: number; at: number }[] = [];
    let t = start;
    let n = 0;
    let end = t;
    while (t <= now && (opts.cancelAfter == null || n < opts.cancelAfter)) {
      const first = n === 0;
      pays.push({ amount: first && opts.promo === 'FACEOFF20' ? Math.round(price.amount * 0.8) : first && opts.promo === 'LAKES5' ? price.amount - 500 : price.amount, at: t });
      end = addInterval(new Date(t), price.interval, price.intervalCount).getTime();
      t = end;
      n++;
    }
    const ended = end <= now;
    const label = `${pkg.name} · ${price.label}`;
    // past due: the latest renewal didn't go through, so the unpaid period has a day's grace
    const failed = opts.pastDue && pays.length > 1 ? pays.pop()! : null;
    const status = failed ? 'past_due' : ended ? 'canceled' : 'active';
    const stopping = !!opts.stopping && !ended && !failed;
    const p = await add({
      userId: b.id, email: b.email, kind: 'subscription', status, source: 'demo', packageId: pkg.id, priceId: price.id, label,
      amount: price.amount, currency: 'cad', startsAt: new Date(start), promoCode: opts.promo ?? null,
      currentPeriodEnd: new Date(end),
      cancelAtPeriodEnd: stopping,
      canceledAt: ended || stopping ? new Date(Math.max(start, Math.min(now, end) - int(1, 20) * DAY)) : null,
      accessUntil: new Date(failed ? failed.at + RENEWAL_GRACE_MS : ended || stopping ? end : end + RENEWAL_GRACE_MS),
      createdAt: new Date(start), updatedAt: new Date(Math.min(now, end)),
    }, pays);
    watchers.push({ purchaseId: p.id, userId: b.id, leagues: covers[pkg.id], from: start, to: Math.min(now, end) });
    receipts.push({ to: b.email, userId: b.id, subject: `Your purchase: ${label}`, at: new Date(start), leagueId: null });
    return p;
  };

  const once = async (b: (typeof buyers)[number], pkg: typeof all, price: typeof prices[number], start: number, until: number, refunded = false) => {
    const label = `${pkg.name} · ${price.label}`;
    const p = await add({
      userId: b.id, email: b.email, kind: 'one_time', status: refunded ? 'refunded' : until > now ? 'active' : 'expired', source: 'demo',
      packageId: pkg.id, priceId: price.id, label, amount: price.amount, currency: 'cad', startsAt: new Date(start),
      accessUntil: new Date(refunded ? start + 3 * DAY : until), createdAt: new Date(start), updatedAt: new Date(start),
      note: refunded ? 'Moved away mid-season: refunded in full.' : null,
    }, [{ amount: price.amount, at: start }]);
    if (refunded) {
      newPayments.push({
        purchaseId: p.id, userId: b.id, packageId: pkg.id, leagueId: pkg.ownerLeagueId ?? null, kind: 'refund', amount: price.amount, currency: 'cad',
        description: `Refund · ${label}`, occurredAt: new Date(start + 3 * DAY),
      });
    } else {
      watchers.push({ purchaseId: p.id, userId: b.id, leagues: covers[pkg.id], from: start, to: Math.min(now, until) });
    }
    receipts.push({ to: b.email, userId: b.id, subject: `Your purchase: ${label}`, at: new Date(start), leagueId: pkg.ownerLeagueId ?? null });
    return p;
  };

  const seasonUntil = priceOf('great-lakes-pass', 'Season pass').accessUntil;
  const seasonEnd = seasonUntil ? new Date(`${seasonUntil}T23:59:59-04:00`).getTime() : now + 120 * DAY;
  let refundDone = false;
  let pastDueDone = false;
  for (const [i, b] of buyers.entries()) {
    const r = random();
    const start = now - int(2, 340) * DAY - int(0, 80_000) * 1000;
    if (r < 0.28) {
      const promo = chance(0.25) ? 'FACEOFF20' : undefined;
      const cancel = chance(0.25) ? int(1, 6) : undefined;
      const pastDue = !pastDueDone && cancel == null && i > 20;
      if (pastDue) pastDueDone = true;
      await subscribe(b, all, priceOf('all-access', 'Monthly'), pastDue ? now - int(70, 200) * DAY : start, { cancelAfter: cancel, stopping: cancel == null && chance(0.1), pastDue, promo });
    } else if (r < 0.38) {
      await subscribe(b, all, priceOf('all-access', 'Yearly'), now - int(5, 300) * DAY, { stopping: chance(0.15) });
    } else if (r < 0.52) {
      await subscribe(b, gl, priceOf('great-lakes-pass', 'Monthly'), start, { cancelAfter: chance(0.3) ? int(1, 5) : undefined, promo: chance(0.2) ? 'LAKES5' : undefined });
    } else if (r < 0.62) {
      const bought = now - int(3, 80) * DAY;
      const refund = !refundDone && i > 10;
      if (refund) refundDone = true;
      await once(b, gl, priceOf('great-lakes-pass', 'Season pass'), bought, seasonEnd, refund);
    } else if (r < 0.74) {
      await subscribe(b, west, priceOf('western-bundle', 'Monthly'), start, { cancelAfter: chance(0.3) ? int(1, 4) : undefined });
    } else if (r < 0.85) {
      const bought = now - int(1, 150) * DAY;
      await once(b, parent, priceOf('coastal-parent-pass', '120 days'), bought, bought + 120 * DAY);
    } else {
      // one to three single-game passes
      const n = int(1, 3);
      const league = pick(leagueIds);
      const gs = finals.filter(g => g.leagueId === league).sort(() => random() - 0.5).slice(0, n);
      for (const g of gs) {
        const at = (g.startsAt?.getTime() ?? now) - int(1, 48) * 3_600_000;
        const p = await add({
          userId: b.id, email: b.email, kind: 'game_pass', status: 'active', source: 'demo', leagueId: league, gameId: g.id,
          label: `Game pass · ${abbr.get(g.away)} at ${abbr.get(g.home)}, ${formatDay(g.date, 'day')}`, amount: passPrice[league], currency: 'cad', startsAt: new Date(at), createdAt: new Date(at), updatedAt: new Date(at),
        }, [{ amount: passPrice[league], at }]);
        watchers.push({ purchaseId: p.id, userId: b.id, leagues: [league], from: at, to: now, gameId: g.id });
      }
    }
  }

  // the office's gifts: billets' families in the Great Lakes league, a scout for every league
  const gift = async (email: string, name: string, pkg: typeof all, by: number, note: string, untilDays: number | null, leagueId: number | null) => {
    const [u] = await tx.insert(users).values({ email, name, createdAt: new Date(now - 40 * DAY) }).returning({ id: users.id });
    const label = `${pkg.name} · Complimentary`;
    const [p] = await tx.insert(purchases).values({
      userId: u.id, email, kind: 'comp', status: 'active', source: 'comp', packageId: pkg.id, leagueId, label, amount: 0, currency: 'cad',
      startsAt: new Date(now - 35 * DAY), accessUntil: untilDays ? new Date(now + untilDays * DAY) : null, note, createdBy: by,
      createdAt: new Date(now - 35 * DAY),
    }).returning();
    watchers.push({ purchaseId: p.id, userId: u.id, leagues: covers[pkg.id], from: now - 35 * DAY, to: now });
  };
  await gift('billet.family@example.com', 'Billet family (Cedarbrook)', gl, ctx.users.leagueAdminId, 'Billet family for two Timberwolves players', 150, leagueIds[0]);
  await gift('media@example.com', 'North Shore Sports Radio', gl, ctx.users.leagueAdminId, 'Media access for the radio crew', null, leagueIds[0]);
  await gift('scout@example.com', 'Regional scouting staff', all, ctx.users.ownerId, 'Scouting staff, this season', 140, null);

  // promo codes used
  const promoUse = await tx.select({ code: purchases.promoCode, n: sql<number>`count(*)::int` }).from(purchases)
    .where(sql`${purchases.promoCode} is not null`).groupBy(purchases.promoCode);
  for (const u of promoUse) if (u.code) await tx.update(promoCodes).set({ timesRedeemed: u.n }).where(eq(promoCodes.code, u.code));

  if (newPayments.length) for (let i = 0; i < newPayments.length; i += 500) await tx.insert(payments).values(newPayments.slice(i, i + 500));

  // watch time: each viewer watches some of the games their purchase covered, live or later
  const views: (typeof videoViews.$inferInsert)[] = [];
  let n = 0;
  const fan = await tx.select().from(purchases).where(eq(purchases.userId, ctx.users.fanId));
  for (const p of fan) watchers.push({ purchaseId: p.id, userId: ctx.users.fanId, leagues: leagueIds, from: now - 60 * DAY, to: now });
  for (const w of watchers) {
    const pool = finals.filter(g => (w.gameId ? g.id === w.gameId : w.leagues.includes(g.leagueId))
      && g.startsAt && g.startsAt.getTime() >= w.from - 3 * 3_600_000 && g.startsAt.getTime() <= w.to);
    const share = w.gameId ? 1 : 0.08 + random() * 0.22;
    for (const g of pool) {
      if (!w.gameId && random() > share) continue;
      const live = chance(0.55);
      const startedAt = new Date(g.startsAt!.getTime() + (live ? int(0, 30) : int(180, 4000)) * 60_000);
      if (startedAt.getTime() > now) continue;
      const seconds = live ? int(1200, 8400) : int(300, 6600);
      views.push({
        id: `demo-cv-${++n}`, userId: w.userId, leagueId: g.leagueId, gameId: g.id, purchaseId: w.purchaseId, kind: live ? 'live' : 'replay',
        seconds, startedAt, lastPingAt: new Date(startedAt.getTime() + seconds * 1000),
      });
    }
  }
  for (let i = 0; i < views.length; i += 500) await tx.insert(videoViews).values(views.slice(i, i + 500)).onConflictDoNothing();

  // the latest receipts, as the email log keeps them (no mail service in the demo: kept in the outbox)
  const recent = receipts.sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, 14);
  if (recent.length) {
    await tx.insert(emailLog).values(recent.map((r, i) => ({
      leagueId: r.leagueId, toAddr: r.to, userId: r.userId, subject: r.subject, kind: 'receipt',
      status: i === 3 ? 'failed' : 'outbox', error: i === 3 ? 'HTTP 422: The recipient address bounced' : null,
      bodyText: `${r.subject.replace('Your purchase: ', 'Thanks! ')} is active.\n\nThis was the demo checkout: no card was charged.\n\nSee and manage your purchases from your account.`,
      createdAt: r.at,
    })));
  }
}

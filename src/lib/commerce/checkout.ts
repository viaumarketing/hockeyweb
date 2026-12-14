// Buying: a package at one of its prices, or a single-game pass. Each checkout starts as a
// pending purchase; Stripe's checkout page takes the payment (or, where no Stripe key is set and
// it can't be a real store, the demo checkout stands in for it, and no money moves).
import 'server-only';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '@/db';
import { games, packagePrices, packages, promoCodes, purchases, teams } from '@/db/schema';
import type { Viewer } from '@/lib/auth/permissions';
import { allow } from '@/lib/auth/rate-limit';
import { formatDay, formatTime } from '@/lib/dates';
import { env } from '@/lib/env';
import { leagueSells } from '@/lib/billing/standing';
import { getLeagueById } from '@/lib/leagues';
import { demoPayments, stripeMode } from '@/lib/stripe';
import { gamePassOffer, gamePassOn, videoAccess } from './access';
import { packageById } from './catalog';
import {
  addInterval, applyPromo, normalizePromoCode, oneTimeAccessEnd, priceOnSale, promoLabel, promoProblem, RENEWAL_GRACE_MS, type PromoLike,
} from './pricing';
import { countPromoUse, purchaseById, recordPayment, sendPurchaseEmail, type PurchaseRow } from './purchases';
import { getGeneralSettings } from './settings';
import { stripePromotionFor } from './promos';
import { client, customerFor, keyProblem, PaymentError, productFor } from './stripe-sync';

export type StartResult = { url: string } | { error: string };

const ACCESS = ['active', 'trialing', 'past_due', 'canceled'];

async function canStart(viewer: Viewer): Promise<string | null> {
  if (!(await allow(`checkout:${viewer.id}`, 20, 600))) return 'Too many checkouts started. Wait a few minutes, then try again.';
  if (!demoPayments() && (!env.stripeSecretKey || keyProblem())) return "The store isn't taking payments right now. Try again later.";
  return null;
}

/** A promo code by what was typed (any case). */
export async function findPromo(code: string): Promise<(typeof promoCodes.$inferSelect) | null> {
  const c = normalizePromoCode(code);
  if (!c) return null;
  const [row] = await db.select().from(promoCodes).where(sql`upper(${promoCodes.code}) = ${c}`).limit(1);
  return row ?? null;
}

/** Whether this person has had a free trial of this package before (one each). */
async function hadTrial(userId: number, packageId: number): Promise<boolean> {
  const rows = await db.select({ id: purchases.id }).from(purchases).where(and(
    eq(purchases.userId, userId), eq(purchases.packageId, packageId), eq(purchases.kind, 'subscription'),
    inArray(purchases.status, ['active', 'trialing', 'past_due', 'canceled', 'expired', 'refunded']),
  )).limit(1);
  return rows.length > 0;
}

/** What blocks buying a package: already have it, or a renewal waiting on a payment. */
async function alreadyHas(userId: number, packageId: number): Promise<string | null> {
  const rows = await db.select().from(purchases)
    .where(and(eq(purchases.userId, userId), eq(purchases.packageId, packageId), inArray(purchases.status, [...ACCESS, 'pending'])));
  const now = Date.now();
  for (const p of rows) {
    if (p.status === 'past_due') return 'Your subscription to this package is waiting on a payment. Update your card from your purchases page.';
    if (p.status === 'pending') continue;
    const end = p.accessUntil?.getTime() ?? null;
    if (p.kind === 'subscription' && p.status !== 'canceled' && !p.cancelAtPeriodEnd) return 'You already have this package.';
    // a pass or a subscription that's ending: buying again only makes sense near its end
    if (end == null || end - now > 14 * 86_400_000) return 'You already have this package.';
  }
  return null;
}

export interface PackageCheckout {
  viewer: Viewer;
  priceId: number;
  promoCode?: string | null;
}

/** Start buying a package: a pending purchase, then Stripe's checkout page (or the demo's). */
export async function startPackageCheckout({ viewer, priceId, promoCode }: PackageCheckout): Promise<StartResult> {
  const stop = await canStart(viewer);
  if (stop) return { error: stop };
  const [price] = await db.select().from(packagePrices).where(eq(packagePrices.id, priceId)).limit(1);
  const pkg = price ? await packageById(price.packageId) : null;
  const { timezone } = await getGeneralSettings();
  if (!price || !pkg || pkg.status !== 'active' || !priceOnSale(price, timezone)) return { error: "That price isn't on sale any more." };
  if (!pkg.allLeagues && !pkg.leagues.some(l => l.status === 'active')) return { error: "That package isn't on sale right now." };
  if (pkg.ownerLeagueId && !(await leagueSells(pkg.ownerLeagueId))) return { error: "That package isn't on sale right now." };
  const has = await alreadyHas(viewer.id, pkg.id);
  if (has) return { error: has };

  const recurring = price.kind === 'recurring';
  let promo: PromoLike & { id: number; code: string; stripePromotionCodeId: string | null; stripeMode: string | null } | null = null;
  if (promoCode && promoCode.trim()) {
    promo = await findPromo(promoCode);
    const why = promoProblem(promo, { packageId: pkg.id, currency: price.currency, recurring });
    if (why) return { error: why };
  }
  const trialDays = recurring && price.trialDays && !(await hadTrial(viewer.id, pkg.id)) ? price.trialDays : null;
  const label = `${pkg.name} · ${price.label}`;
  const [p] = await db.insert(purchases).values({
    userId: viewer.id, email: viewer.email, kind: recurring ? 'subscription' : 'one_time', status: 'pending',
    source: demoPayments() ? 'demo' : 'stripe', packageId: pkg.id, priceId: price.id, label,
    amount: price.amount, currency: price.currency, promoCode: promo?.code.toUpperCase() ?? null,
    stripeMode: demoPayments() ? null : stripeMode(),
    note: trialDays ? `trial:${trialDays}` : null,
  }).returning();

  if (demoPayments()) return { url: `/checkout/demo/${p.id}` };

  try {
    const s = client();
    const [customer, product] = await Promise.all([customerFor(viewer.id), productFor(pkg.id)]);
    const meta = {
      app: 'hockeyweb', purchaseId: String(p.id), kind: p.kind, userId: String(viewer.id), packageId: String(pkg.id),
      priceId: String(price.id), label: label.slice(0, 450), ...(promo ? { promoCode: promo.code.toUpperCase() } : {}),
    };
    let discounts: { promotion_code: string }[] | undefined;
    if (promo) {
      const id = await stripePromotionFor(promo.id);
      if (!id) return { error: "That code can't be used right now." };
      discounts = [{ promotion_code: id }];
    }
    const session = await s.checkout.sessions.create({
      mode: recurring ? 'subscription' : 'payment',
      customer,
      client_reference_id: String(viewer.id),
      line_items: [{
        quantity: 1,
        price_data: {
          currency: price.currency,
          unit_amount: price.amount,
          product,
          ...(recurring ? { recurring: { interval: price.interval === 'year' ? 'year' : 'month', interval_count: Math.max(1, price.intervalCount || 1) } } : {}),
        },
      }],
      metadata: meta,
      ...(recurring
        ? { subscription_data: { metadata: meta, description: label.slice(0, 500), ...(trialDays ? { trial_period_days: trialDays } : {}) } }
        : { payment_intent_data: { metadata: meta, description: label.slice(0, 500) } }),
      ...(discounts ? { discounts } : { allow_promotion_codes: true }),
      success_url: `${env.appUrl}/checkout/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${env.appUrl}/checkout/cancel?purchase=${p.id}`,
    }, { idempotencyKey: `checkout-${p.id}` });
    await db.update(purchases).set({ stripeCheckoutId: session.id, stripeCustomerId: customer }).where(eq(purchases.id, p.id));
    if (!session.url) throw new PaymentError('Stripe did not send back a checkout page');
    return { url: session.url };
  } catch (err) {
    console.error('[store] checkout:', (err as Error).message);
    await db.delete(purchases).where(and(eq(purchases.id, p.id), eq(purchases.status, 'pending')));
    return { error: "Checkout isn't working right now. Try again in a few minutes." };
  }
}

export interface GamePassGame {
  id: number;
  leagueId: number;
  date: string;
  time: string | null;
  status: string;
  freeVideo: boolean;
  home: { id: number; city: string; name: string; abbr: string };
  away: { id: number; city: string; name: string; abbr: string };
}

/** A game with its teams, for the game pass pages. */
export async function gamePassGame(gameId: number): Promise<GamePassGame | null> {
  if (!Number.isInteger(gameId) || gameId <= 0) return null;
  const [g] = await db.select().from(games).where(eq(games.id, gameId)).limit(1);
  if (!g) return null;
  const ts = await db.select({ id: teams.id, city: teams.city, name: teams.name, abbr: teams.abbr }).from(teams)
    .where(inArray(teams.id, [g.homeTeamId, g.awayTeamId]));
  const home = ts.find(t => t.id === g.homeTeamId);
  const away = ts.find(t => t.id === g.awayTeamId);
  if (!home || !away) return null;
  return { id: g.id, leagueId: g.leagueId, date: g.date, time: g.time, status: g.status, freeVideo: g.freeVideo, home, away };
}

export const gamePassLabel = (g: GamePassGame) => `Game pass · ${g.away.abbr} at ${g.home.abbr}, ${formatDay(g.date, 'day')}`;
export const gameTitle = (g: GamePassGame) => `${g.away.city} ${g.away.name} at ${g.home.city} ${g.home.name}`;
export const gameWhen = (g: GamePassGame) => `${formatDay(g.date, 'long')}${g.time ? `, ${formatTime(g.time)}` : ''}`;

/** Why a game pass can't be bought for this game by this person, or null. */
export async function gamePassProblem(viewer: Viewer | null, g: GamePassGame | null): Promise<string | null> {
  if (!g) return "That game isn't on sale.";
  if (g.status === 'cancelled' || g.status === 'postponed') return 'That game was called off.';
  const league = await getLeagueById(g.leagueId);
  if (!league || league.status !== 'active') return "That game isn't on sale.";
  if (g.freeVideo) return 'This game is free to watch: no pass needed.';
  const offer = await gamePassOn(league);
  if (!offer) return "This league doesn't sell single-game passes.";
  if (viewer) {
    const a = await videoAccess(viewer, league, { kind: 'live', gameId: g.id });
    if (a.ok) return 'You can already watch this game.';
  }
  return null;
}

/** Start buying a single-game pass. */
export async function startGamePassCheckout({ viewer, gameId }: { viewer: Viewer; gameId: number }): Promise<StartResult> {
  const stop = await canStart(viewer);
  if (stop) return { error: stop };
  const g = await gamePassGame(gameId);
  const why = await gamePassProblem(viewer, g);
  if (why || !g) return { error: why || "That game isn't on sale." };
  const league = (await getLeagueById(g.leagueId))!;
  const offer = gamePassOffer(league)!;
  const label = gamePassLabel(g);
  const [p] = await db.insert(purchases).values({
    userId: viewer.id, email: viewer.email, kind: 'game_pass', status: 'pending', source: demoPayments() ? 'demo' : 'stripe',
    leagueId: league.id, gameId: g.id, label, amount: offer.amount, currency: offer.currency,
    stripeMode: demoPayments() ? null : stripeMode(),
  }).returning();
  if (demoPayments()) return { url: `/checkout/demo/${p.id}` };
  try {
    const customer = await customerFor(viewer.id);
    const meta = {
      app: 'hockeyweb', purchaseId: String(p.id), kind: 'game_pass', userId: String(viewer.id), leagueId: String(league.id),
      gameId: String(g.id), label: label.slice(0, 450),
    };
    const session = await client().checkout.sessions.create({
      mode: 'payment',
      customer,
      client_reference_id: String(viewer.id),
      line_items: [{
        quantity: 1,
        price_data: {
          currency: offer.currency,
          unit_amount: offer.amount,
          product_data: { name: `Game pass: ${gameTitle(g)}`.slice(0, 250), description: `${gameWhen(g)}. Watch it live and its replay. ${league.name}.`.slice(0, 500) },
        },
      }],
      metadata: meta,
      payment_intent_data: { metadata: meta, description: label.slice(0, 500) },
      allow_promotion_codes: true,
      success_url: `${env.appUrl}/checkout/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${env.appUrl}/checkout/cancel?purchase=${p.id}`,
    }, { idempotencyKey: `checkout-${p.id}` });
    await db.update(purchases).set({ stripeCheckoutId: session.id, stripeCustomerId: customer }).where(eq(purchases.id, p.id));
    if (!session.url) throw new PaymentError('Stripe did not send back a checkout page');
    return { url: session.url };
  } catch (err) {
    console.error('[store] game pass checkout:', (err as Error).message);
    await db.delete(purchases).where(and(eq(purchases.id, p.id), eq(purchases.status, 'pending')));
    return { error: "Checkout isn't working right now. Try again in a few minutes." };
  }
}

/** The trial a pending demo purchase was promised when it started ("trial:7" in its note). */
export function pendingTrialDays(p: Pick<PurchaseRow, 'note'>): number | null {
  const m = /^trial:(\d{1,3})$/.exec(p.note || '');
  return m ? Number(m[1]) : null;
}

/** What the demo checkout charges: the price with the promo code taken off. */
export async function demoTotal(p: PurchaseRow): Promise<{ amount: number; promoLabel: string | null }> {
  if (!p.promoCode) return { amount: p.amount, promoLabel: null };
  const promo = await findPromo(p.promoCode);
  if (!promo) return { amount: p.amount, promoLabel: null };
  return { amount: applyPromo(p.amount, promo), promoLabel: `${promo.code.toUpperCase()}: ${promoLabel(promo)}` };
}

/** The demo checkout's "pay" button: the purchase starts, and a demo payment is recorded. No card, no charge. */
export async function completeDemoCheckout(purchaseId: number, viewer: Viewer): Promise<{ ok: true; purchase: PurchaseRow } | { error: string }> {
  if (!demoPayments()) return { error: "The demo checkout isn't available here." };
  const p = await purchaseById(purchaseId);
  if (!p || p.userId !== viewer.id || p.source !== 'demo') return { error: 'That checkout was not found.' };
  if (p.status !== 'pending') return { ok: true, purchase: p };
  const now = new Date();
  const { timezone } = await getGeneralSettings();
  const { amount } = await demoTotal(p);
  let fields: Partial<typeof purchases.$inferInsert> = { status: 'active', startsAt: now, amount, note: null, updatedAt: now };
  let charge = amount;
  if (p.kind === 'subscription') {
    const [price] = p.priceId ? await db.select().from(packagePrices).where(eq(packagePrices.id, p.priceId)).limit(1) : [];
    const trial = pendingTrialDays(p);
    const end = trial ? new Date(now.getTime() + trial * 86_400_000) : addInterval(now, price?.interval ?? 'month', price?.intervalCount ?? 1);
    fields = { ...fields, status: trial ? 'trialing' : 'active', currentPeriodEnd: end, accessUntil: new Date(end.getTime() + RENEWAL_GRACE_MS) };
    if (trial) charge = 0;
  } else if (p.kind === 'one_time' && p.priceId) {
    const [price] = await db.select().from(packagePrices).where(eq(packagePrices.id, p.priceId)).limit(1);
    fields.accessUntil = price ? oneTimeAccessEnd(price, now, timezone) : null;
  }
  const [row] = await db.update(purchases).set(fields).where(and(eq(purchases.id, p.id), eq(purchases.status, 'pending'))).returning();
  if (!row) return { ok: true, purchase: (await purchaseById(p.id))! };
  if (charge > 0) await recordPayment({ purchase: row, kind: 'charge', amount: charge, currency: row.currency, description: `${row.label} (demo)` });
  await countPromoUse(row.promoCode);
  // a registration fee: the sign-up goes to the league (src/lib/registration)
  if (row.kind === 'registration') await (await import('@/lib/registration/payments')).registrationPaid(row.id).catch(err => console.error('[store] registration:', (err as Error).message));
  await sendPurchaseEmail(row.id).catch(err => console.error('[store] receipt:', (err as Error).message));
  return { ok: true, purchase: row };
}

/** The buyer left the demo checkout (or Stripe's): the waiting purchase goes. */
export async function abandonCheckout(purchaseId: number, viewer: Viewer): Promise<void> {
  await db.delete(purchases).where(and(
    eq(purchases.id, purchaseId), eq(purchases.userId, viewer.id), eq(purchases.status, 'pending'), eq(purchases.source, 'demo'),
  ));
}

/** Packages a purchase's package page needs: the package name and slug, for links back. */
export async function packageForPurchase(p: Pick<PurchaseRow, 'packageId'>): Promise<{ slug: string; name: string } | null> {
  if (!p.packageId) return null;
  const [row] = await db.select({ slug: packages.slug, name: packages.name }).from(packages).where(eq(packages.id, p.packageId)).limit(1);
  return row ?? null;
}

// ---------------------------------------------------------------------------------------------
// Registration fees: a league's registration form with a fee (src/lib/registration). The purchase
// unlocks nothing (access.ts leaves it out); once paid, the sign-up goes to the league.

export interface RegistrationCheckout {
  viewer: Viewer;
  leagueId: number;
  /** what it is sold as: "Spring prospects camp · Alex Example" */
  label: string;
  /** a line under it on Stripe's page */
  description: string;
  amount: number;
  currency: string;
  registrationId: number;
  /** the sign-up's page, on the platform's address: Stripe sends the person back there */
  returnPath: string;
  /** the demo checkout's page, used where no Stripe key is set */
  demoPath: string;
}

/** Start paying a registration fee: a pending purchase of kind registration, then Stripe's checkout page (or the demo's). */
export async function startRegistrationCheckout(o: RegistrationCheckout): Promise<{ url: string; purchaseId: number } | { error: string }> {
  const stop = await canStart(o.viewer);
  if (stop) return { error: stop };
  if (!(await leagueSells(o.leagueId))) return { error: "This league can't take payments online right now. Contact the league to pay another way." };
  const [p] = await db.insert(purchases).values({
    userId: o.viewer.id, email: o.viewer.email, kind: 'registration', status: 'pending', source: demoPayments() ? 'demo' : 'stripe',
    leagueId: o.leagueId, label: o.label.slice(0, 200), amount: o.amount, currency: o.currency,
    stripeMode: demoPayments() ? null : stripeMode(),
  }).returning();
  if (demoPayments()) return { url: o.demoPath, purchaseId: p.id };
  try {
    const customer = await customerFor(o.viewer.id);
    const meta = {
      app: 'hockeyweb', purchaseId: String(p.id), kind: 'registration', userId: String(o.viewer.id), leagueId: String(o.leagueId),
      registrationId: String(o.registrationId), label: o.label.slice(0, 450),
    };
    const back = `${env.appUrl}${o.returnPath}${o.returnPath.includes('?') ? '&' : '?'}`;
    const session = await client().checkout.sessions.create({
      mode: 'payment',
      customer,
      client_reference_id: String(o.viewer.id),
      line_items: [{
        quantity: 1,
        price_data: { currency: o.currency, unit_amount: o.amount, product_data: { name: o.label.slice(0, 250), description: o.description.slice(0, 500) } },
      }],
      metadata: meta,
      payment_intent_data: { metadata: meta, description: o.label.slice(0, 500) },
      // the form keeps the person's spot while they pay (src/lib/registration/rules.ts: HOLD_MS)
      expires_at: Math.floor(Date.now() / 1000) + 31 * 60,
      success_url: `${back}session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${back}cancelled=1`,
    }, { idempotencyKey: `checkout-${p.id}` });
    await db.update(purchases).set({ stripeCheckoutId: session.id, stripeCustomerId: customer }).where(eq(purchases.id, p.id));
    if (!session.url) throw new PaymentError('Stripe did not send back a checkout page');
    return { url: session.url, purchaseId: p.id };
  } catch (err) {
    console.error('[store] registration checkout:', (err as Error).message);
    await db.delete(purchases).where(and(eq(purchases.id, p.id), eq(purchases.status, 'pending')));
    return { error: "Checkout isn't working right now. Try again in a few minutes." };
  }
}

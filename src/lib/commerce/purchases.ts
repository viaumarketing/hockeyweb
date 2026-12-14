// Purchases and payments in the database: recording money, gifts from the office, and the email
// a buyer gets when a purchase starts. Stripe's side is in stripe-sync.ts; starting a checkout is
// in checkout.ts.
import 'server-only';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { db, type Executor } from '@/db';
import { leagues, packages, payments, promoCodes, purchases, users } from '@/db/schema';
import { env } from '@/lib/env';
import { sendMail } from '@/lib/mail';
import { formatMoney } from '@/lib/money';
import { featureLabel } from './catalog';
import { shortDate } from './pricing';
import { getGeneralSettings, platformName } from './settings';

export type PurchaseRow = typeof purchases.$inferSelect;
export type PaymentRow = typeof payments.$inferSelect;

export async function purchaseById(id: number, ex: Executor = db): Promise<PurchaseRow | null> {
  if (!Number.isInteger(id) || id <= 0) return null;
  const [row] = await ex.select().from(purchases).where(eq(purchases.id, id)).limit(1);
  return row ?? null;
}

/** The league a purchase's money belongs to: a league's own package or game pass; null for the platform's packages. */
export async function moneyLeagueId(p: Pick<PurchaseRow, 'packageId' | 'leagueId' | 'kind'>, ex: Executor = db): Promise<number | null> {
  if (p.kind === 'game_pass') return p.leagueId ?? null;
  if (!p.packageId) return p.leagueId ?? null;
  const [pkg] = await ex.select({ owner: packages.ownerLeagueId }).from(packages).where(eq(packages.id, p.packageId)).limit(1);
  return pkg?.owner ?? null;
}

export interface PaymentInput {
  purchase: Pick<PurchaseRow, 'id' | 'userId' | 'packageId' | 'leagueId' | 'kind' | 'label'>;
  kind: 'charge' | 'refund';
  amount: number;
  currency: string;
  /** Stripe's id for it (invoice, payment intent, refund:charge): each is recorded once */
  stripeRef?: string | null;
  description?: string | null;
  occurredAt?: Date;
}

/**
 * Record money in or out, once per Stripe reference. A refund's amount is the charge's refunded
 * total, so a second partial refund raises it rather than adding a row.
 */
export async function recordPayment(input: PaymentInput, ex: Executor = db): Promise<void> {
  const amount = Math.max(0, Math.round(input.amount));
  if (!amount) return;
  const values = {
    purchaseId: input.purchase.id,
    userId: input.purchase.userId,
    packageId: input.purchase.packageId,
    leagueId: await moneyLeagueId(input.purchase, ex),
    kind: input.kind,
    amount,
    currency: input.currency.toLowerCase(),
    stripeRef: input.stripeRef ?? null,
    description: input.description ?? input.purchase.label,
    occurredAt: input.occurredAt ?? new Date(),
  };
  if (!values.stripeRef) {
    await ex.insert(payments).values(values);
    return;
  }
  if (input.kind === 'refund') {
    await ex.insert(payments).values(values)
      .onConflictDoUpdate({ target: payments.stripeRef, set: { amount: sql`greatest(${payments.amount}, ${amount})` } });
  } else {
    await ex.insert(payments).values(values).onConflictDoNothing({ target: payments.stripeRef });
  }
}

/** A promo code was used for a purchase that went through. */
export async function countPromoUse(code: string | null | undefined, ex: Executor = db): Promise<void> {
  if (!code) return;
  await ex.update(promoCodes).set({ timesRedeemed: sql`${promoCodes.timesRedeemed} + 1` })
    .where(sql`upper(${promoCodes.code}) = ${code.toUpperCase()}`);
}

/** What a purchase unlocks, in words: "Live games and Replays in every league". */
export async function unlocksText(p: Pick<PurchaseRow, 'kind' | 'packageId' | 'leagueId' | 'gameId' | 'label'>): Promise<string> {
  if (p.kind === 'game_pass') return 'This game, live and its replay.';
  if (p.kind === 'registration') {
    const [l] = p.leagueId ? await db.select({ name: leagues.name }).from(leagues).where(eq(leagues.id, p.leagueId)).limit(1) : [];
    return l ? `A registration fee, paid to the ${l.name}.` : 'A registration fee.';
  }
  if (!p.packageId) {
    const [l] = p.leagueId ? await db.select({ name: leagues.name }).from(leagues).where(eq(leagues.id, p.leagueId)).limit(1) : [];
    return l ? `Everything in the ${l.name}.` : 'Everything it covers.';
  }
  const [pkg] = await db.select().from(packages).where(eq(packages.id, p.packageId)).limit(1);
  if (!pkg) return 'Everything it covers.';
  const feats = (pkg.features || []).map((f, i) => (i ? featureLabel(f).toLowerCase() : featureLabel(f)));
  const what = feats.length > 1 ? `${feats.slice(0, -1).join(', ')} and ${feats[feats.length - 1]}` : feats[0] || 'Access';
  if (pkg.ownerLeagueId == null && pkg.scope === 'all') return `${what} in every league on ${await platformName()}, including leagues that join later.`;
  const ids = await db.execute<{ name: string }>(sql`
    select l.name from leagues l
    where l.id = ${pkg.ownerLeagueId ?? 0} or l.id in (select league_id from package_leagues where package_id = ${pkg.id})
    order by l.sort_order, l.name`);
  const names = ids.rows.map(r => `the ${r.name}`);
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0];
  return `${what} in ${list || 'the leagues it covers'}.`;
}

/** The buyer's email when a purchase starts (bought, trial started, or given by the office). */
export async function sendPurchaseEmail(purchaseId: number, why: 'receipt' | 'comp' = 'receipt'): Promise<void> {
  const p = await purchaseById(purchaseId);
  if (!p) return;
  // a registration fee's receipt is the registration's own email (src/lib/registration/emails.ts)
  if (p.kind === 'registration') return (await import('@/lib/registration/emails')).sendRegistrationReceipt(p.id);
  const { timezone } = await getGeneralSettings();
  const unlocks = await unlocksText(p);
  const lines: string[] = [];
  if (why === 'comp') lines.push(`You've been given ${p.label}.`);
  else if (p.status === 'trialing') lines.push(`Your free trial of ${p.label} has started.`);
  else lines.push(`Thanks! ${p.label} is active.`);
  lines.push(`It unlocks: ${unlocks}`);
  if (p.kind === 'subscription' && p.currentPeriodEnd) {
    lines.push(p.status === 'trialing'
      ? `Your trial ends ${shortDate(p.currentPeriodEnd, timezone)}. Cancel before then and you won't be charged.`
      : `It renews ${shortDate(p.currentPeriodEnd, timezone)} at ${formatMoney(p.amount, p.currency)}. Cancel any time from your account.`);
  } else if (p.accessUntil) {
    lines.push(`You can watch until ${shortDate(p.accessUntil, timezone)}.`);
  }
  if (p.amount > 0 && why === 'receipt' && p.status !== 'trialing') lines.push(`Amount: ${formatMoney(p.amount, p.currency)}.`);
  if (p.source === 'demo') lines.push('This was the demo checkout: no card was charged.');
  await sendMail({
    to: p.email,
    userId: p.userId,
    leagueId: await moneyLeagueId(p),
    kind: why === 'comp' ? 'comp' : 'receipt',
    subject: why === 'comp' ? `You've been given ${p.label}` : p.status === 'trialing' ? `Your free trial: ${p.label}` : `Your purchase: ${p.label}`,
    heading: why === 'comp' ? 'A gift for you' : p.status === 'trialing' ? 'Your free trial has started' : "You're all set",
    lines,
    button: { label: 'Start watching', url: `${env.appUrl}/watch` },
    after: [`See and manage your purchases at ${env.appUrl}/account/purchases.`],
  });
}

// ---------------------------------------------------------------------------------------------
// Gifts from the office

export interface CompInput {
  email: string;
  /** a package, or null for everything in one league */
  packageId: number | null;
  leagueId: number | null;
  /** when it ends; null: no end */
  until: Date | null;
  note: string | null;
  createdBy: number;
}

/** Give someone access without payment. Makes an account for the email if there isn't one. */
export async function grantComp(input: CompInput, ex: Executor = db): Promise<PurchaseRow> {
  const email = input.email.trim().toLowerCase();
  let [user] = await ex.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
  if (!user) [user] = await ex.insert(users).values({ email }).returning({ id: users.id });
  let label = 'Complimentary access';
  if (input.packageId) {
    const [pkg] = await ex.select({ name: packages.name }).from(packages).where(eq(packages.id, input.packageId)).limit(1);
    if (pkg) label = `${pkg.name} · Complimentary`;
  } else if (input.leagueId) {
    const [l] = await ex.select({ name: leagues.name }).from(leagues).where(eq(leagues.id, input.leagueId)).limit(1);
    if (l) label = `${l.name} · Complimentary`;
  }
  const [row] = await ex.insert(purchases).values({
    userId: user.id, email, kind: 'comp', status: 'active', source: 'comp',
    packageId: input.packageId, leagueId: input.leagueId, label, amount: 0,
    accessUntil: input.until, note: input.note, createdBy: input.createdBy,
  }).returning();
  return row;
}

/** End a gift (or any purchase without Stripe behind it) now. */
export async function endNow(purchaseId: number, ex: Executor = db): Promise<void> {
  const now = new Date();
  await ex.update(purchases).set({ status: 'expired', accessUntil: now, cancelAtPeriodEnd: false, canceledAt: now, updatedAt: now })
    .where(and(eq(purchases.id, purchaseId), inArray(purchases.status, ['active', 'trialing', 'past_due', 'canceled', 'pending'])));
}

/** A person's purchases, newest first, with their payments. */
export async function purchasesForUser(userId: number) {
  const list = await db.select().from(purchases).where(eq(purchases.userId, userId)).orderBy(desc(purchases.createdAt), desc(purchases.id));
  const pays = list.length
    ? await db.select().from(payments).where(inArray(payments.purchaseId, list.map(p => p.id))).orderBy(desc(payments.occurredAt))
    : [];
  return { purchases: list, payments: pays };
}


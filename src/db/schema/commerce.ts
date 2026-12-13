// Packages: what the platform sells. A package gives access (live video, replays, premium
// stats...) to a set of leagues, or to every league. People buy a package at one of its prices
// (monthly, yearly, or once for a number of days or until a date). A league can also sell
// single-game passes. Every sale or gift is a purchase; money in and out is in payments.
import { sql } from 'drizzle-orm';
import {
  boolean, date, index, integer, pgTable, primaryKey, text, uniqueIndex,
} from 'drizzle-orm/pg-core';
import { createdAt, id, ts, updatedAt } from './_helpers';
import type { PackageFeature } from './types';
import { leagues } from './leagues';
import { users } from './platform';
import { games } from './hockey';

export const packages = pgTable('packages', {
  id: id(),
  slug: text().notNull(),
  name: text().notNull(),
  tagline: text(),
  description: text(),
  imageKey: text(),
  /** draft: being set up | active: on sale | archived: not sold any more (buyers keep access) */
  status: text().notNull().default('draft'),
  /** public: on the packages page | unlisted: only by its link */
  visibility: text().notNull().default('public'),
  /** selected: the leagues in package_leagues | all: every league, including ones added later */
  scope: text().notNull().default('selected'),
  /** a league's own package (that league only); empty for the platform's packages */
  ownerLeagueId: integer().references(() => leagues.id, { onDelete: 'cascade' }),
  features: text().array().$type<PackageFeature[]>().notNull().default(sql`'{live,replays}'::text[]`),
  /** a ribbon on the packages page: "Best value" */
  highlight: text(),
  sortOrder: integer().notNull().default(0),
  stripeProductId: text(),
  stripeMode: text(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, t => [uniqueIndex('packages_slug_key').on(t.slug), index('packages_status_idx').on(t.status)]);

export const packageLeagues = pgTable('package_leagues', {
  packageId: integer().notNull().references(() => packages.id, { onDelete: 'cascade' }),
  leagueId: integer().notNull().references(() => leagues.id, { onDelete: 'cascade' }),
}, t => [primaryKey({ columns: [t.packageId, t.leagueId] }), index('package_leagues_league_idx').on(t.leagueId)]);

/**
 * A way to buy a package.
 * recurring: every `intervalCount` month(s) or year(s) until cancelled, optionally after a free trial.
 * one_time: paid once, for `accessDays` days or until `accessUntil` (a season pass).
 */
export const packagePrices = pgTable('package_prices', {
  id: id(),
  packageId: integer().notNull().references(() => packages.id, { onDelete: 'cascade' }),
  label: text().notNull(),
  kind: text().notNull(), // recurring | one_time
  interval: text(), // month | year (recurring)
  intervalCount: integer().notNull().default(1),
  /** in the currency's smallest unit (cents) */
  amount: integer().notNull(),
  currency: text().notNull().default('cad'),
  accessDays: integer(),
  accessUntil: date(),
  trialDays: integer(),
  active: boolean().notNull().default(true),
  sortOrder: integer().notNull().default(0),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, t => [index('package_prices_package_idx').on(t.packageId)]);

/**
 * A purchase gives one person access until `accessUntil` (empty: no end).
 * kind: subscription | one_time | game_pass | comp (given by the office)
 * status: pending | active | trialing | past_due | canceled | expired | refunded | failed
 * Access is given while status is active, trialing, past_due or canceled (a cancelled
 * subscription plays until the end of the time paid for) and now is before accessUntil.
 */
export const purchases = pgTable('purchases', {
  id: id(),
  userId: integer().references(() => users.id, { onDelete: 'set null' }),
  /** who bought it, kept for the sales records when the account is deleted */
  email: text().notNull(),
  kind: text().notNull(),
  status: text().notNull(),
  source: text().notNull(), // stripe | comp | demo
  packageId: integer().references(() => packages.id, { onDelete: 'set null' }),
  priceId: integer().references(() => packagePrices.id, { onDelete: 'set null' }),
  /** a game pass: the game and its league */
  leagueId: integer().references(() => leagues.id, { onDelete: 'set null' }),
  gameId: integer().references(() => games.id, { onDelete: 'set null' }),
  /** what it was sold as: "All-Access · Monthly" */
  label: text().notNull(),
  amount: integer().notNull().default(0),
  currency: text().notNull().default('cad'),
  startsAt: ts().notNull().defaultNow(),
  accessUntil: ts(),
  /** a subscription: the end of the period paid for, and whether it stops there */
  currentPeriodEnd: ts(),
  cancelAtPeriodEnd: boolean().notNull().default(false),
  canceledAt: ts(),
  stripeCheckoutId: text(),
  stripeSubscriptionId: text(),
  stripePaymentIntentId: text(),
  stripeCustomerId: text(),
  stripeMode: text(),
  promoCode: text(),
  /** the office's note: why a pass was given or refunded */
  note: text(),
  createdBy: integer().references(() => users.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, t => [
  uniqueIndex('purchases_checkout_key').on(t.stripeCheckoutId),
  index('purchases_user_idx').on(t.userId, t.status),
  index('purchases_subscription_idx').on(t.stripeSubscriptionId),
  index('purchases_payment_intent_idx').on(t.stripePaymentIntentId),
  index('purchases_package_idx').on(t.packageId, t.status),
  index('purchases_created_idx').on(t.createdAt),
]);

/** Money in (charge) and out (refund), one row per Stripe invoice, payment or refund. */
export const payments = pgTable('payments', {
  id: id(),
  purchaseId: integer().references(() => purchases.id, { onDelete: 'set null' }),
  userId: integer().references(() => users.id, { onDelete: 'set null' }),
  packageId: integer().references(() => packages.id, { onDelete: 'set null' }),
  leagueId: integer().references(() => leagues.id, { onDelete: 'set null' }),
  kind: text().notNull(), // charge | refund
  /** always positive; a refund takes it away */
  amount: integer().notNull(),
  currency: text().notNull(),
  stripeRef: text(),
  description: text(),
  occurredAt: ts().notNull().defaultNow(),
  createdAt: createdAt(),
}, t => [
  uniqueIndex('payments_stripe_ref_key').on(t.stripeRef),
  index('payments_occurred_idx').on(t.occurredAt),
  index('payments_purchase_idx').on(t.purchaseId),
]);

/** Discount codes, kept in step with Stripe (a coupon and its promotion code). */
export const promoCodes = pgTable('promo_codes', {
  id: id(),
  code: text().notNull(),
  description: text(),
  percentOff: integer(),
  amountOff: integer(),
  currency: text(),
  duration: text().notNull().default('once'), // once | repeating | forever
  durationMonths: integer(),
  maxRedemptions: integer(),
  expiresAt: ts(),
  /** packages it applies to; empty: every package */
  packageIds: integer().array().notNull().default(sql`'{}'::integer[]`),
  active: boolean().notNull().default(true),
  stripeCouponId: text(),
  stripePromotionCodeId: text(),
  stripeMode: text(),
  timesRedeemed: integer().notNull().default(0),
  createdBy: integer().references(() => users.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
}, t => [uniqueIndex('promo_codes_code_key').on(sql`upper(${t.code})`)]);

/** Stripe notices already handled, so each is handled once. */
export const stripeEvents = pgTable('stripe_events', {
  id: text().primaryKey(),
  type: text().notNull(),
  receivedAt: createdAt(),
  processedAt: ts(),
  error: text(),
});

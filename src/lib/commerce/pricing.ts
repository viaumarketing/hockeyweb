// Prices, periods and promo codes: plain functions, no database, so the store, checkout, the
// webhook and the reports all agree (and the tests can check them).
import { addDays, formatDay, localParts, zonedToUtc } from '@/lib/dates';
import { formatMoney } from '@/lib/money';

export interface PriceLike {
  kind: string; // recurring | one_time
  interval: string | null; // month | year
  intervalCount: number;
  amount: number;
  currency: string;
  accessDays: number | null;
  /** YYYY-MM-DD: access ends when this day ends (in the platform's time zone) */
  accessUntil: string | null;
  trialDays: number | null;
  active?: boolean;
}

export const INTERVALS = ['month', 'year'] as const;
export type Interval = (typeof INTERVALS)[number];

/** A subscription still plays this long past the end of its period while the renewal arrives. */
export const RENEWAL_GRACE_MS = 24 * 3_600_000;
/** Stripe's smallest charge is about 50 cents. */
export const MIN_AMOUNT = 50;
export const MAX_AMOUNT = 1_000_000;

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** start + count months/years, keeping the day of the month where it exists (Jan 31 + 1 month = Feb 28). */
export function addInterval(start: Date, interval: string | null, count = 1): Date {
  const d = new Date(start.getTime());
  const months = (interval === 'year' ? 12 : 1) * Math.max(1, count || 1);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d;
}

/** "per month", "per year", "every 3 months", "one payment" */
export function cadenceLabel(p: Pick<PriceLike, 'kind' | 'interval' | 'intervalCount'>): string {
  if (p.kind !== 'recurring') return 'one payment';
  const n = Math.max(1, p.intervalCount || 1);
  const unit = p.interval === 'year' ? 'year' : 'month';
  return n === 1 ? `per ${unit}` : `every ${n} ${unit}s`;
}

/** "/mo", "/yr", "/3 mo" for compact prices */
export function cadenceShort(p: Pick<PriceLike, 'kind' | 'interval' | 'intervalCount'>): string {
  if (p.kind !== 'recurring') return '';
  const n = Math.max(1, p.intervalCount || 1);
  const unit = p.interval === 'year' ? 'yr' : 'mo';
  return n === 1 ? `/${unit}` : `/${n} ${unit}`;
}

/** "$14.99/mo" · "$79.99" */
export function priceTag(p: PriceLike): string {
  return `${formatMoney(p.amount, p.currency)}${cadenceShort(p)}`;
}

/** The time one payment buys, in words: "Renews every month until you cancel", "Until Apr 30, 2027", "120 days" */
export function accessLabel(p: PriceLike): string {
  if (p.kind === 'recurring') {
    const n = Math.max(1, p.intervalCount || 1);
    const unit = p.interval === 'year' ? 'year' : 'month';
    return n === 1 ? `Renews every ${unit} until you cancel` : `Renews every ${n} ${unit}s until you cancel`;
  }
  if (p.accessUntil) return `Access until ${formatDay(p.accessUntil, 'medium').replace(/^\w+, /, '')}`;
  if (p.accessDays) return `${plural(p.accessDays, 'day')} of access`;
  return 'One payment';
}

/** "7-day free trial", or null */
export function trialLabel(p: Pick<PriceLike, 'kind' | 'trialDays'>): string | null {
  return p.kind === 'recurring' && p.trialDays && p.trialDays > 0 ? `${p.trialDays}-day free trial` : null;
}

/** When access bought once ends: the end of the accessUntil day in tz, or start + accessDays. Null: no end. */
export function oneTimeAccessEnd(p: Pick<PriceLike, 'accessDays' | 'accessUntil'>, start: Date, tz: string): Date | null {
  if (p.accessUntil) return zonedToUtc(addDays(p.accessUntil, 1), '00:00', tz);
  if (p.accessDays && p.accessDays > 0) return new Date(start.getTime() + p.accessDays * 86_400_000);
  return null;
}

/** A price people can buy now (a season pass stops selling once its season is over). */
export function priceOnSale(p: PriceLike, tz: string, now = Date.now()): boolean {
  if (p.active === false) return false;
  if (p.amount < MIN_AMOUNT && !(p.kind === 'recurring' && p.trialDays)) return false;
  if (p.kind === 'recurring') return p.interval === 'month' || p.interval === 'year';
  if (p.accessUntil) {
    const end = oneTimeAccessEnd(p, new Date(now), tz);
    return !!end && end.getTime() > now;
  }
  return !!p.accessDays && p.accessDays > 0;
}

/** Roughly what a price costs a month, in cents (to compare prices and to count recurring revenue). */
export function monthlyEquivalent(p: Pick<PriceLike, 'kind' | 'interval' | 'intervalCount' | 'amount' | 'accessDays'>): number | null {
  if (p.kind === 'recurring') {
    const months = (p.interval === 'year' ? 12 : 1) * Math.max(1, p.intervalCount || 1);
    return Math.round(p.amount / months);
  }
  if (p.accessDays && p.accessDays > 0) return Math.round(p.amount / (p.accessDays / 30.4375));
  return null;
}

/** A price as the editors save it. */
export interface PriceDraft extends PriceLike {
  label: string;
}

/** What's wrong with a price before it's saved (Stripe's limits included): the field and why, or null. */
export function priceProblem(p: PriceDraft): { field: string; error: string } | null {
  if (!p.label.trim()) return { field: 'label', error: 'Name the price: "Monthly", "Season pass"' };
  if (!Number.isInteger(p.amount) || p.amount < MIN_AMOUNT) {
    return { field: 'amount', error: `At least ${formatMoney(MIN_AMOUNT, p.currency)}, Stripe's smallest charge` };
  }
  if (p.amount > MAX_AMOUNT) return { field: 'amount', error: `At most ${formatMoney(MAX_AMOUNT, p.currency)}` };
  if (p.kind === 'recurring') {
    if (p.interval !== 'month' && p.interval !== 'year') return { field: 'interval', error: 'Choose months or years' };
    const months = (p.interval === 'year' ? 12 : 1) * p.intervalCount;
    if (!Number.isInteger(p.intervalCount) || p.intervalCount < 1 || months > 12) {
      return { field: 'intervalCount', error: 'A subscription renews at least once a year' };
    }
    if (p.trialDays != null && (!Number.isInteger(p.trialDays) || p.trialDays < 1 || p.trialDays > 365)) {
      return { field: 'trialDays', error: 'A free trial is 1 to 365 days' };
    }
    return null;
  }
  if (p.kind !== 'one_time') return { field: 'kind', error: 'Choose a subscription or one payment' };
  if (p.trialDays) return { field: 'trialDays', error: 'Only subscriptions have free trials' };
  if (p.accessDays && p.accessUntil) return { field: 'accessDays', error: 'Give the days of access or the last day, not both' };
  if (p.accessUntil) return /^\d{4}-\d{2}-\d{2}$/.test(p.accessUntil) ? null : { field: 'accessUntil', error: 'Pick the last day' };
  if (!p.accessDays) return { field: 'accessDays', error: 'Give the days of access, or the last day' };
  if (!Number.isInteger(p.accessDays) || p.accessDays < 1 || p.accessDays > 3660) return { field: 'accessDays', error: '1 to 3,660 days' };
  return null;
}

/** For each price, how much it saves against the package's dearest-per-month recurring price ("Save 33%"). */
export function savings<T extends PriceLike & { id: number }>(prices: T[]): Map<number, number> {
  const out = new Map<number, number>();
  const recurring = prices.filter(p => p.kind === 'recurring');
  const base = Math.max(0, ...recurring.map(p => monthlyEquivalent(p) || 0));
  if (!base) return out;
  for (const p of recurring) {
    const m = monthlyEquivalent(p) || 0;
    const pct = Math.round((1 - m / base) * 100);
    if (pct >= 5) out.set(p.id, pct);
  }
  return out;
}

/** "Dec 13, 2026" in a time zone, for dates people see. */
export function shortDate(at: Date | number | null | undefined, tz: string): string {
  if (at == null) return '';
  return formatDay(localParts(at, tz).date, 'medium').replace(/^\w+, /, '');
}

// ---------------------------------------------------------------------------------------------
// Promo codes

export interface PromoLike {
  code: string;
  percentOff: number | null;
  amountOff: number | null;
  currency: string | null;
  duration: string; // once | repeating | forever
  durationMonths: number | null;
  maxRedemptions: number | null;
  expiresAt: Date | null;
  packageIds: number[];
  active: boolean;
  timesRedeemed: number;
}

/** Codes are kept and compared in capitals: "faceoff20" is FACEOFF20. Null when it can't be a code. */
export function normalizePromoCode(s: unknown): string | null {
  const c = String(s ?? '').trim().toUpperCase();
  return /^[A-Z0-9][A-Z0-9_-]{2,39}$/.test(c) ? c : null;
}

/** Why a code can't be used for this purchase, or null when it can. */
export function promoProblem(
  promo: PromoLike | null | undefined,
  ctx: { packageId: number | null; currency: string; recurring: boolean; now?: number },
): string | null {
  const now = ctx.now ?? Date.now();
  if (!promo || !promo.active) return "That code isn't valid.";
  if (promo.expiresAt && promo.expiresAt.getTime() <= now) return 'That code has expired.';
  if (promo.maxRedemptions != null && promo.timesRedeemed >= promo.maxRedemptions) return 'That code has been used up.';
  if (promo.packageIds.length && (ctx.packageId == null || !promo.packageIds.includes(ctx.packageId))) return "That code doesn't apply to this package.";
  if (promo.amountOff != null && promo.currency && promo.currency.toLowerCase() !== ctx.currency.toLowerCase()) {
    return "That code doesn't apply to prices in this currency.";
  }
  if (promo.duration === 'repeating' && !promo.durationMonths) return "That code isn't valid.";
  return null;
}

/** The first payment with the code taken off (never below zero). */
export function applyPromo(amount: number, promo: Pick<PromoLike, 'percentOff' | 'amountOff'> | null | undefined): number {
  if (!promo) return amount;
  let a = amount;
  if (promo.percentOff) a = Math.round(a * (1 - Math.min(100, Math.max(0, promo.percentOff)) / 100));
  if (promo.amountOff) a -= promo.amountOff;
  return Math.max(0, a);
}

/** "20% off the first payment", "$5.00 off for 3 months", "15% off every payment" */
export function promoLabel(promo: Pick<PromoLike, 'percentOff' | 'amountOff' | 'currency' | 'duration' | 'durationMonths'>): string {
  const off = promo.percentOff ? `${promo.percentOff}% off` : `${formatMoney(promo.amountOff || 0, promo.currency || 'cad')} off`;
  if (promo.duration === 'forever') return `${off} every payment`;
  if (promo.duration === 'repeating' && promo.durationMonths) return `${off} for ${plural(promo.durationMonths, 'month')}`;
  return `${off} the first payment`;
}

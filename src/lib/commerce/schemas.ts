// The store's forms (packages, prices, promo codes, gifts), read the same way by the platform
// console and the league offices.
import { z } from 'zod';
import type { PackageFeature } from '@/db/schema/types';
import { addDays, zonedToUtc } from '@/lib/dates';
import { f } from '@/lib/forms';
import { CURRENCIES } from '@/lib/money';
import type { PackageInput, PriceInput } from './editor';
import { normalizePromoCode } from './pricing';
import type { PromoInput } from './promos';

const list = () => z.union([z.string(), z.array(z.string())]).optional().transform(v => (v == null ? [] : Array.isArray(v) ? v : [v]));

/** "14.99", "$14", "1,250.00" or "14,99" → cents. */
export function parseAmount(raw: string): number | null {
  let s = raw.replace(/[$\s]/g, '');
  s = /,\d{3}(?!\d)/.test(s) ? s.replace(/,/g, '') : s.replace(',', '.');
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(s)) return null;
  return Math.round(Number.parseFloat(s) * 100);
}

const amount = (label = 'an amount') => z.string().trim().transform((v, ctx) => {
  const cents = parseAmount(v);
  if (cents == null) {
    ctx.addIssue({ code: 'custom', message: `Enter ${label} like 14.99` });
    return z.NEVER;
  }
  return cents;
});
const optAmount = () => z.string().trim().optional().transform((v, ctx) => {
  if (!v) return null;
  const cents = parseAmount(v);
  if (cents == null) {
    ctx.addIssue({ code: 'custom', message: 'Enter an amount like 5.00' });
    return z.NEVER;
  }
  return cents;
});

/** The end of a day in the platform's time zone (a pass or a code "until Apr 30" lasts all of Apr 30). */
export const endOfDay = (day: string, tz: string) => zonedToUtc(addDays(day, 1), '00:00', tz);

export const PackageSchema = z.object({
  name: f.required('The name', 80),
  slug: z.string().trim().toLowerCase().min(1, 'Give it an address').max(60, 'At most 60 characters'),
  tagline: f.optional(140),
  description: f.optional(4000),
  status: z.enum(['draft', 'active', 'archived'], { message: 'Choose where it stands' }),
  visibility: z.enum(['public', 'unlisted']).default('public'),
  scope: z.enum(['selected', 'all']).default('selected'),
  features: list(),
  highlight: f.optional(30),
  sortOrder: f.optInt(-1000, 1000),
  leagueIds: f.ids(),
});

export function packageInput(d: z.infer<typeof PackageSchema>): PackageInput {
  return { ...d, features: d.features as PackageFeature[], sortOrder: d.sortOrder ?? 0 };
}

export const PriceSchema = z.object({
  label: f.required('The name', 60),
  kind: z.enum(['recurring', 'one_time'], { message: 'Choose a subscription or one payment' }),
  amount: amount(),
  currency: z.enum(CURRENCIES, { message: 'Choose a currency' }),
  interval: z.enum(['month', 'year']).optional(),
  intervalCount: f.optInt(1, 12),
  trialDays: f.optInt(1, 365),
  ends: z.enum(['days', 'date']).optional(),
  accessDays: f.optInt(1, 3660),
  accessUntil: f.optDay(),
  active: f.bool(),
  sortOrder: f.optInt(-1000, 1000),
});

export function priceInput(d: z.infer<typeof PriceSchema>): PriceInput {
  const recurring = d.kind === 'recurring';
  return {
    label: d.label, kind: d.kind, amount: d.amount, currency: d.currency,
    interval: recurring ? d.interval ?? 'month' : null,
    intervalCount: recurring ? d.intervalCount ?? 1 : 1,
    trialDays: recurring ? d.trialDays : null,
    accessDays: !recurring && d.ends !== 'date' ? d.accessDays : null,
    accessUntil: !recurring && d.ends === 'date' ? d.accessUntil : null,
    active: d.active, sortOrder: d.sortOrder ?? 0,
  };
}

export const PromoSchema = z.object({
  code: z.string().trim().transform((v, ctx) => {
    const c = normalizePromoCode(v);
    if (!c) {
      ctx.addIssue({ code: 'custom', message: 'Use 3 to 40 letters, digits, dashes or underscores' });
      return z.NEVER;
    }
    return c;
  }),
  description: f.optional(200),
  type: z.enum(['percent', 'amount'], { message: 'Choose a percentage or an amount off' }),
  percentOff: f.optInt(1, 100),
  amountOff: optAmount(),
  currency: z.enum(CURRENCIES).optional(),
  duration: z.enum(['once', 'repeating', 'forever'], { message: 'Choose how long it lasts' }),
  durationMonths: f.optInt(1, 36),
  maxRedemptions: f.optInt(1, 1_000_000),
  expiresOn: f.optDay(),
  packageIds: f.ids(),
  active: f.bool(),
}).superRefine((d, ctx) => {
  if (d.type === 'percent' && !d.percentOff) ctx.addIssue({ code: 'custom', path: ['percentOff'], message: 'Give the percentage off (1 to 100)' });
  if (d.type === 'amount' && !d.amountOff) ctx.addIssue({ code: 'custom', path: ['amountOff'], message: 'Give the amount off' });
  if (d.duration === 'repeating' && !d.durationMonths) ctx.addIssue({ code: 'custom', path: ['durationMonths'], message: 'Give the number of months' });
});

export function promoInput(d: z.infer<typeof PromoSchema>, tz: string): PromoInput {
  const pct = d.type === 'percent';
  return {
    code: d.code, description: d.description,
    percentOff: pct ? d.percentOff : null,
    amountOff: pct ? null : d.amountOff,
    currency: pct ? null : d.currency ?? 'cad',
    duration: d.duration,
    durationMonths: d.duration === 'repeating' ? d.durationMonths : null,
    maxRedemptions: d.maxRedemptions,
    expiresAt: d.expiresOn ? endOfDay(d.expiresOn, tz) : null,
    packageIds: d.packageIds,
    active: d.active,
  };
}

/** Access given by the office: to a package ("pkg:12") or to one league's games ("league:3"). */
export const CompSchema = z.object({
  email: f.email(),
  target: z.string().regex(/^(pkg|league):\d+$/, 'Choose what they get'),
  until: f.optDay(),
  note: f.optional(300),
  notify: f.bool(),
});

export function compTarget(target: string): { packageId: number | null; leagueId: number | null } {
  const [kind, id] = target.split(':');
  return kind === 'pkg' ? { packageId: Number(id), leagueId: null } : { packageId: null, leagueId: Number(id) };
}

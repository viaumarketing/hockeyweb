// Emails about a league's plan, from the platform (its name and colours) to whoever handles the
// league's billing: the billing contact, the person who signed up, and the league's admins.
import 'server-only';
import { and, asc, eq, isNotNull } from 'drizzle-orm';
import { db } from '@/db';
import { leagueBilling, leagueInvoices, leagueMembers, users } from '@/db/schema';
import { getGeneralSettings, platformName } from '@/lib/commerce/settings';
import { shortDate } from '@/lib/commerce/pricing';
import { env } from '@/lib/env';
import { getLeagueById } from '@/lib/leagues';
import { sendMail } from '@/lib/mail';
import { formatMoney } from '@/lib/money';
import { planById } from './plans';

/** Who hears about a league's plan: its billing contact, the person who signed up, its admins (at most five). */
export async function billingRecipients(leagueId: number): Promise<string[]> {
  const [b] = await db.select({ email: leagueBilling.billingEmail, signup: leagueBilling.signupUserId }).from(leagueBilling).where(eq(leagueBilling.leagueId, leagueId)).limit(1);
  const out: string[] = [];
  const add = (e: string | null | undefined) => {
    const x = (e || '').trim().toLowerCase();
    if (x && !out.includes(x)) out.push(x);
  };
  add(b?.email);
  if (b?.signup) {
    const [u] = await db.select({ email: users.email }).from(users).where(eq(users.id, b.signup)).limit(1);
    add(u?.email);
  }
  const admins = await db.select({ email: users.email }).from(leagueMembers).innerJoin(users, eq(users.id, leagueMembers.userId))
    .where(and(eq(leagueMembers.leagueId, leagueId), eq(leagueMembers.role, 'admin'))).orderBy(asc(leagueMembers.id)).limit(5);
  for (const a of admins) add(a.email);
  return out.slice(0, 5);
}

async function toAll(leagueId: number, kind: string, build: (ctx: { league: NonNullable<Awaited<ReturnType<typeof getLeagueById>>>; platform: string; billingUrl: string; tz: string }) => {
  subject: string; heading: string; lines: string[]; button?: { label: string; url: string }; after?: string[];
}): Promise<number> {
  const league = await getLeagueById(leagueId);
  if (!league) return 0;
  const [platform, general, to] = await Promise.all([platformName(), getGeneralSettings(), billingRecipients(leagueId)]);
  const billingUrl = `${env.appUrl}/office/${league.slug}/billing`;
  const m = build({ league, platform, billingUrl, tz: general.timezone });
  const help = general.supportEmail ? [`Questions about your plan? Write to ${general.supportEmail}.`] : [];
  let sent = 0;
  for (const addr of to) {
    const id = await sendMail({ to: addr, kind, subject: m.subject, heading: m.heading, lines: m.lines, button: m.button, after: [...(m.after ?? []), ...help] });
    if (id) sent++;
  }
  return sent;
}

/** A league finished signing up. Also tells the platform's owners. */
export async function signupWelcome(leagueId: number): Promise<void> {
  const [b] = await db.select().from(leagueBilling).where(eq(leagueBilling.leagueId, leagueId)).limit(1);
  const [plan, league] = await Promise.all([planById(b?.planId), getLeagueById(leagueId)]);
  if (!league) return;
  const planText = plan ? `the ${plan.name} plan` : 'a plan';
  await toAll(leagueId, 'plan-welcome', ({ platform, tz }) => ({
    subject: `Welcome to ${platform}: ${league.name} is ready to set up`,
    heading: `${league.name} is on ${platform}`,
    lines: [
      `Thanks for choosing ${planText}.`,
      b?.status === 'trialing' && b.trialEndsAt
        ? `Your free trial runs until ${shortDate(b.trialEndsAt, tz)}. The first year is charged then, unless you stop it from Plan & billing.`
        : b?.currentPeriodEnd ? `Your plan renews on ${shortDate(b.currentPeriodEnd, tz)}.` : '',
      'Your league site stays hidden while you set it up. In the league office: add your teams and their rosters, build the schedule, choose your colours and logo, and invite your staff. Then make the site public from the office dashboard.',
    ].filter(Boolean),
    button: { label: 'Open the league office', url: `${env.appUrl}/office/${league.slug}` },
  }));
  await notifyOwners(`New league: ${league.name}`, [
    `${league.name} signed up for ${planText}${b?.status === 'trialing' ? ' (free trial)' : ''}.`,
  ], `${env.appUrl}/admin/leagues/${leagueId}`);
}

/** A payment went through: the receipt, with Stripe's invoice when there is one. */
export async function planReceipt(leagueId: number, invoiceId: number): Promise<void> {
  const [inv] = await db.select().from(leagueInvoices).where(eq(leagueInvoices.id, invoiceId)).limit(1);
  if (!inv) return;
  const plan = await planById(inv.planId);
  await toAll(leagueId, 'plan-receipt', ({ league, tz, billingUrl }) => ({
    subject: `Receipt: ${league.name}${plan ? `, ${plan.name} plan` : ''}`,
    heading: 'Payment received',
    lines: [
      `We received ${formatMoney(inv.amount, inv.currency)} for ${league.name}${plan ? `'s ${plan.name} plan` : ''}.`,
      inv.periodEnd ? `It covers the plan until ${shortDate(inv.periodEnd, tz)}.` : '',
      inv.number ? `Invoice ${inv.number}.` : '',
      inv.source === 'demo' ? 'This was the demo checkout: no card was charged.' : '',
    ].filter(Boolean),
    button: inv.hostedUrl ? { label: 'See the invoice', url: inv.hostedUrl } : { label: 'Plan & billing', url: billingUrl },
  }));
}

/** A renewal payment failed (told once per invoice; Stripe keeps retrying). */
export async function paymentFailed(leagueId: number): Promise<void> {
  await toAll(leagueId, 'plan-payment-failed', ({ league, platform, billingUrl }) => ({
    subject: `Action needed: ${league.name}'s ${platform} plan couldn't be renewed`,
    heading: "We couldn't take the payment",
    lines: [
      `The card on file for ${league.name} was declined when its plan renewed.`,
      'Stripe will try again over the next few days. Update the card now to keep the league office and the site running without a break.',
    ],
    button: { label: 'Update the card', url: billingUrl },
  }));
}

/** About a month before a yearly renewal (a plan paid by card), or before a plan paid outside Stripe runs out. */
export async function renewalNotice(leagueId: number): Promise<number> {
  const [b] = await db.select().from(leagueBilling).where(eq(leagueBilling.leagueId, leagueId)).limit(1);
  if (!b?.currentPeriodEnd) return 0;
  const plan = await planById(b.planId);
  const byCard = b.source === 'stripe' || b.source === 'demo';
  return toAll(leagueId, 'plan-renewal', ({ league, tz, billingUrl }) => ({
    subject: byCard ? `${league.name}'s plan renews on ${shortDate(b.currentPeriodEnd, tz)}` : `${league.name}'s plan runs out on ${shortDate(b.currentPeriodEnd, tz)}`,
    heading: byCard ? 'Your plan renews soon' : 'Time to renew',
    lines: byCard
      ? [
        `${league.name}'s ${plan ? `${plan.name} ` : ''}plan renews on ${shortDate(b.currentPeriodEnd, tz)} for ${formatMoney(b.amount, b.currency)}, charged to the card on file.`,
        'Nothing to do if that suits you. To change plans, update the card or stop the renewal, open Plan & billing.',
      ]
      : [
        `${league.name}'s plan is paid through ${shortDate(b.currentPeriodEnd, tz)}.`,
        'Renew before then to keep the league office and the site running: pay by card from Plan & billing, or write to us for an invoice.',
      ],
    button: { label: 'Plan & billing', url: billingUrl },
  }));
}

/** A few days before a free trial ends and the first year is charged. */
export async function trialEnding(leagueId: number): Promise<number> {
  const [b] = await db.select().from(leagueBilling).where(eq(leagueBilling.leagueId, leagueId)).limit(1);
  if (!b?.trialEndsAt) return 0;
  const plan = await planById(b.planId);
  const byCard = b.source === 'stripe' || b.source === 'demo';
  return toAll(leagueId, 'plan-trial', ({ league, tz, billingUrl }) => ({
    subject: `${league.name}'s free trial ends on ${shortDate(b.trialEndsAt, tz)}`,
    heading: 'Your free trial ends soon',
    lines: byCard
      ? [
        `The free trial of ${plan ? `the ${plan.name} plan` : 'your plan'} ends on ${shortDate(b.trialEndsAt, tz)}. The first year, ${formatMoney(b.amount, b.currency)}, is charged to the card on file then.`,
        "To keep going, there's nothing to do. To change plans or stop before you're charged, open Plan & billing.",
      ]
      : [
        `${league.name}'s free trial ends on ${shortDate(b.trialEndsAt, tz)}.`,
        'Choose a plan and add a card from Plan & billing to keep the league office and the site running.',
      ],
    button: { label: 'Plan & billing', url: billingUrl },
  }));
}

/** The plan ended: how long the office and site keep working, and how to renew. */
export async function planEnded(leagueId: number, graceEndsAt: Date): Promise<number> {
  return toAll(leagueId, 'plan-ended', ({ league, platform, tz, billingUrl }) => ({
    subject: `${league.name}'s ${platform} plan has ended`,
    heading: 'Your plan has ended',
    lines: [
      `${league.name}'s plan has ended.`,
      `The league office and the site keep working until ${shortDate(graceEndsAt, tz)}. After that, the office opens on Plan & billing only and the public site is paused until the plan is renewed. Nothing is deleted.`,
    ],
    button: { label: 'Renew the plan', url: billingUrl },
  }));
}

/** The platform's owners (and its support address) hear about sign-ups. */
export async function notifyOwners(subject: string, lines: string[], url: string): Promise<void> {
  const owners = await db.select({ email: users.email }).from(users).where(and(isNotNull(users.platformRole), eq(users.platformRole, 'owner'))).limit(5);
  const { supportEmail } = await getGeneralSettings();
  const to = [...new Set([...owners.map(o => o.email.toLowerCase()), ...(supportEmail ? [supportEmail.toLowerCase()] : [])])];
  for (const addr of to) {
    await sendMail({ to: addr, kind: 'console', subject, heading: subject, lines, button: { label: 'Open in the console', url } })
      .catch(err => console.error('[plans] owner notice:', (err as Error).message));
  }
}

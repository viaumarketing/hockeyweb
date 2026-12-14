// Registration emails. To the person who signed up: received, approved (with a link to pay when
// a spot opened for them on the waiting list), on the waiting list, declined, cancelled, each with
// what they paid and any refund, in their language (their account's, else the league's). To the
// league's admins, in English like the rest of the office: an office alert about a new sign-up
// (once per sign-up; they turn these off with their other office alerts).
import 'server-only';
import { and, desc, eq } from 'drizzle-orm';
import { db } from '@/db';
import { leagues, payments, purchases, registrationForms, registrations, teams, users } from '@/db/schema';
import { env } from '@/lib/env';
import { translator, type Locale } from '@/lib/i18n';
import { mailLocale } from '@/lib/i18n/server';
import { sendMail } from '@/lib/mail';
import { formatMoney } from '@/lib/money';
import { adminsOf, leagueStaff, toStaff } from '@/lib/people/staff-alerts';
import { stampText } from '@/lib/site/i18n';
import { teamName } from '@/lib/text';
import { officeSignupPath, signupPath } from './paths';
import { paymentDue } from './rules';

export type SignupEmail = 'received' | 'approved' | 'waitlist' | 'declined' | 'cancelled';

async function factsOf(signupId: number) {
  const [row] = await db.select({
    r: registrations,
    form: { id: registrationForms.id, slug: registrationForms.slug, title: registrationForms.title, fee: registrationForms.fee, currency: registrationForms.currency },
    league: { id: leagues.id, slug: leagues.slug, name: leagues.name, timezone: leagues.timezone, settings: leagues.settings },
    /** the language of the account's emails, when the person signed up signed in */
    userLocale: users.locale,
  }).from(registrations)
    .innerJoin(registrationForms, eq(registrationForms.id, registrations.formId))
    .innerJoin(leagues, eq(leagues.id, registrations.leagueId))
    .leftJoin(users, eq(users.id, registrations.userId))
    .where(eq(registrations.id, signupId)).limit(1);
  if (!row) return null;
  const purchase = row.r.purchaseId
    ? (await db.select({ source: purchases.source, status: purchases.status }).from(purchases).where(eq(purchases.id, row.r.purchaseId)).limit(1))[0] ?? null
    : null;
  const refunds = row.r.purchaseId
    ? await db.select({ amount: payments.amount, currency: payments.currency }).from(payments)
      .where(and(eq(payments.purchaseId, row.r.purchaseId), eq(payments.kind, 'refund'))).orderBy(desc(payments.occurredAt))
    : [];
  const team = row.r.teamId
    ? (await db.select({ city: teams.city, name: teams.name }).from(teams).where(eq(teams.id, row.r.teamId)).limit(1))[0] ?? null
    : null;
  return { ...row, purchase, refunded: refunds.reduce((s, x) => s + x.amount, 0), team };
}

const playerOf = (r: { firstName: string; lastName: string }) => `${r.firstName} ${r.lastName}`.trim();

/** An amount in this language: "$150.00" / "150,00 $". */
function moneyIn(locale: Locale, cents: number, currency: string): string {
  if (locale !== 'fr') return formatMoney(cents, currency);
  try {
    return new Intl.NumberFormat('fr-CA', { style: 'currency', currency: currency.toUpperCase(), minimumFractionDigits: 2, maximumFractionDigits: 2 }).format((Number(cents) || 0) / 100);
  } catch {
    return formatMoney(cents, currency);
  }
}

/** One email to the person who signed up. `message` is the office's own words (a decline's reason). */
export async function sendSignupEmail(signupId: number, kind: SignupEmail, opts: { message?: string | null; receipt?: boolean } = {}): Promise<void> {
  const f = await factsOf(signupId);
  if (!f) return;
  const { r, form, league } = f;
  const locale = mailLocale(f.userLocale, league.settings);
  const t = translator(locale);
  const player = playerOf(r);
  const url = `${env.appUrl}${signupPath(league.slug, form.slug, r.id)}`;
  const paid = r.paidAt && r.amount > 0 ? t('{amount}, paid {when}', { amount: moneyIn(locale, r.amount, r.currency), when: stampText(t, r.paidAt, league.timezone) }) : null;
  const demo = f.purchase?.source === 'demo';
  const vars = { form: form.title, player, league: league.name };
  const lines: string[] = [];
  let subject: string;
  let heading: string;
  let button = { label: t('See the registration'), url };

  switch (kind) {
    case 'received':
      subject = t('Registration received: {form}', vars);
      heading = t('The {league} has your registration', vars);
      lines.push(t('The league received {player}’s registration for {form}.', vars));
      lines.push(t('The league reviews each registration and emails you once it has decided.'));
      break;
    case 'approved':
      if (paymentDue(r)) {
        subject = t('A spot opened: {form}', vars);
        heading = t('A spot opened for {player}', vars);
        lines.push(t('The {league} approved {player}’s registration for {form}.', vars));
        lines.push(t('Pay the {amount} fee to keep the spot.', { amount: moneyIn(locale, r.amount, r.currency) }));
        button = { label: t('Pay the fee'), url };
      } else {
        subject = t('Registration approved: {form}', vars);
        heading = t('{player} is in', vars);
        lines.push(t('The {league} approved {player}’s registration for {form}.', vars));
        if (f.team) lines.push(t('Team: {team}.', { team: teamName(f.team) }));
        lines.push(t('The league will be in touch with what comes next.'));
      }
      break;
    case 'waitlist':
      subject = t('On the waiting list: {form}', vars);
      heading = t('{player} is on the waiting list', vars);
      lines.push(r.reviewedAt
        ? t('The {league} put {player}’s registration for {form} on the waiting list.', vars)
        : t('{form} is full, so {player} is on the waiting list.', vars));
      lines.push(r.amount > 0 && !r.paidAt
        ? t('If a spot opens, the league emails you a link to pay. Nothing has been charged.')
        : t('If a spot opens, the league emails you.'));
      break;
    case 'declined':
      subject = t('Registration declined: {form}', vars);
      heading = t('Your registration was declined');
      lines.push(t('The {league} declined {player}’s registration for {form}.', vars));
      break;
    default:
      subject = t('Registration cancelled: {form}', vars);
      heading = t('Your registration was cancelled');
      lines.push(t('The {league} cancelled {player}’s registration for {form}.', vars));
  }
  const message = String(opts.message ?? '').trim();
  if (message) lines.push(t('A message from the league: {message}', { message }));
  if (paid) lines.push(t('Fee: {paid}.', { paid }));
  if (f.refunded > 0) {
    const amount = moneyIn(locale, f.refunded, r.currency);
    lines.push(demo ? t('Refunded: {amount}.', { amount }) : t('Refunded: {amount}. A refund takes 5 to 10 days to show on your card.', { amount }));
  }
  if (demo && (paid || f.refunded > 0)) lines.push(t('This was the demo checkout: no card was charged.'));
  await sendMail({
    to: r.email,
    userId: r.userId,
    leagueId: league.id,
    kind: opts.receipt ? 'receipt' : 'registration',
    subject,
    heading,
    lines,
    button,
    after: [t('You get this because you registered {player} on the {league}’s website.', vars)],
    locale,
  });
}

/** The email when a registration fee is paid (the store's receipt, for kind registration): where the sign-up stands, and the payment. */
export async function sendRegistrationReceipt(purchaseId: number): Promise<void> {
  const [row] = await db.select({ id: registrations.id }).from(registrations).where(eq(registrations.purchaseId, purchaseId)).limit(1);
  if (!row) return;
  // the payment hook moves the sign-up along first; a second call changes nothing
  await (await import('./payments')).registrationPaid(purchaseId);
  const [r] = await db.select({ status: registrations.status }).from(registrations).where(eq(registrations.id, row.id)).limit(1);
  const kind: SignupEmail | null = r?.status === 'approved' ? 'approved' : r?.status === 'submitted' ? 'received' : r?.status === 'waitlist' ? 'waitlist' : null;
  if (kind) await sendSignupEmail(row.id, kind, { receipt: true });
}

/** The league's admins hear about a new sign-up (to review, approved by itself, or on the waiting list), once. */
export async function tellOffice(signupId: number): Promise<boolean> {
  const f = await factsOf(signupId);
  if (!f) return false;
  const { r, form, league } = f;
  const admins = adminsOf(await leagueStaff(league.id));
  if (!admins.length) return false;
  const player = playerOf(r);
  const lines = [
    r.status === 'approved' ? `The form approves sign-ups by itself, so ${player} is approved.`
      : r.status === 'waitlist' ? `The form is full, so ${player} is on the waiting list.`
        : 'The registration is waiting for your review.',
  ];
  if (r.paidAt && r.amount > 0) lines.push(`Fee paid: ${formatMoney(r.amount, r.currency)}${f.purchase?.source === 'demo' ? ' (demo checkout)' : ''}.`);
  return toStaff(admins, {
    key: `registration:${r.id}`,
    kind: 'office-registration',
    leagueId: league.id,
    subject: `New registration: ${player}, ${form.title}`,
    heading: `${player} registered for ${form.title}`,
    lines,
    button: { label: r.status === 'submitted' ? 'Review the registration' : 'See the registration', url: `${env.appUrl}${officeSignupPath(league.slug, form.id, r.id)}` },
  }, [r.userId]);
}

/** tellOffice, without letting a failed email stop what called it. */
export async function tellOfficeQuietly(signupId: number): Promise<void> {
  await tellOffice(signupId).catch(err => console.error('[registration] office alert:', (err as Error).message));
}

/** sendSignupEmail, without letting a failed email stop what called it. */
export async function emailQuietly(signupId: number, kind: SignupEmail, opts: { message?: string | null } = {}): Promise<void> {
  await sendSignupEmail(signupId, kind, opts).catch(err => console.error('[registration] email:', (err as Error).message));
}

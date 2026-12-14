// Online registration for a demo league: an open "Spring prospects camp" with a fee, a few questions
// and a waiver, and a dozen registrations in each state the office works with: to review, approved,
// one approved from the waiting list with its fee still to pay, the waiting list, a checkout left
// unfinished, and one declined and one cancelled, both refunded. The camp has 8 spots: 7 are taken,
// so the office can fill the last one from the waiting list. Payments are the demo checkout's (source
// demo: no card, no money). The people are made up: @example.com emails, 555 phone numbers, and
// no accounts. Runs after the league's season is in (outside the seed's transaction). Safe to run
// again: nothing is added when the league already has the camp's form.
import { and, asc, eq } from 'drizzle-orm';
import { db, type Tx } from '@/db';
import { leagues, payments, purchases, registrationForms, registrations, venues } from '@/db/schema';
import type { RegistrationQuestion, RegistrationWaiver } from '@/db/schema/types';
import { invalidateLeague } from '@/lib/cache';
import { addDays, dayOfWeek, formatDay, todayIn, zonedToUtc } from '@/lib/dates';
import { isMinor, standardQuestion, type Answers, type SignupStatus } from '@/lib/registration/rules';

export const DEMO_CAMP_SLUG = 'spring-prospects-camp';
const TITLE = 'Spring prospects camp';
const FEE = 17500;
const CURRENCY = 'cad';
const CAPACITY = 8;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const LEVELS = ['U18 AAA', 'U18 AA', 'U16 AAA', 'Junior B', 'High school', 'Other'];
const QUESTIONS: RegistrationQuestion[] = [
  standardQuestion('birthdate', true),
  standardQuestion('position', true),
  standardQuestion('shoots', false),
  standardQuestion('guardian', true),
  standardQuestion('emergency', true),
  standardQuestion('jersey', true),
  { id: 'q_level', label: 'Level played this season', type: 'select', options: LEVELS, required: true, custom: true },
  { id: 'q_billet', label: 'Needs a place to stay during the camp', type: 'checkbox', help: 'The league finds host families for players from out of town.', custom: true },
];
const WAIVER: RegistrationWaiver = {
  id: 'w_release',
  title: 'Assumption of risk and release',
  required: true,
  body: [
    'Hockey is a fast contact sport, and players can get hurt. I understand the risks of taking part in the camp and I accept them.',
    '',
    'I release the league, its coaches, staff and volunteers from claims for injury or loss during the camp, except where they are caused by their negligence. I agree to follow the coaches’ instructions and the league’s code of conduct.',
  ].join('\n'),
};

interface Person {
  first: string;
  last: string;
  /** years old on the day the form closes, and the birthday (MM-DD) */
  age: number;
  birthday: string;
  pos: 'C' | 'LW' | 'RW' | 'D' | 'G';
  shoots: 'Left' | 'Right';
  jersey: string;
  level: string;
  billet?: boolean;
  /** asked only for players under 18 */
  parent: { first: string; relation: string };
  status: SignupStatus;
  /** when the registration came in */
  daysAgo: number;
  paid: boolean;
  reviewedDaysAgo?: number;
  refundedDaysAgo?: number;
  note?: string;
}

const PEOPLE: Person[] = [
  { first: 'Liam', last: 'Gauthier', age: 16, birthday: '03-14', pos: 'C', shoots: 'Left', jersey: 'Adult M', level: 'U18 AAA', parent: { first: 'Nathalie', relation: 'Mother' }, status: 'approved', daysAgo: 19, paid: true, reviewedDaysAgo: 18 },
  { first: 'Owen', last: 'Fraser', age: 18, birthday: '01-09', pos: 'D', shoots: 'Right', jersey: 'Adult L', level: 'Junior B', billet: true, parent: { first: 'Colin', relation: 'Father' }, status: 'approved', daysAgo: 18, paid: true, reviewedDaysAgo: 17, note: 'Staying with a host family near the arena.' },
  { first: 'Dylan', last: 'Park', age: 21, birthday: '05-30', pos: 'LW', shoots: 'Left', jersey: 'Adult L', level: 'Other', parent: { first: 'Grace', relation: 'Mother' }, status: 'rejected', daysAgo: 17, paid: true, reviewedDaysAgo: 5, refundedDaysAgo: 5, note: 'Past the camp’s age limit. Fee refunded in full.' },
  { first: 'Mateo', last: 'Silva', age: 17, birthday: '07-22', pos: 'RW', shoots: 'Right', jersey: 'Adult M', level: 'U18 AA', parent: { first: 'Paula', relation: 'Mother' }, status: 'approved', daysAgo: 16, paid: true, reviewedDaysAgo: 15 },
  { first: 'Samuel', last: 'Roy', age: 16, birthday: '09-18', pos: 'C', shoots: 'Right', jersey: 'Adult S', level: 'U16 AAA', parent: { first: 'Marc', relation: 'Father' }, status: 'cancelled', daysAgo: 14, paid: true, reviewedDaysAgo: 3, refundedDaysAgo: 3, note: 'The family asked to cancel: a school trip that weekend. Refunded in full.' },
  { first: 'Ethan', last: 'Tremblay', age: 17, birthday: '11-02', pos: 'D', shoots: 'Left', jersey: 'Adult L', level: 'U18 AAA', parent: { first: 'Julie', relation: 'Mother' }, status: 'submitted', daysAgo: 12, paid: true },
  { first: 'Lucas', last: 'Martin', age: 18, birthday: '02-27', pos: 'LW', shoots: 'Left', jersey: 'Adult M', level: 'Junior B', billet: true, parent: { first: 'Sophie', relation: 'Mother' }, status: 'submitted', daysAgo: 11, paid: true },
  { first: 'Aiden', last: 'Brooks', age: 17, birthday: '06-05', pos: 'G', shoots: 'Left', jersey: 'Adult XL', level: 'U18 AA', parent: { first: 'Karen', relation: 'Mother' }, status: 'submitted', daysAgo: 10, paid: true },
  // the camp was full from here: the next three went on the waiting list
  { first: 'Noah', last: 'Kowalski', age: 16, birthday: '12-11', pos: 'RW', shoots: 'Right', jersey: 'Adult S', level: 'U16 AAA', parent: { first: 'Anna', relation: 'Mother' }, status: 'approved', daysAgo: 9, paid: false, reviewedDaysAgo: 4, note: 'From the waiting list, once a spot opened. Emailed a link to pay.' },
  { first: 'Jacob', last: 'Nguyen', age: 16, birthday: '08-24', pos: 'D', shoots: 'Left', jersey: 'Adult M', level: 'High school', parent: { first: 'Linh', relation: 'Mother' }, status: 'waitlist', daysAgo: 8, paid: false },
  { first: 'Carter', last: 'Wilson', age: 18, birthday: '04-03', pos: 'G', shoots: 'Right', jersey: 'Adult L', level: 'Junior B', billet: true, parent: { first: 'James', relation: 'Father' }, status: 'waitlist', daysAgo: 6, paid: false },
  // a spot opened again when one was cancelled: this one started and left at the payment step
  { first: 'Ryan', last: 'Murphy', age: 17, birthday: '10-15', pos: 'C', shoots: 'Left', jersey: 'Adult M', level: 'U18 AA', parent: { first: 'Kelly', relation: 'Mother' }, status: 'pending_payment', daysAgo: 2, paid: false },
];

export interface DemoRegistration {
  created: boolean;
  formId: number | null;
  registrations: number;
}

/**
 * The camp's form and its registrations, unless the league already has the form. `money: false` (a
 * public demo on a live site) records the paid registrations without purchases or payments, so no
 * pretend money reaches the platform's revenue reports.
 */
export async function seedDemoRegistration(leagueId: number, now: Date | number = Date.now(), opts: { money?: boolean } = {}): Promise<DemoRegistration> {
  const money = opts.money ?? true;
  const [league] = await db.select({ id: leagues.id, timezone: leagues.timezone }).from(leagues).where(eq(leagues.id, leagueId)).limit(1);
  if (!league) return { created: false, formId: null, registrations: 0 };
  const [had] = await db.select({ id: registrationForms.id }).from(registrationForms)
    .where(and(eq(registrationForms.leagueId, league.id), eq(registrationForms.slug, DEMO_CAMP_SLUG))).limit(1);
  if (had) return { created: false, formId: had.id, registrations: 0 };
  const t = new Date(now).getTime();
  const tz = league.timezone;
  const today = todayIn(tz, t);
  // the camp: a Friday to Sunday about two months out; registration closes the Sunday before
  const toFriday = (5 - dayOfWeek(today) + 7) % 7;
  const campStart = addDays(today, 56 + toFriday);
  const campEnd = addDays(campStart, 2);
  const closeDay = addDays(campStart, -5);
  const year = Number(closeDay.slice(0, 4));
  const [venue] = await db.select({ name: venues.name, city: venues.city }).from(venues).where(eq(venues.leagueId, league.id)).orderBy(asc(venues.id)).limit(1);
  const where = venue ? `${venue.name}${venue.city ? `, ${venue.city}` : ''}` : 'The league’s main arena';
  const intro = [
    'Three days on the ice for players who want to make a team next season, run by the league’s coaches and scouts.',
    '',
    `- **When:** ${formatDay(campStart, 'long')} to ${formatDay(campEnd, 'long')}`,
    `- **Where:** ${where}`,
    `- **Who:** players born from ${year - 19} to ${year - 16}`,
    '- **What to bring:** full equipment, a water bottle, and a light and a dark jersey',
    '',
    'The fee covers six ice sessions, two video reviews and a camp jersey. Spots are limited: once the camp is full, new registrations go on the waiting list.',
  ].join('\n');

  const made = await db.transaction(async tx => {
    const [form] = await tx.insert(registrationForms).values({
      leagueId: league.id, seasonId: null, teamId: null, slug: DEMO_CAMP_SLUG, title: TITLE, kind: 'camp', intro,
      fee: FEE, currency: CURRENCY, capacity: CAPACITY,
      opensAt: new Date(t - 21 * DAY), closesAt: zonedToUtc(closeDay, '23:59', tz),
      questions: QUESTIONS, waivers: [WAIVER], autoApprove: false, status: 'open',
      createdBy: null, createdAt: new Date(t - 22 * DAY), updatedAt: new Date(t - 21 * DAY),
    }).onConflictDoNothing({ target: [registrationForms.leagueId, registrationForms.slug] }).returning({ id: registrationForms.id });
    if (!form) return null;
    for (const [i, p] of PEOPLE.entries()) await addPerson(tx, league.id, form.id, p, i, { t, closeDay, money });
    return form.id;
  });
  invalidateLeague(league.id); // the league's menu shows "Register" while the camp is open
  // another instance added it in the meantime
  if (made == null) return { created: false, formId: null, registrations: 0 };
  return { created: true, formId: made, registrations: PEOPLE.length };
}

async function addPerson(tx: Tx, leagueId: number, formId: number, p: Person, i: number, at: { t: number; closeDay: string; money: boolean }): Promise<void> {
  // p.age years old on the day the form closes (the day ages are counted on)
  const born = `${Number(at.closeDay.slice(0, 4)) - p.age - (p.birthday > at.closeDay.slice(5) ? 1 : 0)}-${p.birthday}`;
  const minor = isMinor(born, at.closeDay) === true;
  const sent = new Date(at.t - p.daysAgo * DAY - (i % 5) * 3 * HOUR - 41 * 60_000);
  const paidAt = p.paid ? new Date(sent.getTime() + 4 * 60_000) : null;
  const reviewedAt = p.reviewedDaysAgo != null ? new Date(Math.max(sent.getTime() + HOUR, at.t - p.reviewedDaysAgo * DAY)) : null;
  const refundedAt = p.refundedDaysAgo != null ? new Date(Math.max((paidAt ?? sent).getTime() + HOUR, at.t - p.refundedDaysAgo * DAY)) : null;
  const handle = (first: string) => `${first}.${p.last}`.toLowerCase().replace(/[^a-z.]/g, '');
  const parentName = `${p.parent.first} ${p.last}`;
  // a minor's registration comes from a parent's account
  const email = `${handle(minor ? p.parent.first : p.first)}@example.com`;
  const phone = (n: number) => `(555) 555-01${String(n).padStart(2, '0')}`;
  const answers: Answers = {
    shoots: p.shoots,
    'emergency.name': minor ? parentName : `${p.parent.first} ${p.last} (${p.parent.relation.toLowerCase()})`,
    'emergency.phone': phone(10 + i * 2),
    jersey: p.jersey,
    q_level: p.level,
    q_billet: !!p.billet,
  };
  if (minor) {
    Object.assign(answers, {
      'guardian.name': parentName, 'guardian.relation': p.parent.relation,
      'guardian.phone': phone(11 + i * 2), 'guardian.email': `${handle(p.parent.first)}@example.com`,
    });
  }
  const label = `${TITLE} · ${p.first} ${p.last}`;

  let purchaseId: number | null = null;
  if (paidAt && at.money) {
    const [pu] = await tx.insert(purchases).values({
      userId: null, email, kind: 'registration', status: refundedAt ? 'refunded' : 'active', source: 'demo', leagueId, label,
      amount: FEE, currency: CURRENCY, startsAt: paidAt, accessUntil: refundedAt, canceledAt: refundedAt,
      createdAt: sent, updatedAt: refundedAt ?? paidAt,
    }).returning({ id: purchases.id });
    purchaseId = pu.id;
    await tx.insert(payments).values({
      purchaseId, userId: null, leagueId, kind: 'charge', amount: FEE, currency: CURRENCY,
      description: `${label} (demo)`, occurredAt: paidAt, createdAt: paidAt,
    });
    if (refundedAt) {
      await tx.insert(payments).values({
        purchaseId, userId: null, leagueId, kind: 'refund', amount: FEE, currency: CURRENCY,
        description: `${label} · refund (demo)`, occurredAt: refundedAt, createdAt: refundedAt,
      });
    }
  }

  await tx.insert(registrations).values({
    leagueId, formId, userId: null, email, firstName: p.first, lastName: p.last, birthdate: born, position: p.pos, answers,
    waivers: [{ id: WAIVER.id, title: WAIVER.title, signedName: minor ? parentName : `${p.first} ${p.last}`, acceptedAt: sent.toISOString() }],
    status: p.status, amount: FEE, currency: CURRENCY, purchaseId, paidAt,
    reviewedBy: null, reviewedAt, note: p.note ?? null,
    createdAt: sent, updatedAt: refundedAt ?? reviewedAt ?? paidAt ?? sent,
  });
}

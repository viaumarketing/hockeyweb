// Online registration, the rules: the kinds of forms and the statuses of a sign-up in words, the
// questions a form can ask (the standard ones a league switches on, and its own), reading the office's
// form editor and a person's sign-up, whether a form takes sign-ups now, and the spots left before
// new sign-ups go on the waiting list. Pure (no database), so the office, the public form, the
// emails and the tests all agree.
import type { Tone } from '@/components/ui/Badge';
import type { RegistrationQuestion, RegistrationWaiver, WaiverSignature } from '@/db/schema/types';
import { ageOn, formatDay, isIsoDay, localParts, todayIn, zonedToUtc } from '@/lib/dates';
import { MAX_AMOUNT, MIN_AMOUNT, shortDate } from '@/lib/commerce/pricing';
import { POSITIONS } from '@/lib/hockey/format';
import { CURRENCIES, formatMoney, parseMoney } from '@/lib/money';
import { isEmail, words } from '@/lib/text';

// ---------------------------------------------------------------------------------------------
// Forms and sign-ups in words
// ---------------------------------------------------------------------------------------------

export const FORM_KINDS = ['season', 'tryout', 'camp', 'other'] as const;
export type FormKind = (typeof FORM_KINDS)[number];
export const KIND_LABEL: Record<FormKind, string> = { season: 'Season registration', tryout: 'Tryout', camp: 'Camp', other: 'Registration' };
export const kindLabel = (k: string) => KIND_LABEL[k as FormKind] ?? 'Registration';

export const FORM_STATUSES = ['draft', 'open', 'closed'] as const;
export type FormStatus = (typeof FORM_STATUSES)[number];
export const FORM_STATUS_LABEL: Record<FormStatus, string> = { draft: 'Draft', open: 'Open', closed: 'Closed' };

export const SIGNUP_STATUSES = ['submitted', 'approved', 'waitlist', 'pending_payment', 'rejected', 'cancelled'] as const;
export type SignupStatus = (typeof SIGNUP_STATUSES)[number];
export const isSignupStatus = (s: unknown): s is SignupStatus => SIGNUP_STATUSES.includes(s as SignupStatus);

/** How the league office names each status. */
export const STATUS_LABEL: Record<SignupStatus, string> = {
  pending_payment: 'Not paid',
  submitted: 'To review',
  approved: 'Approved',
  waitlist: 'Waiting list',
  rejected: 'Declined',
  cancelled: 'Cancelled',
};
export const STATUS_TONE: Record<SignupStatus, Tone> = {
  pending_payment: 'neutral',
  submitted: 'amber',
  approved: 'green',
  waitlist: 'purple',
  rejected: 'red',
  cancelled: 'neutral',
};
export const statusLabel = (s: string) => STATUS_LABEL[s as SignupStatus] ?? s;
export const statusTone = (s: string): Tone => STATUS_TONE[s as SignupStatus] ?? 'neutral';

type Money = { status: string; amount: number; paidAt: Date | null };

/** Approved, with a fee still to pay (a sign-up taken off the waiting list). */
export const paymentDue = (r: Money) => r.status === 'approved' && r.amount > 0 && !r.paidAt;

/** Where a sign-up stands, for the person who sent it. */
export function signupState(r: Money): { label: string; tone: Tone; detail: string } {
  switch (r.status) {
    case 'pending_payment':
      return { label: 'Payment not finished', tone: 'amber', detail: 'Finish paying to send your registration to the league. Nothing has been charged.' };
    case 'submitted':
      return { label: 'Received', tone: 'blue', detail: 'The league reviews each registration and emails you once it has decided.' };
    case 'approved':
      return paymentDue(r)
        ? { label: 'Approved: payment due', tone: 'amber', detail: 'A spot opened for you. Pay the fee to keep it.' }
        : { label: 'Approved', tone: 'green', detail: 'You’re in. The league will be in touch with what comes next.' };
    case 'waitlist':
      return { label: 'Waiting list', tone: 'purple', detail: 'The form was full. If a spot opens, the league emails you.' };
    case 'rejected':
      return { label: 'Declined', tone: 'red', detail: 'The league declined this registration.' };
    default:
      return { label: 'Cancelled', tone: 'neutral', detail: 'This registration was cancelled.' };
  }
}

/** What the office may do from each status. Approve also places an approved player on a team. */
export const ALLOWED: Record<'approve' | 'waitlist' | 'decline' | 'cancel', readonly SignupStatus[]> = {
  approve: ['submitted', 'waitlist', 'pending_payment', 'approved'],
  waitlist: ['submitted', 'pending_payment', 'approved'],
  decline: ['submitted', 'waitlist', 'pending_payment', 'approved'],
  cancel: ['submitted', 'waitlist', 'pending_payment', 'approved', 'rejected'],
};

/** The person may withdraw a sign-up they haven't paid for. */
export const canWithdraw = (r: Money) => !r.paidAt && ['pending_payment', 'submitted', 'waitlist', 'approved'].includes(r.status);

// ---------------------------------------------------------------------------------------------
// Questions
// ---------------------------------------------------------------------------------------------

export const STANDARD_IDS = ['birthdate', 'phone', 'address', 'guardian', 'emergency', 'position', 'shoots', 'jersey', 'previousTeam', 'medical'] as const;
export type StandardId = (typeof STANDARD_IDS)[number];
export const isStandardId = (id: string): id is StandardId => STANDARD_IDS.includes(id as StandardId);

export const SHOOTS = ['Left', 'Right'];
export const JERSEY_SIZES = ['Youth S', 'Youth M', 'Youth L', 'Youth XL', 'Adult S', 'Adult M', 'Adult L', 'Adult XL', 'Adult XXL'];
export const POSITION_CODES = Object.keys(POSITIONS);

/** The questions every form can switch on, in the order the form asks them. */
export const STANDARD: Record<StandardId, Omit<RegistrationQuestion, 'id' | 'required'> & { what: string }> = {
  birthdate: { label: 'Birthdate', type: 'date', what: 'The player’s date of birth. Players under 18 are asked for a parent or guardian.' },
  position: { label: 'Position', type: 'select', options: POSITION_CODES, what: 'Forward, centre, wing, defence or goalie.' },
  shoots: { label: 'Shoots', type: 'select', options: SHOOTS, what: 'Left or right.' },
  phone: { label: 'Phone', type: 'phone', what: 'A number to reach the player (or the family).' },
  address: { label: 'Home address', type: 'textarea', what: 'Street, town and postal code.' },
  guardian: { label: 'Parent or guardian', type: 'text', what: 'Name, phone and email, asked when the player is under 18. They sign the waivers.' },
  emergency: { label: 'Emergency contact', type: 'text', what: 'A name and a phone number.' },
  jersey: { label: 'Jersey size', type: 'select', options: JERSEY_SIZES, what: 'From youth small to adult XXL.' },
  previousTeam: { label: 'Last team played for', type: 'text', what: 'The team and league of last season.' },
  medical: { label: 'Medical notes', type: 'textarea', help: 'Allergies, conditions or medication the staff should know about.', what: 'Allergies, conditions or medication.' },
};
/** The order standard questions are asked in. */
export const STANDARD_ORDER: StandardId[] = ['birthdate', 'position', 'shoots', 'phone', 'address', 'guardian', 'emergency', 'jersey', 'previousTeam', 'medical'];

/** What a new form asks: the player's birthdate and a parent or guardian for minors, both required. */
export const DEFAULT_QUESTIONS: RegistrationQuestion[] = [
  standardQuestion('birthdate', true),
  standardQuestion('position', false),
  standardQuestion('guardian', true),
  standardQuestion('emergency', false),
];

export function standardQuestion(id: StandardId, required: boolean): RegistrationQuestion {
  const { what: _what, ...def } = STANDARD[id];
  return { id, ...def, required };
}

export const CUSTOM_TYPES = ['text', 'textarea', 'select', 'checkbox', 'date', 'number'] as const;
export type CustomType = (typeof CUSTOM_TYPES)[number];
export const CUSTOM_TYPE_LABEL: Record<CustomType, string> = {
  text: 'Short text', textarea: 'Long text', select: 'Choice', checkbox: 'Checkbox', date: 'Date', number: 'Number',
};

export const MAX_CUSTOM = 40;
export const MAX_WAIVERS = 10;
const ID = /^[a-z][a-z0-9_]{1,40}$/;

/** A new id for a question or a waiver (the editor makes one for each row it adds). */
export function newId(prefix: 'q' | 'w', random: () => number = Math.random): string {
  let s = '';
  for (let i = 0; i < 8; i++) s += 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(random() * 36)];
  return `${prefix}_${s}`;
}

const str = (v: unknown, max: number) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const parseJson = (raw: unknown): unknown => {
  if (typeof raw !== 'string') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
};

/**
 * The questions from the office's editor (a JSON list): the standard ones switched on, as the
 * platform defines them (only "required" is the league's), then the league's own, in its order.
 */
export function readQuestions(raw: unknown): { questions: RegistrationQuestion[]; errors: string[] } {
  const list = parseJson(raw);
  if (!Array.isArray(list)) return { questions: [], errors: ['The questions could not be read. Reload the page and try again.'] };
  const errors: string[] = [];
  const standard = new Map<StandardId, boolean>();
  const custom: RegistrationQuestion[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const q = item as Record<string, unknown>;
    const id = String(q.id ?? '');
    if (isStandardId(id) && !q.custom) {
      standard.set(id, !!q.required);
      continue;
    }
    if (!ID.test(id) || isStandardId(id) || seen.has(id)) {
      errors.push('Two questions have the same id. Reload the page and try again.');
      continue;
    }
    seen.add(id);
    const label = str(q.label, 200);
    const n = custom.length + 1;
    if (!label) {
      errors.push(`Question ${n} needs a question to ask.`);
      continue;
    }
    const type = (CUSTOM_TYPES as readonly string[]).includes(String(q.type)) ? (q.type as CustomType) : 'text';
    const out: RegistrationQuestion = { id, label, type, required: !!q.required, custom: true };
    const help = str(q.help, 300);
    if (help) out.help = help;
    if (type === 'select') {
      const options = [...new Set((Array.isArray(q.options) ? q.options : String(q.options ?? '').split('\n')).map(o => str(o, 100)).filter(Boolean))].slice(0, 30);
      if (options.length < 2) errors.push(`“${label}” needs at least two choices, one a line.`);
      out.options = options;
    }
    custom.push(out);
  }
  if (custom.length > MAX_CUSTOM) errors.push(`A form asks at most ${MAX_CUSTOM} questions of its own.`);
  const questions = [
    ...STANDARD_ORDER.filter(id => standard.has(id)).map(id => standardQuestion(id, standard.get(id)!)),
    ...custom.slice(0, MAX_CUSTOM),
  ];
  return { questions, errors };
}

/** The waivers from the office's editor (a JSON list). */
export function readWaivers(raw: unknown): { waivers: RegistrationWaiver[]; errors: string[] } {
  const list = parseJson(raw);
  if (!Array.isArray(list)) return { waivers: [], errors: ['The waivers could not be read. Reload the page and try again.'] };
  const errors: string[] = [];
  const waivers: RegistrationWaiver[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const w = item as Record<string, unknown>;
    const id = String(w.id ?? '');
    if (!ID.test(id) || seen.has(id)) {
      errors.push('Two waivers have the same id. Reload the page and try again.');
      continue;
    }
    seen.add(id);
    const title = str(w.title, 120);
    const body = String(w.body ?? '').trim().slice(0, 20_000);
    const n = waivers.length + 1;
    if (!title && !body) continue; // an empty row the office added and left
    if (!title) errors.push(`Waiver ${n} needs a title.`);
    if (!body) errors.push(`“${title || `Waiver ${n}`}” needs its text.`);
    waivers.push({ id, title: title || `Waiver ${n}`, body, required: w.required !== false });
  }
  if (waivers.length > MAX_WAIVERS) errors.push(`A form has at most ${MAX_WAIVERS} waivers.`);
  return { waivers: waivers.slice(0, MAX_WAIVERS), errors };
}

export const asked = (questions: RegistrationQuestion[], id: StandardId) => questions.find(q => q.id === id && !q.custom) ?? null;

// ---------------------------------------------------------------------------------------------
// The form's own settings (the office's editor)
// ---------------------------------------------------------------------------------------------

export interface FormInput {
  title: string;
  kind: FormKind;
  slug: string;
  intro: string | null;
  fee: number;
  currency: string;
  capacity: number | null;
  opensAt: Date | null;
  closesAt: Date | null;
  autoApprove: boolean;
  status: FormStatus;
  seasonId: number | null;
  teamId: number | null;
}

/** "2027-01-05T09:00" (a datetime-local field) in the league's time zone, or null; undefined when it can't be read. */
export function readLocalTime(v: string | undefined, tz: string): Date | null | undefined {
  const s = String(v ?? '').trim();
  if (!s) return null;
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::\d{2})?$/.exec(s);
  if (!m || !isIsoDay(m[1])) return undefined;
  return zonedToUtc(m[1], m[2], tz);
}

/** A moment as a datetime-local field shows it, in the league's time zone. */
export function localInput(at: Date | null | undefined, tz: string): string {
  if (!at) return '';
  const p = localParts(at, tz);
  return `${p.date}T${p.time}`;
}

export function formSlugProblem(slug: string): string | null {
  if (!/^[a-z0-9](?:[a-z0-9-]{0,58}[a-z0-9])?$/.test(slug)) return 'Use lowercase letters, digits and dashes (not at the start or end), at most 60.';
  return null;
}

/** A form's address from its title: "Spring prospects camp 2027" → "spring-prospects-camp-2027". */
export function slugFromTitle(title: string): string {
  return words(title).replace(/\s+/g, '-').slice(0, 60).replace(/-+$/, '') || 'registration';
}

const posInt = (v: string | undefined, max: number): number | null | undefined => {
  const s = String(v ?? '').trim();
  if (!s) return null;
  if (!/^\d{1,9}$/.test(s)) return undefined;
  const n = Number(s);
  return n >= 1 && n <= max ? n : undefined;
};

/** The form's settings from the editor, or the fields to fix. */
export function readFormInput(raw: Record<string, string | undefined>, tz: string):
  { ok: true; data: FormInput } | { ok: false; fieldErrors: Record<string, string> } {
  const e: Record<string, string> = {};
  const title = str(raw.title, 120);
  if (!title) e.title = 'Give the form a title, like “2027 spring camp”.';
  const kind = (FORM_KINDS as readonly string[]).includes(String(raw.kind)) ? (raw.kind as FormKind) : 'season';
  const slug = String(raw.slug ?? '').trim().toLowerCase() || slugFromTitle(title);
  const slugErr = formSlugProblem(slug);
  if (slugErr) e.slug = slugErr;
  const intro = String(raw.intro ?? '').trim().slice(0, 20_000) || null;
  const currency = (CURRENCIES as readonly string[]).includes(String(raw.currency)) ? String(raw.currency) : 'cad';
  const feeText = String(raw.fee ?? '').trim();
  const fee = feeText ? parseMoney(feeText) : 0;
  if (fee == null) e.fee = 'Enter the fee like 150 or 149.99 (or leave it empty for a free form).';
  else if (fee > 0 && fee < MIN_AMOUNT) e.fee = `A fee is at least ${formatMoney(MIN_AMOUNT, currency)}, the smallest card payment.`;
  else if (fee > MAX_AMOUNT) e.fee = `A fee is at most ${formatMoney(MAX_AMOUNT, currency)}.`;
  const capacity = posInt(raw.capacity, 100_000);
  if (capacity === undefined) e.capacity = 'Enter how many people can sign up (a whole number), or leave it empty for no limit.';
  const opensAt = readLocalTime(raw.opensAt, tz);
  if (opensAt === undefined) e.opensAt = 'Pick a date and time.';
  const closesAt = readLocalTime(raw.closesAt, tz);
  if (closesAt === undefined) e.closesAt = 'Pick a date and time.';
  if (opensAt && closesAt && closesAt.getTime() <= opensAt.getTime()) e.closesAt = 'Registration has to close after it opens.';
  const status = (FORM_STATUSES as readonly string[]).includes(String(raw.status)) ? (raw.status as FormStatus) : 'draft';
  const seasonId = posInt(raw.seasonId, 2_147_483_647);
  const teamId = posInt(raw.teamId, 2_147_483_647);
  if (Object.keys(e).length) return { ok: false, fieldErrors: e };
  return {
    ok: true,
    data: {
      title, kind, slug, intro, fee: fee ?? 0, currency, capacity: capacity ?? null, opensAt: opensAt ?? null, closesAt: closesAt ?? null,
      autoApprove: ['on', '1', 'true'].includes(String(raw.autoApprove)), status, seasonId: seasonId ?? null, teamId: teamId ?? null,
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Open or not, and spots left
// ---------------------------------------------------------------------------------------------

type Timing = { status: string; opensAt: Date | null; closesAt: Date | null };

/** draft: not on the site | upcoming: opens later | open: takes sign-ups | closed */
export function formState(f: Timing, now: Date | number = Date.now()): 'draft' | 'upcoming' | 'open' | 'closed' {
  const t = new Date(now).getTime();
  if (f.status === 'draft') return 'draft';
  if (f.status !== 'open') return 'closed';
  if (f.opensAt && f.opensAt.getTime() > t) return 'upcoming';
  if (f.closesAt && f.closesAt.getTime() <= t) return 'closed';
  return 'open';
}

/**
 * A demo league (settings.demo) on a live site shows its forms but takes no registrations: nobody
 * pays real money or leaves their details with a league that doesn't exist. Where the demo checkout
 * stands in for Stripe (no key, not production), a demo league takes them like any league.
 */
export function demoOnly(settings: unknown, demoCheckout: boolean): boolean {
  return !demoCheckout && !!settings && typeof settings === 'object' && (settings as { demo?: unknown }).demo === true;
}

export const DEMO_ONLY_TEXT = 'This is a demo league: the form shows how registration works, but it doesn’t take registrations.';

/** A checkout keeps its spot this long while the person pays (Stripe's page expires after 30 minutes). */
export const HOLD_MS = 35 * 60_000;

/** Whether a sign-up counts against the form's capacity: sent or approved, or paying right now. */
export function holdsSpot(r: { status: string; updatedAt: Date }, now: Date | number = Date.now()): boolean {
  if (r.status === 'submitted' || r.status === 'approved') return true;
  return r.status === 'pending_payment' && new Date(now).getTime() - r.updatedAt.getTime() < HOLD_MS;
}

export function spotsLeft(capacity: number | null, taken: number): number | null {
  return capacity == null ? null : Math.max(0, capacity - taken);
}

/** "12 spots left", "1 spot left", "Full: waiting list" (null: no limit). */
export function spotsText(left: number | null): string | null {
  if (left == null) return null;
  if (left <= 0) return 'Full: new sign-ups go on the waiting list';
  return `${left} ${left === 1 ? 'spot' : 'spots'} left`;
}

export function feeText(fee: number, currency: string): string {
  return fee > 0 ? formatMoney(fee, currency) : 'Free';
}

/** "Closes Jan 5, 2027" or "Opens Feb 1, 2027", in the league's time zone. */
export function timingText(f: Timing, tz: string, now: Date | number = Date.now()): string | null {
  const s = formState(f, now);
  if (s === 'upcoming' && f.opensAt) return `Opens ${shortDate(f.opensAt, tz)}`;
  if (s === 'open' && f.closesAt) return `Closes ${shortDate(f.closesAt, tz)}`;
  if (s === 'closed') return f.closesAt && f.closesAt.getTime() <= new Date(now).getTime() ? `Closed ${shortDate(f.closesAt, tz)}` : 'Closed';
  return null;
}

/**
 * The day ages are counted on (a parent or guardian is asked for players under 18 that day): the
 * season's first day when the form is for a season that has one, else the day the form closes,
 * else today.
 */
export function ageDay(o: { seasonStart?: string | null; closesAt?: Date | null; tz: string; now?: Date | number }): string {
  if (o.seasonStart && isIsoDay(o.seasonStart)) return o.seasonStart;
  if (o.closesAt) return localParts(o.closesAt, o.tz).date;
  return todayIn(o.tz, o.now ?? Date.now());
}

/** A form's day for ages: its own season's first day (not the league's current season's), else its closing day. */
export function formAgeDay(form: { seasonId: number | null; closesAt: Date | null }, season: { startDate: string | null } | null, tz: string, now?: Date | number): string {
  return ageDay({ seasonStart: form.seasonId ? season?.startDate : null, closesAt: form.closesAt, tz, now });
}

export const ADULT = 18;
/** Under 18 on the day ages are counted (null: no birthdate). */
export function isMinor(birthdate: string | null | undefined, day: string): boolean | null {
  const a = birthdate ? ageOn(birthdate, day) : null;
  return a == null ? null : a < ADULT;
}

// ---------------------------------------------------------------------------------------------
// A person's sign-up
// ---------------------------------------------------------------------------------------------

export type Answers = Record<string, string | number | boolean | null>;

export interface SignupDraft {
  firstName: string;
  lastName: string;
  birthdate: string | null;
  position: string | null;
  answers: Answers;
  waivers: WaiverSignature[];
  /** under 18 on the form's day (null: the form doesn't ask the birthdate) */
  minor: boolean | null;
}

const PHONE = /^[+()\d][\d\s().+-]{5,24}$/;
const LIMITS: Record<string, number> = { text: 200, textarea: 2000, email: 254, phone: 30 };

/** The field names the public form uses: answers are a.<id>, waivers w.<id>. */
export const answerField = (id: string) => `a.${id}`;
export const waiverField = (id: string) => `w.${id}`;

/**
 * A sign-up as typed into the public form, checked against the form's questions and waivers.
 * Waivers are signed by typing a full name: the player's, or the parent's or guardian's for a
 * player under 18.
 */
export function readSignup(
  form: { questions: RegistrationQuestion[]; waivers: RegistrationWaiver[] },
  raw: Record<string, string | undefined>,
  ctx: { ageDay: string; now: Date },
): { ok: true; data: SignupDraft } | { ok: false; error: string; fieldErrors: Record<string, string> } {
  const e: Record<string, string> = {};
  const answers: Answers = {};
  const val = (k: string) => String(raw[k] ?? '').trim();
  const firstName = str(raw.firstName, 60);
  const lastName = str(raw.lastName, 60);
  if (!firstName) e.firstName = 'Enter the player’s first name.';
  if (!lastName) e.lastName = 'Enter the player’s last name.';

  let birthdate: string | null = null;
  const bq = asked(form.questions, 'birthdate');
  if (bq) {
    const b = val('birthdate');
    if (!b) {
      if (bq.required) e.birthdate = 'Enter the player’s birthdate.';
    } else if (!isIsoDay(b)) e.birthdate = 'Enter a real date, like 2011-04-23.';
    else if (b > todayIn('UTC', ctx.now)) e.birthdate = 'The birthdate can’t be in the future.';
    else if ((ageOn(b, todayIn('UTC', ctx.now)) ?? 0) > 100) e.birthdate = 'Check the year of birth.';
    else birthdate = b;
  }
  let position: string | null = null;
  const pq = asked(form.questions, 'position');
  if (pq) {
    const p = val('position');
    if (p && POSITION_CODES.includes(p)) position = p;
    else if (p) e.position = 'Choose a position from the list.';
    else if (pq.required) e.position = 'Choose the player’s position.';
  }
  const minor = isMinor(birthdate, ctx.ageDay);

  for (const q of form.questions) {
    if (!q.custom && (q.id === 'birthdate' || q.id === 'position')) continue;
    if (!q.custom && q.id === 'guardian') {
      // a minor's parent or guardian: required for players under 18; with no birthdate asked, as the office set it
      if (minor === false) continue;
      const need = minor === true || !!q.required;
      const name = str(raw[answerField('guardian.name')], 120);
      const phone = val(answerField('guardian.phone'));
      const email = val(answerField('guardian.email')).toLowerCase();
      const relation = str(raw[answerField('guardian.relation')], 60);
      if (need && !name) e[answerField('guardian.name')] = 'Enter the parent or guardian’s full name.';
      if (phone && !PHONE.test(phone)) e[answerField('guardian.phone')] = 'Enter a phone number, like 613-555-0142.';
      else if (need && !phone) e[answerField('guardian.phone')] = 'Enter a phone number for the parent or guardian.';
      if (email && !isEmail(email)) e[answerField('guardian.email')] = 'Enter a valid email address, or leave it empty.';
      if (name) answers['guardian.name'] = name;
      if (relation) answers['guardian.relation'] = relation;
      if (phone) answers['guardian.phone'] = phone;
      if (email) answers['guardian.email'] = email;
      continue;
    }
    if (!q.custom && q.id === 'emergency') {
      const name = str(raw[answerField('emergency.name')], 120);
      const phone = val(answerField('emergency.phone'));
      if (q.required && !name) e[answerField('emergency.name')] = 'Enter the emergency contact’s name.';
      if (phone && !PHONE.test(phone)) e[answerField('emergency.phone')] = 'Enter a phone number, like 613-555-0142.';
      else if ((q.required || name) && !phone) e[answerField('emergency.phone')] = 'Enter a phone number for the emergency contact.';
      if (name) answers['emergency.name'] = name;
      if (phone) answers['emergency.phone'] = phone;
      continue;
    }
    const k = answerField(q.id);
    const v = val(k);
    const label = q.label;
    switch (q.type) {
      case 'checkbox': {
        const on = ['on', '1', 'true', 'yes'].includes(v.toLowerCase());
        if (q.required && !on) e[k] = `Tick “${label}” to go on.`;
        answers[q.id] = on;
        break;
      }
      case 'select': {
        if (!v) {
          if (q.required) e[k] = `Choose an answer for “${label}”.`;
        } else if (!(q.options ?? []).includes(v)) e[k] = `Choose an answer for “${label}” from the list.`;
        else answers[q.id] = v;
        break;
      }
      case 'date': {
        if (!v) {
          if (q.required) e[k] = `Enter a date for “${label}”.`;
        } else if (!isIsoDay(v)) e[k] = 'Enter a real date, like 2027-01-05.';
        else answers[q.id] = v;
        break;
      }
      case 'number': {
        const n = Number(v.replace(',', '.'));
        if (!v) {
          if (q.required) e[k] = `Enter a number for “${label}”.`;
        } else if (!Number.isFinite(n) || Math.abs(n) > 1e9) e[k] = `Enter a number for “${label}”.`;
        else answers[q.id] = n;
        break;
      }
      default: {
        const max = LIMITS[q.type] ?? 200;
        const text = q.type === 'textarea' ? v.slice(0, max + 1) : str(v, max + 1);
        if (!text) {
          if (q.required) e[k] = `Fill in “${label}”.`;
        } else if (text.length > max) e[k] = `Keep it under ${max} characters.`;
        else if (q.type === 'email' && !isEmail(text)) e[k] = 'Enter a valid email address.';
        else if (q.type === 'phone' && !PHONE.test(text)) e[k] = 'Enter a phone number, like 613-555-0142.';
        else answers[q.id] = q.type === 'email' ? text.toLowerCase() : text;
      }
    }
  }

  // waivers: the player signs, or a minor's parent or guardian
  const player = `${firstName} ${lastName}`.trim();
  const guardian = typeof answers['guardian.name'] === 'string' ? answers['guardian.name'] : '';
  const signers = minor === true && guardian ? [guardian] : minor === null && guardian ? [player, guardian] : [player];
  const waivers: WaiverSignature[] = [];
  for (const w of form.waivers) {
    const k = waiverField(w.id);
    const typed = str(raw[k], 120);
    if (!typed) {
      if (w.required !== false) e[k] = `Sign “${w.title}” by typing ${signerWords(minor, !!guardian)}.`;
      continue;
    }
    if (!signers.some(s => words(s) && words(s) === words(typed))) {
      e[k] = `Type ${signerWords(minor, !!guardian)} exactly: ${signers.join(' or ')}.`;
      continue;
    }
    waivers.push({ id: w.id, title: w.title, signedName: typed, acceptedAt: ctx.now.toISOString() });
  }

  if (Object.keys(e).length) {
    const n = Object.keys(e).length;
    return { ok: false, error: n === 1 ? Object.values(e)[0] : `Check the ${n} highlighted answers.`, fieldErrors: e };
  }
  return { ok: true, data: { firstName, lastName, birthdate, position, answers, waivers, minor } };
}

function signerWords(minor: boolean | null, hasGuardian: boolean): string {
  if (minor === true && hasGuardian) return 'the parent or guardian’s full name';
  if (minor === null && hasGuardian) return 'the player’s or the parent or guardian’s full name';
  return 'the player’s full name';
}

// ---------------------------------------------------------------------------------------------
// Answers in words (the office, the emails and the spreadsheet)
// ---------------------------------------------------------------------------------------------

/** The answer to one question, in words ('' when not answered). */
export function answerText(q: RegistrationQuestion, r: { birthdate?: string | null; position?: string | null; answers: Answers }): string {
  const a = r.answers ?? {};
  const s = (k: string) => (a[k] == null ? '' : String(a[k]));
  if (!q.custom) {
    switch (q.id) {
      case 'birthdate': return r.birthdate ? formatDay(r.birthdate, 'medium') : '';
      case 'position': return r.position ? POSITIONS[r.position] ?? r.position : '';
      case 'guardian': return [s('guardian.name'), s('guardian.relation'), s('guardian.phone'), s('guardian.email')].filter(Boolean).join(' · ');
      case 'emergency': return [s('emergency.name'), s('emergency.phone')].filter(Boolean).join(' · ');
    }
  }
  const v = a[q.id];
  if (v == null || v === '') return '';
  if (q.type === 'checkbox') return v === true ? 'Yes' : 'No';
  if (q.type === 'date' && typeof v === 'string' && isIsoDay(v)) return formatDay(v, 'medium');
  return String(v);
}

export interface CsvSignup {
  id: number;
  status: string;
  createdAt: Date;
  firstName: string;
  lastName: string;
  email: string;
  birthdate: string | null;
  position: string | null;
  answers: Answers;
  waivers: WaiverSignature[];
  amount: number;
  currency: string;
  paidAt: Date | null;
  team: string | null;
  note: string | null;
}

/** The sign-ups of a form as spreadsheet rows: one column per question and per waiver. */
export function signupCsv(form: { questions: RegistrationQuestion[]; waivers: RegistrationWaiver[] }, rows: CsvSignup[], tz: string): { header: string[]; rows: string[][] } {
  const qs = form.questions;
  const stamp = (d: Date | null) => (d ? `${localParts(d, tz).date} ${localParts(d, tz).time}` : '');
  const header = [
    'Sign-up', 'Status', 'Sent', 'First name', 'Last name', 'Email',
    ...qs.map(q => q.label),
    ...form.waivers.map(w => `${w.title} (signed by)`),
    'Fee', 'Paid', 'Team', 'Office note',
  ];
  const body = rows.map(r => [
    String(r.id), statusLabel(r.status), stamp(r.createdAt), r.firstName, r.lastName, r.email,
    ...qs.map(q => (q.id === 'birthdate' && !q.custom ? r.birthdate ?? '' : answerText(q, r))),
    ...form.waivers.map(w => {
      const s = r.waivers.find(x => x.id === w.id);
      return s ? `${s.signedName}, ${stamp(new Date(s.acceptedAt))}` : '';
    }),
    r.amount > 0 ? formatMoney(r.amount, r.currency) : '', stamp(r.paidAt), r.team ?? '', r.note ?? '',
  ]);
  return { header, rows: body };
}

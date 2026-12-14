// Registration's words on the league's website, in the site's language: the form's kind, fee, spots
// and dates, a registration's state, and the messages src/lib/registration writes (in English, for
// the office too), turned into the site's language. English gives exactly what the library gives.
import type { Translator } from '@/lib/i18n';
import { siteMoney, siteShortDate } from '@/lib/i18n/format';
import { STANDARD, formState, kindLabel, signupState } from '@/lib/registration/rules';

type Money = Parameters<typeof signupState>[0];
type Timing = Parameters<typeof formState>[0];

/** 'Season registration', 'Tryout', 'Camp' or 'Registration'. */
export const kindText = (t: Translator, kind: string) => t(kindLabel(kind));

/** The fee, or 'Free'. */
export const feeWords = (t: Translator, fee: number, currency: string) => (fee > 0 ? siteMoney(t.locale, fee, currency) : t('Free|fee'));

/** '3 spots left', or that the form is full; nothing when it has no limit. */
export function spotsWords(t: Translator, left: number | null): string | null {
  if (left == null) return null;
  if (left <= 0) return t('Full: new sign-ups go on the waiting list');
  return t.n(left, '{n} spot left', '{n} spots left');
}

/** 'Closes Jan 5, 2027' or 'Opens Feb 1, 2027', in the league's time zone (timingText in rules.ts). */
export function timingWords(t: Translator, f: Timing, tz: string, now: Date | number = Date.now()): string | null {
  const s = formState(f, now);
  const day = (at: Date) => siteShortDate(t.locale, at, tz);
  if (s === 'upcoming' && f.opensAt) return t('Opens {date}', { date: day(f.opensAt) });
  if (s === 'open' && f.closesAt) return t('Closes {date}', { date: day(f.closesAt) });
  if (s === 'closed') return f.closesAt && f.closesAt.getTime() <= new Date(now).getTime() ? t('Closed {date}', { date: day(f.closesAt) }) : t('Closed|form');
  return null;
}

/** Where a registration stands, for the person who sent it. */
export function stateWords(t: Translator, r: Money) {
  const s = signupState(r);
  return { ...s, label: t(`${s.label}|signup`), detail: t(s.detail) };
}

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** 'Jan 5, 2027' (shortDate) in the site's language. */
function dateWords(t: Translator, text: string): string {
  const m = /^([A-Z][a-z]{2}) (\d{1,2}), (\d{4})$/.exec(text);
  const i = m ? MON.indexOf(m[1]) : -1;
  if (!m || i < 0) return text;
  return siteShortDate(t.locale, new Date(Date.UTC(Number(m[3]), i, Number(m[2]), 12)), 'UTC');
}

/** The standard questions' labels (the platform's words); the league's own questions keep theirs. */
const STANDARD_LABELS = new Set<string>(Object.values(STANDARD).map(q => q.label));

/** Who signs a waiver, as readSignup words it. */
const signer = (t: Translator, who: string) => t(`${who}|signer`);

/**
 * A message from registration (readSignup's checks, sending, paying, withdrawing) in the site's
 * language. Messages that name an answer or a waiver keep its name; others go through t().
 */
export function signupMessage(t: Translator, msg: string): string {
  if (t.locale === 'en' || !msg) return msg;
  const label = (s: string) => (STANDARD_LABELS.has(s) ? t(s) : s);
  let m = /^Tick “(.+)” to go on\.$/.exec(msg);
  if (m) return t('Tick “{label}” to go on.', { label: label(m[1]) });
  m = /^Choose an answer for “(.+)” from the list\.$/.exec(msg);
  if (m) return t('Choose an answer for “{label}” from the list.', { label: label(m[1]) });
  m = /^Choose an answer for “(.+)”\.$/.exec(msg);
  if (m) return t('Choose an answer for “{label}”.', { label: label(m[1]) });
  m = /^Enter a date for “(.+)”\.$/.exec(msg);
  if (m) return t('Enter a date for “{label}”.', { label: label(m[1]) });
  m = /^Enter a number for “(.+)”\.$/.exec(msg);
  if (m) return t('Enter a number for “{label}”.', { label: label(m[1]) });
  m = /^Fill in “(.+)”\.$/.exec(msg);
  if (m) return t('Fill in “{label}”.', { label: label(m[1]) });
  m = /^Keep it under (\d+) characters\.$/.exec(msg);
  if (m) return t('Keep it under {n} characters.', { n: m[1] });
  m = /^Sign “(.+)” by typing (.+)\.$/.exec(msg);
  if (m) return t('Sign “{waiver}” by typing {who}.', { waiver: m[1], who: signer(t, m[2]) });
  m = /^Type (the .+ full name) exactly: (.+)\.$/.exec(msg);
  if (m) return t('Type {who} exactly: {names}.', { who: signer(t, m[1]), names: m[2].split(' or ').join(t(' or ')) });
  m = /^Check the (\d+) highlighted answers\.$/.exec(msg);
  if (m) return t('Check the {n} highlighted answers.', { n: m[1] });
  m = /^This form takes registrations from (.+)\.$/.exec(msg);
  if (m) return t('This form takes registrations from {date}.', { date: dateWords(t, m[1]) });
  m = /^(.+) is already registered for this form\.$/.exec(msg);
  if (m) return t('{name} is already registered for this form.', { name: m[1] });
  return t(msg);
}

/** Field errors from readSignup, each in the site's language. */
export const fieldMessages = (t: Translator, e: Record<string, string> | undefined) =>
  Object.fromEntries(Object.entries(e ?? {}).map(([k, v]) => [k, signupMessage(t, v)]));

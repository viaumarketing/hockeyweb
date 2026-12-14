// The emails an account gets: confirm the address, a new password, a sign-in link, and notices
// when the password, the address or two-step sign-in change. They come from the platform (one
// account works in every league), with links to the platform's own address, in the person's
// language (users.locale; English when they chose none).
import 'server-only';
import { eq } from 'drizzle-orm';
import { db } from '@/db';
import { users } from '@/db/schema';
import { issueUserToken, revokeUserTokens } from '@/lib/auth/user-tokens';
import { platformName } from '@/lib/commerce/settings';
import { env } from '@/lib/env';
import { translator, type Translator } from '@/lib/i18n';
import { mailLocale } from '@/lib/i18n/server';
import { sendMail } from '@/lib/mail';
import { cancelEmailChange } from './email-change';

export interface MailUser {
  id: number;
  email: string;
  name: string | null;
  /** the language of their emails; looked up when not given */
  locale?: string | null;
}

/** An absolute link to a platform page. */
export const appLink = (path: string) => `${env.appUrl}${path.startsWith('/') ? path : `/${path}`}`;

/** The address partly hidden: j…@example.com */
export const maskEmail = (e: string) => String(e).replace(/^(.)[^@]*@/, '$1…@');

/** The person's language: theirs (users.locale), else English (these come from the platform, not a league). */
async function textFor(u: { id?: number; email?: string; locale?: string | null }): Promise<Translator> {
  let locale = u.locale;
  if (locale === undefined) {
    const where = u.id ? eq(users.id, u.id) : u.email ? eq(users.email, u.email) : null;
    locale = where ? (await db.select({ locale: users.locale }).from(users).where(where).limit(1))[0]?.locale ?? null : null;
  }
  return translator(mailLocale(locale, null));
}

const hello = (t: Translator, u: Pick<MailUser, 'name'>) => {
  const first = String(u.name || '').trim().split(/\s+/)[0];
  return first ? t('Hi {name},', { name: first }) : t('Hi there,');
};
const platform = platformName;

/** "Confirm your email address": a new account, or a link asked for again. */
export async function sendVerifyEmail(u: MailUser): Promise<void> {
  // only the newest link works
  await revokeUserTokens('verify', u.email);
  const token = await issueUserToken({ kind: 'verify', email: u.email, userId: u.id });
  const t = await textFor(u);
  const name = await platform();
  await sendMail({
    to: u.email, userId: u.id, kind: 'verify', locale: t.locale,
    subject: t('Confirm your email for {platform}', { platform: name }),
    heading: t('Confirm your email address'),
    lines: [hello(t, u), t('Thanks for joining {platform}. Confirm this is your address so we can send you game alerts, receipts and sign-in links.', { platform: name })],
    button: { label: t('Confirm my email'), url: appLink(`/verify?token=${token}`) },
    after: [t("The link works for 3 days. If you didn't create this account, you can ignore this email.")],
  });
}

/** Someone tried to create an account with an address that already has one. */
export async function sendAlreadyRegistered(u: MailUser): Promise<void> {
  const t = await textFor(u);
  const name = await platform();
  await sendMail({
    to: u.email, userId: u.id, kind: 'signup-existing', locale: t.locale,
    subject: t('You already have a {platform} account', { platform: name }),
    heading: t('You already have an account'),
    lines: [hello(t, u), t('Someone (we hope you) tried to create a {platform} account with this email address. It already has one, so nothing changed.', { platform: name })],
    button: { label: t('Sign in'), url: appLink('/login') },
    after: [t('Forgot your password? Choose a new one at {url}.', { url: appLink('/forgot') }), t("If this wasn't you, you can ignore this email.")],
  });
}

/** A link to choose a new password (one hour, once). */
export async function sendResetEmail(u: MailUser): Promise<void> {
  await revokeUserTokens('reset', u.email);
  const token = await issueUserToken({ kind: 'reset', email: u.email, userId: u.id });
  const t = await textFor(u);
  const name = await platform();
  await sendMail({
    to: u.email, userId: u.id, kind: 'reset', locale: t.locale,
    subject: t('Choose a new password for {platform}', { platform: name }),
    heading: t('Choose a new password'),
    lines: [hello(t, u), t('Someone (we hope you) asked to choose a new password for your {platform} account.', { platform: name })],
    button: { label: t('Choose a new password'), url: appLink(`/reset?token=${token}`) },
    after: [t("The link works once, for one hour. If you didn't ask for it, ignore this email: your password stays as it is.")],
  });
}

/** A link that signs in without a password (20 minutes, once). */
export async function sendMagicLink(u: MailUser, next: string | null): Promise<void> {
  await revokeUserTokens('magic', u.email);
  const token = await issueUserToken({ kind: 'magic', email: u.email, userId: u.id, data: next ? { next } : undefined });
  const t = await textFor(u);
  const name = await platform();
  await sendMail({
    to: u.email, userId: u.id, kind: 'magic', locale: t.locale,
    subject: t('Your {platform} sign-in link', { platform: name }),
    heading: t('Sign in with one click'),
    lines: [hello(t, u), t('Here is the link you asked for to sign in to {platform}.', { platform: name })],
    button: { label: t('Sign in to {platform}', { platform: name }), url: appLink(`/magic/${token}`) },
    after: [t("The link works once, for 20 minutes. If you didn't ask for it, ignore this email: nobody can sign in without it.")],
  });
}

/** Confirm a new address: the link goes to the new address, which only changes once it's opened. */
export async function sendEmailChangeConfirm(u: MailUser, newEmail: string): Promise<void> {
  // only the newest request works
  await cancelEmailChange(u.id);
  const token = await issueUserToken({ kind: 'verify', email: newEmail, userId: u.id, data: { change: true, from: u.email } });
  const t = await textFor(u);
  const name = await platform();
  await sendMail({
    to: newEmail, userId: u.id, kind: 'email-change', locale: t.locale,
    subject: t('Confirm your new email for {platform}', { platform: name }),
    heading: t('Confirm your new email address'),
    lines: [hello(t, u), t('You asked to use this address for your {platform} account instead of {email}.', { platform: name, email: maskEmail(u.email) })],
    button: { label: t('Use this address'), url: appLink(`/verify?token=${token}`) },
    after: [t("The link works for 3 days. Until it's opened, your account keeps its current address. If you didn't ask for this, ignore this email.")],
  });
  await sendMail({
    to: u.email, userId: u.id, kind: 'email-change-requested', locale: t.locale,
    subject: t('A new email address was requested for your {platform} account', { platform: name }),
    heading: t('A new email address was requested'),
    lines: [hello(t, u), t('Someone signed in to your {platform} account asked to move it to {email}. Nothing changes unless the link sent there is opened.', { platform: name, email: maskEmail(newEmail) })],
    after: [t("If this wasn't you, change your password now at {url}.", { url: appLink('/account/security') })],
  });
}

/**
 * A move to an address that already has an account: the address's owner hears about it, and the
 * person asking sees the same answer as for any address (so addresses can't be tested).
 */
export async function sendEmailTaken(newEmail: string): Promise<void> {
  const t = await textFor({ email: newEmail });
  const name = await platform();
  await sendMail({
    to: newEmail, kind: 'email-change-taken', locale: t.locale,
    subject: t('Someone tried to use your email on {platform}', { platform: name }),
    heading: t('This address already has an account'),
    lines: [t('Someone signed in to another {platform} account asked to move that account to this email address. This address already has its own account, so nothing changed.', { platform: name })],
    after: [t("If it was you, sign in with this address instead, or delete one of the two accounts. If it wasn't you, you can ignore this email.")],
  });
}

/** The old address hears that the account moved. */
export async function sendEmailChanged(oldEmail: string, u: MailUser): Promise<void> {
  const t = await textFor(u);
  const name = await platform();
  await sendMail({
    to: oldEmail, userId: u.id, kind: 'email-changed', locale: t.locale,
    subject: t('Your {platform} email address was changed', { platform: name }),
    heading: t('Your email address was changed'),
    lines: [hello(t, u), t('The email address on your {platform} account is now {email}. Emails for the account go there from now on.', { platform: name, email: maskEmail(u.email) })],
    after: [t("If you didn't make this change, reply to this email or contact the platform's support right away.")],
  });
}

export async function sendPasswordChanged(u: MailUser): Promise<void> {
  const t = await textFor(u);
  const name = await platform();
  await sendMail({
    to: u.email, userId: u.id, kind: 'password-changed', locale: t.locale,
    subject: t('Your {platform} password was changed', { platform: name }),
    heading: t('Your password was changed'),
    lines: [hello(t, u), t('The password for your {platform} account was just changed, and your other devices were signed out.', { platform: name })],
    after: [t("If you didn't do this, choose a new password now at {url}.", { url: appLink('/forgot') })],
  });
}

export async function sendTwoStepChanged(u: MailUser, on: boolean): Promise<void> {
  const t = await textFor(u);
  const name = await platform();
  await sendMail({
    to: u.email, userId: u.id, kind: on ? 'two-step-on' : 'two-step-off', locale: t.locale,
    subject: on ? t('Two-step sign-in is on for your {platform} account', { platform: name }) : t('Two-step sign-in was turned off on your {platform} account', { platform: name }),
    heading: on ? t('Two-step sign-in is on') : t('Two-step sign-in is off'),
    lines: on
      ? [hello(t, u), t('From now on, signing in takes your password and a code from your phone app. Keep your backup codes somewhere safe: each one signs you in once if you lose your phone.')]
      : [hello(t, u), t('Two-step sign-in was turned off for your account. Signing in now takes only your password.')],
    after: [t("If you didn't do this, change your password now at {url}.", { url: appLink('/forgot') })],
  });
}

/** The right password, then too many wrong codes: the password is likely known to someone else. */
export async function sendTwoStepWarning(u: MailUser, tries: number): Promise<void> {
  const t = await textFor(u);
  const name = await platform();
  await sendMail({
    to: u.email, userId: u.id, kind: 'two-step-warning', locale: t.locale,
    subject: t('Someone tried to sign in to your {platform} account', { platform: name }),
    heading: t('Someone had your password, but not your code'),
    lines: [
      hello(t, u),
      t('Someone signed in to your {platform} account with your password, then typed {n} wrong two-step codes, so the sign-in was stopped.', { platform: name, n: tries }),
      t("If it wasn't you, change your password now: two-step sign-in kept them out, but they know the password."),
    ],
    button: { label: t('Change my password'), url: appLink('/account/security') },
    after: [t('If it was you, nothing needs doing.')],
  });
}

/** The last email to a deleted account. */
export async function sendAccountDeleted(u: MailUser): Promise<void> {
  const t = await textFor(u);
  const name = await platform();
  await sendMail({
    to: u.email, kind: 'account-deleted', locale: t.locale,
    subject: t('Your {platform} account was deleted', { platform: name }),
    heading: t('Your account was deleted'),
    lines: [hello(t, u), t('Your {platform} account, the teams you followed and your alert settings are gone, and every device was signed out.', { platform: name })],
    after: [
      t('Receipts for anything you bought stay with the platform for its records, under this email address.'),
      t("You're welcome back any time: create a new account at {url}.", { url: appLink('/signup') }),
    ],
  });
}

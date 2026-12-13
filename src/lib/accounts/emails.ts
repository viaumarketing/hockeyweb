// The emails an account gets: confirm the address, a new password, a sign-in link, and notices
// when the password, the address or two-step sign-in change. They come from the platform (one
// account works in every league), with links to the platform's own address.
import 'server-only';
import { issueUserToken, revokeUserTokens } from '@/lib/auth/user-tokens';
import { platformName } from '@/lib/commerce/settings';
import { env } from '@/lib/env';
import { sendMail } from '@/lib/mail';
import { cancelEmailChange } from './email-change';

export interface MailUser {
  id: number;
  email: string;
  name: string | null;
}

/** An absolute link to a platform page. */
export const appLink = (path: string) => `${env.appUrl}${path.startsWith('/') ? path : `/${path}`}`;

/** The address partly hidden: j…@example.com */
export const maskEmail = (e: string) => String(e).replace(/^(.)[^@]*@/, '$1…@');

const hello = (u: Pick<MailUser, 'name'>) => `Hi ${String(u.name || '').trim().split(/\s+/)[0] || 'there'},`;
const platform = platformName;

/** "Confirm your email address": a new account, or a link asked for again. */
export async function sendVerifyEmail(u: MailUser): Promise<void> {
  // only the newest link works
  await revokeUserTokens('verify', u.email);
  const token = await issueUserToken({ kind: 'verify', email: u.email, userId: u.id });
  await sendMail({
    to: u.email, userId: u.id, kind: 'verify',
    subject: `Confirm your email for ${await platform()}`,
    heading: 'Confirm your email address',
    lines: [hello(u), `Thanks for joining ${await platform()}. Confirm this is your address so we can send you game alerts, receipts and sign-in links.`],
    button: { label: 'Confirm my email', url: appLink(`/verify?token=${token}`) },
    after: ["The link works for 3 days. If you didn't create this account, you can ignore this email."],
  });
}

/** Someone tried to create an account with an address that already has one. */
export async function sendAlreadyRegistered(u: MailUser): Promise<void> {
  await sendMail({
    to: u.email, userId: u.id, kind: 'signup-existing',
    subject: `You already have a ${await platform()} account`,
    heading: 'You already have an account',
    lines: [hello(u), `Someone (we hope you) tried to create a ${await platform()} account with this email address. It already has one, so nothing changed.`],
    button: { label: 'Sign in', url: appLink('/login') },
    after: [`Forgot your password? Choose a new one at ${appLink('/forgot')}.`, "If this wasn't you, you can ignore this email."],
  });
}

/** A link to choose a new password (one hour, once). */
export async function sendResetEmail(u: MailUser): Promise<void> {
  await revokeUserTokens('reset', u.email);
  const token = await issueUserToken({ kind: 'reset', email: u.email, userId: u.id });
  await sendMail({
    to: u.email, userId: u.id, kind: 'reset',
    subject: `Choose a new password for ${await platform()}`,
    heading: 'Choose a new password',
    lines: [hello(u), `Someone (we hope you) asked to choose a new password for your ${await platform()} account.`],
    button: { label: 'Choose a new password', url: appLink(`/reset?token=${token}`) },
    after: ["The link works once, for one hour. If you didn't ask for it, ignore this email: your password stays as it is."],
  });
}

/** A link that signs in without a password (20 minutes, once). */
export async function sendMagicLink(u: MailUser, next: string | null): Promise<void> {
  await revokeUserTokens('magic', u.email);
  const token = await issueUserToken({ kind: 'magic', email: u.email, userId: u.id, data: next ? { next } : undefined });
  await sendMail({
    to: u.email, userId: u.id, kind: 'magic',
    subject: `Your ${await platform()} sign-in link`,
    heading: 'Sign in with one click',
    lines: [hello(u), `Here is the link you asked for to sign in to ${await platform()}.`],
    button: { label: `Sign in to ${await platform()}`, url: appLink(`/magic/${token}`) },
    after: ["The link works once, for 20 minutes. If you didn't ask for it, ignore this email: nobody can sign in without it."],
  });
}

/** Confirm a new address: the link goes to the new address, which only changes once it's opened. */
export async function sendEmailChangeConfirm(u: MailUser, newEmail: string): Promise<void> {
  // only the newest request works
  await cancelEmailChange(u.id);
  const token = await issueUserToken({ kind: 'verify', email: newEmail, userId: u.id, data: { change: true, from: u.email } });
  await sendMail({
    to: newEmail, userId: u.id, kind: 'email-change',
    subject: `Confirm your new email for ${await platform()}`,
    heading: 'Confirm your new email address',
    lines: [hello(u), `You asked to use this address for your ${await platform()} account instead of ${maskEmail(u.email)}.`],
    button: { label: 'Use this address', url: appLink(`/verify?token=${token}`) },
    after: ["The link works for 3 days. Until it's opened, your account keeps its current address. If you didn't ask for this, ignore this email."],
  });
  await sendMail({
    to: u.email, userId: u.id, kind: 'email-change-requested',
    subject: `A new email address was requested for your ${await platform()} account`,
    heading: 'A new email address was requested',
    lines: [hello(u), `Someone signed in to your ${await platform()} account asked to move it to ${maskEmail(newEmail)}. Nothing changes unless the link sent there is opened.`],
    after: [`If this wasn't you, change your password now at ${appLink('/account/security')}.`],
  });
}

/**
 * A move to an address that already has an account: the address's owner hears about it, and the
 * person asking sees the same answer as for any address (so addresses can't be tested).
 */
export async function sendEmailTaken(newEmail: string): Promise<void> {
  await sendMail({
    to: newEmail, kind: 'email-change-taken',
    subject: `Someone tried to use your email on ${await platform()}`,
    heading: 'This address already has an account',
    lines: [`Someone signed in to another ${await platform()} account asked to move that account to this email address. This address already has its own account, so nothing changed.`],
    after: ["If it was you, sign in with this address instead, or delete one of the two accounts. If it wasn't you, you can ignore this email."],
  });
}

/** The old address hears that the account moved. */
export async function sendEmailChanged(oldEmail: string, u: MailUser): Promise<void> {
  await sendMail({
    to: oldEmail, userId: u.id, kind: 'email-changed',
    subject: `Your ${await platform()} email address was changed`,
    heading: 'Your email address was changed',
    lines: [hello(u), `The email address on your ${await platform()} account is now ${maskEmail(u.email)}. Emails for the account go there from now on.`],
    after: ["If you didn't make this change, reply to this email or contact the platform's support right away."],
  });
}

export async function sendPasswordChanged(u: MailUser): Promise<void> {
  await sendMail({
    to: u.email, userId: u.id, kind: 'password-changed',
    subject: `Your ${await platform()} password was changed`,
    heading: 'Your password was changed',
    lines: [hello(u), `The password for your ${await platform()} account was just changed, and your other devices were signed out.`],
    after: [`If you didn't do this, choose a new password now at ${appLink('/forgot')}.`],
  });
}

export async function sendTwoStepChanged(u: MailUser, on: boolean): Promise<void> {
  await sendMail({
    to: u.email, userId: u.id, kind: on ? 'two-step-on' : 'two-step-off',
    subject: on ? `Two-step sign-in is on for your ${await platform()} account` : `Two-step sign-in was turned off on your ${await platform()} account`,
    heading: on ? 'Two-step sign-in is on' : 'Two-step sign-in is off',
    lines: on
      ? [hello(u), 'From now on, signing in takes your password and a code from your phone app. Keep your backup codes somewhere safe: each one signs you in once if you lose your phone.']
      : [hello(u), 'Two-step sign-in was turned off for your account. Signing in now takes only your password.'],
    after: [`If you didn't do this, change your password now at ${appLink('/forgot')}.`],
  });
}

/** The right password, then too many wrong codes: the password is likely known to someone else. */
export async function sendTwoStepWarning(u: MailUser, tries: number): Promise<void> {
  await sendMail({
    to: u.email, userId: u.id, kind: 'two-step-warning',
    subject: `Someone tried to sign in to your ${await platform()} account`,
    heading: 'Someone had your password, but not your code',
    lines: [
      hello(u),
      `Someone signed in to your ${await platform()} account with your password, then typed ${tries} wrong two-step codes, so the sign-in was stopped.`,
      "If it wasn't you, change your password now: two-step sign-in kept them out, but they know the password.",
    ],
    button: { label: 'Change my password', url: appLink('/account/security') },
    after: ['If it was you, nothing needs doing.'],
  });
}

/** The last email to a deleted account. */
export async function sendAccountDeleted(u: MailUser): Promise<void> {
  await sendMail({
    to: u.email, kind: 'account-deleted',
    subject: `Your ${await platform()} account was deleted`,
    heading: 'Your account was deleted',
    lines: [hello(u), `Your ${await platform()} account, the teams you followed and your alert settings are gone, and every device was signed out.`],
    after: [
      'Receipts for anything you bought stay with the platform for its records, under this email address.',
      `You're welcome back any time: create a new account at ${appLink('/signup')}.`,
    ],
  });
}

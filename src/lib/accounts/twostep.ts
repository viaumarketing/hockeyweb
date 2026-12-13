// Two-step sign-in: after the password, a code from a phone app (totp.ts), so a password guessed,
// reused from another site or read over a shoulder isn't enough. Setting it up, the code step at
// sign-in, backup codes for a lost phone, and turning it off.
import 'server-only';
import { and, eq, isNull, lt, or, sql } from 'drizzle-orm';
import { db } from '@/db';
import { users } from '@/db/schema';
import { env } from '@/lib/env';
import { qrSvg } from './qr';
import {
  backupsLeft, checkCode, grouped, hashBackupCodes, newBackupCodes, newSecret, otpauthUrl, useBackupCode,
} from './totp';
import type { UserRow } from './users';

/** Wrong codes allowed in one sign-in before it stops. */
export const SIGN_IN_TRIES = 5;

export const twoStepOn = (u: Pick<UserRow, 'totpEnabledAt' | 'totpSecret'> | null | undefined) => !!u?.totpEnabledAt && !!u.totpSecret;

export interface TwoStepStatus {
  on: boolean;
  since: Date | null;
  backupsLeft: number;
}

export function twoStepStatus(u: UserRow): TwoStepStatus {
  const on = twoStepOn(u);
  return { on, since: on ? u.totpEnabledAt : null, backupsLeft: on ? backupsLeft(u.totpBackupCodes) : 0 };
}

/**
 * Start setting it up: a new secret waits (totp_pending) until a code from the app shows the
 * phone has it. The one in use, if any, keeps working until then (moving to a new phone).
 */
export async function beginSetup(userId: number): Promise<string> {
  const secret = newSecret();
  await db.update(users).set({ totpPending: secret }).where(eq(users.id, userId));
  return secret;
}

export interface SetupInfo {
  /** the QR code, as SVG markup made here (safe to put in the page) */
  qr: string | null;
  /** the key for typing by hand, in groups of four */
  key: string;
  issuer: string;
  account: string;
  /** the otpauth:// link, which opens the app on the phone itself */
  url: string;
}

export function setupInfo(email: string, secret: string, issuer: string = env.platformName): SetupInfo {
  const url = otpauthUrl(secret, email, issuer);
  let qr: string | null = null;
  try {
    qr = qrSvg(url, { title: `QR code that adds ${issuer} to your authenticator app` });
  } catch {
    // too long for a QR code: the key is typed instead
  }
  return { qr, key: grouped(secret), issuer, account: email, url };
}

/** Stop a setup that was started: the secret waiting for its first code is dropped. */
export async function cancelSetup(userId: number): Promise<void> {
  await db.update(users).set({ totpPending: null }).where(eq(users.id, userId));
}

export type ConfirmSetup = { ok: true; codes: string[] } | { ok: false; error: string; twice?: boolean };

/** The first code from the app turns it on; the backup codes are made then and shown once. */
export async function confirmSetup(userId: number, code: string): Promise<ConfirmSetup> {
  const [u] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!u) return { ok: false, error: 'The setup ended. Start again.' };
  if (!u.totpPending) {
    // the same code sent twice (a double click): the first one turned it on
    if (twoStepOn(u) && checkCode(u.totpSecret, code) != null) return { ok: false, twice: true, error: 'Two-step sign-in is already on.' };
    return { ok: false, error: 'The setup was started again or ended. Start again.' };
  }
  const step = checkCode(u.totpPending, code);
  if (step == null) return { ok: false, error: "That code isn't right. Type the code the app shows now (your phone's clock must be set automatically)." };
  const codes = newBackupCodes();
  const hashed = await hashBackupCodes(codes);
  const done = await db.update(users).set({
    totpSecret: u.totpPending, totpPending: null, totpEnabledAt: new Date(), totpLastStep: step, totpBackupCodes: hashed,
  }).where(and(eq(users.id, userId), eq(users.totpPending, u.totpPending))).returning({ id: users.id });
  if (done.length) return { ok: true, codes };
  return { ok: false, error: 'The setup was started again in another window. Use the newest QR code.' };
}

/** New backup codes: the old ones stop working. */
export async function regenerateBackupCodes(userId: number): Promise<string[] | null> {
  const codes = newBackupCodes();
  const done = await db.update(users).set({ totpBackupCodes: await hashBackupCodes(codes) })
    .where(and(eq(users.id, userId), sql`${users.totpEnabledAt} is not null`)).returning({ id: users.id });
  return done.length ? codes : null;
}

export async function turnOff(userId: number): Promise<void> {
  await db.update(users).set({
    totpSecret: null, totpPending: null, totpEnabledAt: null, totpLastStep: null, totpBackupCodes: null,
  }).where(eq(users.id, userId));
}

export type SecondStep = { ok: true; backup: boolean; left: number } | { ok: false };

/**
 * The code typed at sign-in: the app's code (each works once) or a backup code (each works once).
 * Both are claimed with a conditional update, so two sign-ins racing with one code get it once.
 */
export async function verifySecondStep(u: UserRow, input: string): Promise<SecondStep> {
  if (!twoStepOn(u)) return { ok: false };
  const c = String(input ?? '').trim();
  if (/^\d{3}\s?\d{3}$/.test(c)) {
    const step = checkCode(u.totpSecret, c, { last: u.totpLastStep });
    if (step == null) return { ok: false };
    const done = await db.update(users).set({ totpLastStep: step })
      .where(and(eq(users.id, u.id), or(isNull(users.totpLastStep), lt(users.totpLastStep, step)))).returning({ id: users.id });
    return done.length ? { ok: true, backup: false, left: backupsLeft(u.totpBackupCodes) } : { ok: false };
  }
  const stored = u.totpBackupCodes;
  const left = await useBackupCode(stored, c);
  if (!left || !stored) return { ok: false };
  // crossed off only if the list is still the one it was checked against
  const done = await db.update(users).set({ totpBackupCodes: left })
    .where(and(eq(users.id, u.id), sql`${users.totpBackupCodes} = ${JSON.stringify(stored)}::jsonb`)).returning({ id: users.id });
  return done.length ? { ok: true, backup: true, left: left.length } : { ok: false };
}

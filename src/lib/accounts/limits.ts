// How often people may ask for account emails, new accounts and password checks. Counted in
// PostgreSQL (rate_limits), so the limits hold across every app instance.
import 'server-only';
import { allow } from '@/lib/auth/rate-limit';

const HOUR = 3600;

/** [attempts, per seconds] */
export const LIMITS = {
  /** new accounts from one internet address */
  signupIp: [10, HOUR],
  /** account emails (confirm, reset, sign-in links) asked for from one internet address */
  emailIp: [20, HOUR],
  /** emails of one kind to one address */
  emailTo: [3, HOUR],
  /** password and code checks on the account pages, per person */
  confirm: [10, 15 * 60],
  /** two-step codes typed at sign-in, per person (each sign-in also stops after five wrong) */
  twoStepUser: [10, 15 * 60],
  /** first-run setup codes tried from one internet address */
  setupIp: [20, HOUR],
  /** follows changed, per person */
  follow: [120, HOUR],
} as const satisfies Record<string, readonly [number, number]>;

export type LimitName = keyof typeof LIMITS;

/** Count one attempt; false when the limit is reached. */
export function within(name: LimitName, key: string | number): Promise<boolean> {
  const [n, sec] = LIMITS[name];
  return allow(`acct:${name}:${String(key).toLowerCase()}`, n, sec);
}

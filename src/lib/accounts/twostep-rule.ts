// When two-step sign-in is required. A league can require it of its admins or of everyone on its
// staff (office settings: "Sign-in & data"; an import from V1 brings its own rule), and the
// platform of its own admins (Platform console → Settings). Someone the rule covers who hasn't
// set it up is sent to set it up: after signing in, and whenever they open that league's office
// or the console (requireViewer() asks twoStepNeededFor()).
import 'server-only';
import { eq } from 'drizzle-orm';
import { db } from '@/db';
import { withActor, type Actor } from '@/db/actor';
import { leagueMembers, leagues, platformSettings, users } from '@/db/schema';
import { isPlatformAdmin, type Viewer } from '@/lib/auth/permissions';
import { cached, invalidate, scopes } from '@/lib/cache';
import { getLeagueBySlug } from '@/lib/leagues';

export type LeagueTwoStep = 'admin' | 'all';

export const LEAGUE_TWO_STEP: Record<LeagueTwoStep | 'off', string> = {
  off: 'Nobody has to: each person chooses',
  admin: 'League admins must use it',
  all: 'Everyone on the staff must use it (admins, scorekeepers, team managers, news editors)',
};

/** A league's rule, from its settings (twoStepRequired), or null. */
export function leagueTwoStep(settings: unknown): LeagueTwoStep | null {
  const v = (settings as { twoStepRequired?: unknown } | null | undefined)?.twoStepRequired;
  return v === 'admin' || v === 'all' ? v : null;
}

/** Does a league's rule cover someone with these roles in the league? */
export function ruleCovers(rule: LeagueTwoStep | null, roles: readonly string[]): boolean {
  if (!rule || !roles.length) return false;
  return rule === 'all' || roles.includes('admin');
}

export interface SecuritySettings {
  /** platform admins must use two-step sign-in */
  twoStepAdmins: boolean;
}

export function getSecuritySettings(): Promise<SecuritySettings> {
  return cached('settings:security', [scopes.platform()], async () => {
    const [row] = await db.select({ value: platformSettings.value }).from(platformSettings).where(eq(platformSettings.key, 'security')).limit(1);
    return { twoStepAdmins: (row?.value as Partial<SecuritySettings> | null)?.twoStepAdmins === true };
  });
}

export async function saveSecuritySettings(v: SecuritySettings, actor: Actor): Promise<void> {
  const value = { twoStepAdmins: !!v.twoStepAdmins };
  await withActor(actor, tx => tx.insert(platformSettings).values({ key: 'security', value })
    .onConflictDoUpdate({ target: platformSettings.key, set: { value, updatedAt: new Date() } }));
  invalidate(scopes.platform());
}

/** The page that sets it up, coming back to `next` once it's on. */
export const twoStepSetupPath = (next: string) => `/account/security/two-step?required=1&next=${encodeURIComponent(next)}`;

/**
 * Whose rule sends this person to set up two-step sign-in before this page: 'platform', a
 * league's name, or null (go ahead). Only the offices (/office/<league>) and the console (/admin)
 * are guarded. Someone signed in as another person (impersonating) isn't sent anywhere.
 */
export async function twoStepNeededFor(v: Viewer, path: string): Promise<string | null> {
  if (v.twoStepOn || v.impersonatorId) return null;
  const admin = /^\/admin(\/|\?|$)/.test(path);
  const slug = /^\/office\/([^/?#]+)/.exec(path)?.[1];
  if (!admin && !slug) return null;
  if (isPlatformAdmin(v) && (await getSecuritySettings()).twoStepAdmins) return 'platform';
  if (!slug) return null;
  let key: string;
  try {
    key = decodeURIComponent(slug);
  } catch {
    return null;
  }
  const league = await getLeagueBySlug(key);
  if (!league) return null;
  const roles = v.memberships.filter(m => m.leagueId === league.id).map(m => m.role);
  return ruleCovers(leagueTwoStep(league.settings), roles) ? league.name : null;
}

/**
 * Right after signing in: must this person set up two-step sign-in first? A platform admin under
 * the platform's rule, or someone on the staff of a league whose rule covers their role.
 */
export async function twoStepNeededAtSignIn(userId: number): Promise<boolean> {
  const [u] = await db.select({ platformRole: users.platformRole, on: users.totpEnabledAt, secret: users.totpSecret }).from(users).where(eq(users.id, userId)).limit(1);
  if (!u || (u.on && u.secret)) return false;
  if ((u.platformRole === 'owner' || u.platformRole === 'admin') && (await getSecuritySettings()).twoStepAdmins) return true;
  const rows = await db.select({ role: leagueMembers.role, settings: leagues.settings }).from(leagueMembers)
    .innerJoin(leagues, eq(leagues.id, leagueMembers.leagueId)).where(eq(leagueMembers.userId, userId));
  return rows.some(r => ruleCovers(leagueTwoStep(r.settings), [r.role]));
}

/** Where to go once signed in: `next`, or first the two-step setup if a rule requires it. */
export async function afterSignIn(userId: number, next: string): Promise<string> {
  try {
    return (await twoStepNeededAtSignIn(userId)) ? twoStepSetupPath(next) : next;
  } catch (err) {
    // the offices still check; signing in never fails over this
    console.error('[auth] two-step rule:', (err as Error).message);
    return next;
  }
}

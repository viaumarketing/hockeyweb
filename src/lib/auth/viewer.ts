// The signed-in person, once per request (React cache), with their roles in every league.
// Guards stop a page or a save: requireViewer() sends people to sign in, the others render 403.
import { cache } from 'react';
import { cookies, headers } from 'next/headers';
import { forbidden, redirect } from 'next/navigation';
import { eq } from 'drizzle-orm';
import { db } from '@/db';
import { leagueMembers } from '@/db/schema';
import type { LeagueRole } from '@/db/schema/leagues';
import { readSession, SESSION_COOKIE, type SessionRow, type UserRow } from './session';
import {
  canEditNews, canEditTeam, isLeagueAdmin, isLeagueStaff, isPlatformAdmin, type Membership, type Viewer,
} from './permissions';

export type { Viewer } from './permissions';

export const getSession = cache(async (): Promise<{ session: SessionRow; user: UserRow; token: string } | null> => {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const row = await readSession(token);
  return row ? { ...row, token } : null;
});

export function toViewer(user: UserRow, memberships: Membership[], impersonatorId: number | null = null): Viewer {
  const pr = user.platformRole === 'owner' || user.platformRole === 'admin' ? user.platformRole : null;
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    platformRole: pr,
    emailVerified: !!user.emailVerifiedAt,
    twoStepOn: !!user.totpEnabledAt,
    memberships,
    impersonatorId,
  };
}

export async function loadMemberships(userId: number): Promise<Membership[]> {
  const rows = await db.select({ leagueId: leagueMembers.leagueId, role: leagueMembers.role, teamId: leagueMembers.teamId })
    .from(leagueMembers).where(eq(leagueMembers.userId, userId));
  return rows.map(r => ({ leagueId: r.leagueId, role: r.role as LeagueRole, teamId: r.teamId }));
}

/** The signed-in person, or null. A sign-in still waiting for its two-step code doesn't count. */
export const getViewer = cache(async (): Promise<Viewer | null> => {
  const s = await getSession();
  if (!s || s.session.twoStepPending) return null;
  return toViewer(s.user, await loadMemberships(s.user.id), s.session.impersonatorId);
});

/** The page's own address, to come back to after signing in. */
async function currentPath(): Promise<string> {
  const h = await headers();
  return h.get('x-hw-path') || '/';
}

export async function requireViewer(next?: string): Promise<Viewer> {
  const v = await getViewer();
  if (!v) redirect(`/login?next=${encodeURIComponent(next || (await currentPath()))}`);
  if (!v.twoStepOn && !v.impersonatorId) await twoStepGate(v);
  return v;
}

/** The offices and the console first send someone a two-step rule covers, who hasn't set it up, to set it up. */
async function twoStepGate(v: Viewer): Promise<void> {
  const path = await currentPath();
  if (!/^\/(office|admin)(\/|\?|$)/.test(path)) return;
  // loaded only here: the rule reads leagues and settings, which load this module
  const { twoStepNeededFor, twoStepSetupPath } = await import('@/lib/accounts/twostep-rule');
  if (await twoStepNeededFor(v, path)) redirect(twoStepSetupPath(path));
}

export async function requirePlatformAdmin(): Promise<Viewer> {
  const v = await requireViewer();
  if (!isPlatformAdmin(v)) forbidden();
  return v;
}

export async function requireLeagueStaff(leagueId: number): Promise<Viewer> {
  const v = await requireViewer();
  if (!isLeagueStaff(v, leagueId)) forbidden();
  return v;
}

export async function requireLeagueAdmin(leagueId: number): Promise<Viewer> {
  const v = await requireViewer();
  if (!isLeagueAdmin(v, leagueId)) forbidden();
  return v;
}

export async function requireTeamEditor(leagueId: number, teamId: number): Promise<Viewer> {
  const v = await requireViewer();
  if (!canEditTeam(v, leagueId, teamId)) forbidden();
  return v;
}

export async function requireNewsEditor(leagueId: number, teamId?: number | null): Promise<Viewer> {
  const v = await requireViewer();
  if (!canEditNews(v, leagueId, teamId)) forbidden();
  return v;
}

/** The visitor's address, as Railway's proxy saw it (the last X-Forwarded-For entry it added). */
export async function clientIp(): Promise<string | null> {
  const h = await headers();
  const xff = h.get('x-forwarded-for');
  if (xff) {
    const list = xff.split(',').map(s => s.trim()).filter(Boolean);
    const hops = Number(process.env.TRUST_PROXY_HOPS ?? 1) || 1;
    return list[Math.max(0, list.length - hops)] || null;
  }
  return h.get('x-real-ip');
}

export async function userAgent(): Promise<string | null> {
  return (await headers()).get('user-agent');
}

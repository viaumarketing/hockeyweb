// Who is in the league office and what they may do there. Every office page and every office
// action starts with office(slug): it finds the league, makes sure the person is signed in and has
// a role in it, and says what that role allows. Pages and actions check again for each row they
// touch (canTeam, requireTeam): a team manager's form can name any id.
import { cache } from 'react';
import { headers } from 'next/headers';
import { forbidden, notFound, redirect } from 'next/navigation';
import type { Actor } from '@/db/actor';
import {
  displayName, isLeagueAdmin, isLeagueStaff, isPlatformAdmin, managedTeamIds, roleLabel, rolesIn, type Viewer,
} from '@/lib/auth/permissions';
import { clientIp, requireViewer } from '@/lib/auth/viewer';
import { leaguePlanState } from '@/lib/billing/standing';
import { getLeagueBySlug, pickSeason, type League, type SeasonRow } from '@/lib/leagues';

export interface Office {
  league: League;
  viewer: Viewer;
  /** /office/<slug> */
  base: string;
  /** the league office: everything */
  isAdmin: boolean;
  /** league admins and scorekeepers: every game, the officials' crews */
  isScorekeeper: boolean;
  /** league admins and news editors */
  isEditor: boolean;
  /** the teams this person manages (team managers) */
  teamIds: number[];
  /** recorded in the change history: platform-admin, admin, scorekeeper, team, editor */
  role: string;
  /** shown on pages: League admin, Scorekeeper... */
  roleName: string;
}

export const office = cache(async (slug: string): Promise<Office> => {
  const league = await getLeagueBySlug(String(slug || ''));
  if (!league) notFound();
  const viewer = await requireViewer();
  if (!isLeagueStaff(viewer, league.id)) forbidden();
  await billingLock(league, isPlatformAdmin(viewer));
  const roles = rolesIn(viewer, league.id);
  const isAdmin = isLeagueAdmin(viewer, league.id);
  const role = roles.includes('admin') ? 'admin'
    : isPlatformAdmin(viewer) ? 'platform-admin'
      : roles.includes('scorekeeper') ? 'scorekeeper'
        : roles.includes('team') ? 'team'
          : roles[0] || 'staff';
  return {
    league,
    viewer,
    base: `/office/${league.slug}`,
    isAdmin,
    isScorekeeper: isAdmin || roles.includes('scorekeeper'),
    isEditor: isAdmin || roles.includes('editor'),
    teamIds: managedTeamIds(viewer, league.id),
    role,
    roleName: roleLabel(viewer, league.id),
  };
});

/**
 * A league whose plan isn't paid for (a sign-up not finished, or a plan that ran out and its grace
 * period with it) opens its office on Plan & billing only. The platform's own admins still get in.
 */
export async function billingLock(league: Pick<League, 'id' | 'slug'>, platformAdmin: boolean): Promise<void> {
  if (platformAdmin) return;
  const { standing } = await leaguePlanState(league.id);
  if (!standing.officeLocked) return;
  const billing = `/office/${league.slug}/billing`;
  const path = (await headers()).get('x-hw-path') ?? '';
  if (path === billing || path.startsWith(`${billing}/`) || path.startsWith(`${billing}?`)) return;
  redirect(billing);
}

/** The league office only (403 for anyone else). */
export async function officeAdmin(slug: string): Promise<Office> {
  const o = await office(slug);
  if (!o.isAdmin) forbidden();
  return o;
}

/** League admins and scorekeepers. */
export async function officeScorekeeper(slug: string): Promise<Office> {
  const o = await office(slug);
  if (!o.isScorekeeper) forbidden();
  return o;
}

/** League admins, and team managers for their own teams. */
export const canTeam = (o: Office, teamId: number): boolean => o.isAdmin || o.teamIds.includes(teamId);

export function requireTeam(o: Office, teamId: number): void {
  if (!canTeam(o, teamId)) forbidden();
}

/** Team pages and players: the league office and team managers. */
export async function officeTeams(slug: string): Promise<Office> {
  const o = await office(slug);
  if (!o.isAdmin && !o.teamIds.length) forbidden();
  return o;
}

/** The author of a save, for the change history. */
export async function actorFor(o: Office, via: string): Promise<Actor> {
  return {
    userId: o.viewer.id,
    name: displayName(o.viewer),
    role: o.role,
    leagueId: o.league.id,
    via: `office: ${via}`,
    ip: await clientIp(),
  };
}

/** A positive integer id from a route segment, a query string or a form, or null. */
export function toId(v: unknown): number | null {
  const s = Array.isArray(v) ? v[0] : v;
  if (typeof s !== 'string' && typeof s !== 'number') return null;
  const n = Number(s);
  return Number.isInteger(n) && n > 0 && n < 2 ** 31 ? n : null;
}

/** The season a page shows (?season=, or the current one). */
export function officeSeason(o: Office, requested: string | string[] | undefined): Promise<SeasonRow | null> {
  return pickSeason(o.league.id, requested ?? null);
}

/** The first value of a query string parameter. */
export const qs = (v: string | string[] | undefined): string => (Array.isArray(v) ? v[0] ?? '' : v ?? '');

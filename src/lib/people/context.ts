// Who may open each part of the league office (content, rules, people, discipline), and the
// transaction every save runs in, so the change history records who made it and from where.
import 'server-only';
import { forbidden, notFound } from 'next/navigation';
import type { Tx } from '@/db';
import { withActor } from '@/db/actor';
import type { LeagueRole } from '@/db/schema/leagues';
import {
  canEditNews, displayName, isLeagueAdmin, isPlatformAdmin, managedTeamIds, rolesIn, type Viewer,
} from '@/lib/auth/permissions';
import { clientIp, requireLeagueAdmin, requireViewer } from '@/lib/auth/viewer';
import { getLeagueBySlug, type League } from '@/lib/leagues';
import { billingLock } from '@/lib/office/context';

export interface Office {
  league: League;
  viewer: Viewer;
  /** '/office/<slug>' */
  base: string;
}

export async function officeLeague(slug: string): Promise<League> {
  const league = await getLeagueBySlug(String(slug || ''));
  if (!league) notFound();
  return league;
}

const office = (league: League, viewer: Viewer): Office => ({ league, viewer, base: `/office/${league.slug}` });

/** Settings, rules, staff, history, discipline, movement, awards: the league's admins. */
export async function adminOffice(slug: string): Promise<Office> {
  const league = await officeLeague(slug);
  const viewer = await requireLeagueAdmin(league.id);
  await billingLock(league, isPlatformAdmin(viewer));
  return office(league, viewer);
}

export interface TeamsOffice extends Office {
  /** the league's admins (and the platform's): every team */
  isAdmin: boolean;
  /** the teams a team manager runs (empty for admins, who run them all) */
  teamIds: number[];
}

/** Trades, waivers, player lists, suspensions, home dates: the league's admins, and team managers for their own teams. */
export async function teamsOffice(slug: string): Promise<TeamsOffice> {
  const league = await officeLeague(slug);
  const viewer = await requireViewer();
  const isAdmin = isLeagueAdmin(viewer, league.id);
  const teamIds = isAdmin ? [] : managedTeamIds(viewer, league.id);
  if (!isAdmin && !teamIds.length) forbidden();
  await billingLock(league, isPlatformAdmin(viewer));
  return { ...office(league, viewer), isAdmin, teamIds };
}

/** May this person act for the team (the league's admins for every team)? */
export const runsTeam = (o: Pick<TeamsOffice, 'isAdmin' | 'teamIds'>, teamId: number | null | undefined): boolean =>
  !!teamId && (o.isAdmin || o.teamIds.includes(teamId));

/** The league's admins only, on a page or action team managers also open. */
export function adminsOnly(o: Pick<TeamsOffice, 'isAdmin'>): void {
  if (!o.isAdmin) forbidden();
}

/** Sponsors and the media library: admins and editors. */
export async function contentOffice(slug: string): Promise<Office> {
  const league = await officeLeague(slug);
  const viewer = await requireViewer();
  if (!canManageContent(viewer, league.id)) forbidden();
  await billingLock(league, isPlatformAdmin(viewer));
  return office(league, viewer);
}

/** News: admins and editors (every story), team managers (their teams' stories). */
export async function newsOffice(slug: string): Promise<Office> {
  const league = await officeLeague(slug);
  const viewer = await requireViewer();
  if (!canEditNews(viewer, league.id) && !managedTeamIds(viewer, league.id).length) forbidden();
  await billingLock(league, isPlatformAdmin(viewer));
  return office(league, viewer);
}

export function canManageContent(v: Viewer | null, leagueId: number): boolean {
  return isLeagueAdmin(v, leagueId) || rolesIn(v, leagueId).includes('editor');
}

/** Every story in the league, rather than only the stories of the teams they manage. */
export const editsAllNews = (v: Viewer | null, leagueId: number) => canEditNews(v, leagueId, null);

/** The role recorded in the change history. */
export function actorRole(v: Viewer, leagueId: number): string {
  const roles = rolesIn(v, leagueId);
  for (const r of ['admin', 'editor', 'scorekeeper', 'team'] as LeagueRole[]) if (roles.includes(r)) return r;
  return isPlatformAdmin(v) ? 'platform-admin' : 'fan';
}

/** Run a save as the signed-in person: one transaction, recorded in the change history. */
export async function audited<T>(o: Office, via: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return withActor({
    userId: o.viewer.id,
    name: displayName(o.viewer),
    role: actorRole(o.viewer, o.league.id),
    leagueId: o.league.id,
    via: `office: ${via}`,
    ip: await clientIp(),
  }, fn);
}

/** A whole number from a form or a URL, or null. */
export function idOf(v: unknown): number | null {
  const s = String(v ?? '').trim();
  if (!/^\d{1,10}$/.test(s)) return null;
  const n = Number(s);
  return n > 0 && n <= 2_147_483_647 ? n : null;
}

// Who may do what. Pure functions on the signed-in person (a Viewer); the guards in viewer.ts
// use them to stop a page or a save. Platform admins may do everything everywhere.
import type { LeagueRole } from '@/db/schema/leagues';

export interface Membership {
  leagueId: number;
  role: LeagueRole;
  teamId: number | null;
}

export interface Viewer {
  id: number;
  email: string;
  name: string | null;
  platformRole: 'owner' | 'admin' | null;
  emailVerified: boolean;
  twoStepOn: boolean;
  memberships: Membership[];
  /** a platform admin viewing as this person */
  impersonatorId: number | null;
}

export const displayName = (v: Pick<Viewer, 'name' | 'email'>) => v.name?.trim() || v.email.split('@')[0];

export function isPlatformAdmin(v: Viewer | null | undefined): boolean {
  return !!v && (v.platformRole === 'owner' || v.platformRole === 'admin');
}

export function isPlatformOwner(v: Viewer | null | undefined): boolean {
  return !!v && v.platformRole === 'owner';
}

export function rolesIn(v: Viewer | null | undefined, leagueId: number): LeagueRole[] {
  if (!v) return [];
  return [...new Set(v.memberships.filter(m => m.leagueId === leagueId).map(m => m.role))];
}

/** The league office: platform admins and the league's admins. */
export function isLeagueAdmin(v: Viewer | null | undefined, leagueId: number): boolean {
  return isPlatformAdmin(v) || rolesIn(v, leagueId).includes('admin');
}

/** Anyone with a role in the league (or the platform's admins). */
export function isLeagueStaff(v: Viewer | null | undefined, leagueId: number): boolean {
  return isPlatformAdmin(v) || rolesIn(v, leagueId).length > 0;
}

/** Teams this person manages in a league. */
export function managedTeamIds(v: Viewer | null | undefined, leagueId: number): number[] {
  if (!v) return [];
  return v.memberships.filter(m => m.leagueId === leagueId && m.role === 'team' && m.teamId).map(m => m.teamId as number);
}

export function canEditTeam(v: Viewer | null | undefined, leagueId: number, teamId: number): boolean {
  return isLeagueAdmin(v, leagueId) || managedTeamIds(v, leagueId).includes(teamId);
}

export function canEditNews(v: Viewer | null | undefined, leagueId: number, teamId?: number | null): boolean {
  if (isLeagueAdmin(v, leagueId) || rolesIn(v, leagueId).includes('editor')) return true;
  return !!teamId && managedTeamIds(v, leagueId).includes(teamId);
}

export interface ScoreableGame {
  leagueId: number;
  homeTeamId: number;
  awayTeamId: number;
  status: string;
  officialAt?: Date | null;
}

/**
 * Score a game: the league office and scorekeepers, any game; a team manager, their own team's
 * games until they are final. Once the referee signs the sheet (official), the league office only.
 */
export function canScoreGame(v: Viewer | null | undefined, g: ScoreableGame): boolean {
  if (!v) return false;
  if (isLeagueAdmin(v, g.leagueId)) return true;
  if (g.officialAt) return false;
  if (rolesIn(v, g.leagueId).includes('scorekeeper')) return true;
  const mine = managedTeamIds(v, g.leagueId);
  return (mine.includes(g.homeTeamId) || mine.includes(g.awayTeamId)) && g.status !== 'final';
}

/** Leagues whose office this person can open (platform admins: every league). */
export function officeLeagueIds(v: Viewer | null | undefined): number[] | 'all' {
  if (!v) return [];
  if (isPlatformAdmin(v)) return 'all';
  return [...new Set(v.memberships.map(m => m.leagueId))];
}

/** The role shown in the office and recorded in the change history. */
export function roleLabel(v: Viewer, leagueId?: number | null): string {
  if (leagueId) {
    const roles = rolesIn(v, leagueId);
    if (roles.includes('admin')) return 'League admin';
    if (roles.includes('editor')) return 'Editor';
    if (roles.includes('scorekeeper')) return 'Scorekeeper';
    if (roles.includes('team')) return 'Team manager';
  }
  if (v.platformRole === 'owner') return 'Platform owner';
  if (v.platformRole === 'admin') return 'Platform admin';
  return 'Fan';
}

export const ROLE_LABELS: Record<LeagueRole, string> = {
  admin: 'League admin',
  editor: 'Editor (news & media)',
  scorekeeper: 'Scorekeeper',
  team: 'Team manager',
};

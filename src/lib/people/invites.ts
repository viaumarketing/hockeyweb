// Invitations to help run a league. An admin invites an email address to a role; the person gets a
// link (a user token of kind 'invite', data {leagueId, role, teamId}) and, when they follow it,
// signs in or creates their account and gets the role. Nobody gets office access without saying yes.
import 'server-only';
import { and, desc, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import { db, type Executor } from '@/db';
import { leagueMembers, leagues, teams, users, userTokens } from '@/db/schema';
import { LEAGUE_ROLES, type LeagueRole } from '@/db/schema/leagues';
import { ROLE_LABELS } from '@/lib/auth/permissions';
import { issueUserToken, TOKEN_TTL_MIN } from '@/lib/auth/user-tokens';
import { env } from '@/lib/env';
import { sendMail } from '@/lib/mail';

export interface InviteData {
  leagueId: number;
  role: LeagueRole;
  teamId: number | null;
  invitedBy?: number | null;
  invitedByName?: string | null;
}

export interface PendingInvite extends InviteData {
  tokenHash: string;
  email: string;
  teamName: string | null;
  createdAt: Date;
  expiresAt: Date;
}

/** The invitation a token's data describes, or null when it isn't one. */
export function readInvite(data: unknown): InviteData | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  const leagueId = Number(d.leagueId);
  const role = String(d.role || '') as LeagueRole;
  const teamId = d.teamId == null || d.teamId === '' ? null : Number(d.teamId);
  if (!Number.isInteger(leagueId) || leagueId <= 0) return null;
  if (!LEAGUE_ROLES.includes(role)) return null;
  if (teamId !== null && (!Number.isInteger(teamId) || teamId <= 0)) return null;
  if (role === 'team' && !teamId) return null;
  return {
    leagueId, role, teamId: role === 'team' ? teamId : null,
    invitedBy: d.invitedBy == null ? null : Number(d.invitedBy) || null,
    invitedByName: d.invitedByName == null ? null : String(d.invitedByName),
  };
}

/** "Team manager · Ironwood Miners" */
export function roleText(role: LeagueRole, teamName?: string | null): string {
  return role === 'team' && teamName ? `${ROLE_LABELS.team} · ${teamName}` : ROLE_LABELS[role];
}

const inLeague = (leagueId: number) => sql`(${userTokens.data} ->> 'leagueId')::int = ${leagueId}`;

/** Invitations to the league that still work, newest first. */
export async function pendingInvites(leagueId: number): Promise<PendingInvite[]> {
  const rows = await db.select().from(userTokens)
    .where(and(eq(userTokens.kind, 'invite'), isNull(userTokens.usedAt), gt(userTokens.expiresAt, new Date()), inLeague(leagueId)))
    .orderBy(desc(userTokens.createdAt));
  const invites = rows.flatMap(r => {
    const d = readInvite(r.data);
    return d && d.leagueId === leagueId ? [{ ...d, tokenHash: r.tokenHash, email: r.email, createdAt: r.createdAt, expiresAt: r.expiresAt, teamName: null as string | null }] : [];
  });
  const teamIds = [...new Set(invites.map(i => i.teamId).filter((x): x is number => !!x))];
  if (teamIds.length) {
    const names = new Map((await db.select({ id: teams.id, city: teams.city, name: teams.name }).from(teams)
      .where(and(eq(teams.leagueId, leagueId), inArray(teams.id, teamIds)))).map(t => [t.id, `${t.city || ''} ${t.name}`.trim()]));
    for (const i of invites) i.teamName = i.teamId ? names.get(i.teamId) ?? null : null;
  }
  return invites;
}

/** One pending invitation of the league, by its stored hash. */
export async function findInvite(leagueId: number, tokenHash: string): Promise<PendingInvite | null> {
  const all = await pendingInvites(leagueId);
  return all.find(i => i.tokenHash === tokenHash) ?? null;
}

/** Stop an invitation's link from working. False when it isn't a pending invitation of the league. */
export async function revokeInvite(leagueId: number, tokenHash: string, ex: Executor = db): Promise<boolean> {
  const r = await ex.update(userTokens).set({ usedAt: new Date() })
    .where(and(eq(userTokens.tokenHash, tokenHash), eq(userTokens.kind, 'invite'), isNull(userTokens.usedAt), inLeague(leagueId)))
    .returning({ email: userTokens.email });
  return r.length > 0;
}

/** Does the address already hold this role in the league? */
export async function alreadyHasRole(leagueId: number, email: string, role: LeagueRole, teamId: number | null): Promise<boolean> {
  const [row] = await db.select({ id: leagueMembers.id }).from(leagueMembers)
    .innerJoin(users, eq(users.id, leagueMembers.userId))
    .where(and(
      eq(leagueMembers.leagueId, leagueId), eq(users.email, email.trim().toLowerCase()), eq(leagueMembers.role, role),
      teamId ? eq(leagueMembers.teamId, teamId) : isNull(leagueMembers.teamId),
    )).limit(1);
  return !!row;
}

export const INVITE_DAYS = Math.round(TOKEN_TTL_MIN.invite / (24 * 60));

/**
 * Send an invitation: a new link, and the email with it. An earlier invitation of the same address
 * to the same role stops working, so only the newest link is live.
 */
export async function sendInvite(opts: {
  leagueId: number; email: string; role: LeagueRole; teamId: number | null; invitedBy: { id: number; name: string };
}): Promise<{ token: string; mailId: number | null }> {
  const email = opts.email.trim().toLowerCase();
  const [league] = await db.select({ id: leagues.id, name: leagues.name }).from(leagues).where(eq(leagues.id, opts.leagueId)).limit(1);
  if (!league) throw new Error('No such league');
  let teamName: string | null = null;
  if (opts.role === 'team' && opts.teamId) {
    const [t] = await db.select({ city: teams.city, name: teams.name }).from(teams).where(and(eq(teams.id, opts.teamId), eq(teams.leagueId, league.id))).limit(1);
    if (!t) throw new Error('No such team');
    teamName = `${t.city || ''} ${t.name}`.trim();
  }
  const [existing] = await db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
  const data: InviteData = {
    leagueId: league.id, role: opts.role, teamId: opts.role === 'team' ? opts.teamId : null,
    invitedBy: opts.invitedBy.id, invitedByName: opts.invitedBy.name,
  };
  const token = await db.transaction(async tx => {
    await tx.update(userTokens).set({ usedAt: new Date() }).where(and(
      eq(userTokens.kind, 'invite'), eq(userTokens.email, email), isNull(userTokens.usedAt), inLeague(league.id),
      sql`${userTokens.data} ->> 'role' = ${opts.role}`,
      sql`coalesce(${userTokens.data} ->> 'teamId', '') = ${data.teamId ? String(data.teamId) : ''}`,
    ));
    return issueUserToken({ kind: 'invite', email, userId: existing?.id ?? null, data: { ...data } }, tx);
  });
  const what = roleText(opts.role, teamName);
  const mailId = await sendMail({
    to: email,
    subject: `${opts.invitedBy.name} invited you to help run ${league.name}`,
    heading: `Help run ${league.name}`,
    lines: [
      `${opts.invitedBy.name} invited you to help run ${league.name} in its league office. Your role: ${what}.`,
      existing
        ? 'Accept with the button below; you’ll sign in with your account if you aren’t signed in already.'
        : 'Accept with the button below and choose a password: that creates your account, which works on every league of the platform.',
    ],
    button: { label: 'Accept the invitation', url: `${env.appUrl}/invite/${token}` },
    after: [`The link works once, for ${INVITE_DAYS} days. If you weren’t expecting this, you can ignore it.`],
    leagueId: league.id,
    userId: existing?.id ?? null,
    kind: 'invite',
  });
  return { token, mailId };
}

/** What the person following the link is offered. */
export interface InviteView {
  email: string;
  data: InviteData;
  league: { id: number; slug: string; name: string; status: string; timezone: string };
  teamName: string | null;
  hasAccount: boolean;
  expiresAt: Date;
}

export async function describeInvite(row: { email: string; data: unknown; expiresAt: Date } | null): Promise<InviteView | null> {
  if (!row) return null;
  const data = readInvite(row.data);
  if (!data) return null;
  const [league] = await db.select({ id: leagues.id, slug: leagues.slug, name: leagues.name, status: leagues.status, timezone: leagues.timezone }).from(leagues).where(eq(leagues.id, data.leagueId)).limit(1);
  if (!league || league.status === 'archived') return null;
  let teamName: string | null = null;
  if (data.teamId) {
    const [t] = await db.select({ city: teams.city, name: teams.name }).from(teams).where(and(eq(teams.id, data.teamId), eq(teams.leagueId, league.id))).limit(1);
    if (!t) return null;
    teamName = `${t.city || ''} ${t.name}`.trim();
  }
  const [u] = await db.select({ id: users.id }).from(users).where(eq(users.email, row.email)).limit(1);
  return { email: row.email, data, league, teamName, hasAccount: !!u, expiresAt: row.expiresAt };
}

/** Give the role an accepted invitation describes (once; a second time changes nothing). */
export async function grantRole(ex: Executor, userId: number, d: InviteData): Promise<void> {
  // the person who invited may have closed their account since
  const [by] = d.invitedBy ? await ex.select({ id: users.id }).from(users).where(eq(users.id, d.invitedBy)).limit(1) : [];
  await ex.insert(leagueMembers)
    .values({ leagueId: d.leagueId, userId, role: d.role, teamId: d.role === 'team' ? d.teamId : null, createdBy: by?.id ?? null })
    .onConflictDoNothing();
}

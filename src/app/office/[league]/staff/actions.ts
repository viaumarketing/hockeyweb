'use server';
// Staff & roles: invitations to the league office and the roles people hold.
import { and, count, eq, isNull, ne } from 'drizzle-orm';
import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { db } from '@/db';
import { leagueMembers, teams, users } from '@/db/schema';
import { LEAGUE_ROLES, type LeagueRole } from '@/db/schema/leagues';
import { displayName, ROLE_LABELS } from '@/lib/auth/permissions';
import { allow } from '@/lib/auth/rate-limit';
import { f, parseForm, withFlash, type FormState } from '@/lib/forms';
import { mailConfigured } from '@/lib/mail';
import { adminOffice, audited, idOf, type Office } from '@/lib/people/context';
import { refuse } from '@/lib/people/forms';
import { alreadyHasRole, findInvite, INVITE_DAYS, revokeInvite, sendInvite } from '@/lib/people/invites';

const roleSchema = z.object({
  role: z.enum(LEAGUE_ROLES, { message: 'Choose a role' }),
  teamId: f.optInt(1),
});

/** The team a team manager runs: one of this league's teams. */
async function checkTeam(o: Office, role: LeagueRole, teamId: number | null): Promise<{ teamId: number | null; error?: string }> {
  if (role !== 'team') return { teamId: null };
  if (!teamId) return { teamId: null, error: 'Pick the team this manager runs.' };
  const [t] = await db.select({ id: teams.id }).from(teams).where(and(eq(teams.id, teamId), eq(teams.leagueId, o.league.id))).limit(1);
  return t ? { teamId: t.id } : { teamId: null, error: 'Pick one of the league’s teams.' };
}

/** Rate limits on invitations: per league, per admin, and per address. */
async function inviteAllowed(o: Office, email: string): Promise<boolean> {
  return (await allow(`invite:league:${o.league.id}`, 40, 3600))
    && (await allow(`invite:by:${o.viewer.id}`, 80, 86_400))
    && (await allow(`invite:to:${o.league.id}:${email}`, 6, 86_400));
}

const outboxNote = () => (mailConfigured() ? '' : ' Email isn’t set up on the platform yet, so the message waits in the platform’s outbox.');

export async function inviteStaff(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await adminOffice(slug);
  const p = parseForm(roleSchema.extend({ email: f.email() }), fd);
  if (!p.ok) return p.state;
  const { email, role } = p.data;
  const t = await checkTeam(o, role, p.data.teamId);
  if (t.error) return refuse(fd, t.error, 'teamId');
  if (await alreadyHasRole(o.league.id, email, role, t.teamId)) return refuse(fd, `${email} already has the role ${ROLE_LABELS[role]} here.`, 'email');
  if (!(await inviteAllowed(o, email))) return refuse(fd, 'That’s a lot of invitations at once. Wait a while and try again.');
  await sendInvite({ leagueId: o.league.id, email, role, teamId: t.teamId, invitedBy: { id: o.viewer.id, name: displayName(o.viewer) } });
  refresh();
  return { ok: true, message: `Invitation sent to ${email}. The link works for ${INVITE_DAYS} days.${outboxNote()}` };
}

export async function resendInvite(slug: string, tokenHash: string): Promise<void> {
  const o = await adminOffice(slug);
  const back = `${o.base}/staff`;
  const inv = await findInvite(o.league.id, String(tokenHash || ''));
  if (!inv) redirect(withFlash(back, { err: 'That invitation was already answered, cancelled or has expired.' }));
  if (!(await inviteAllowed(o, inv.email))) redirect(withFlash(back, { err: 'That’s a lot of invitations at once. Wait a while and try again.' }));
  await revokeInvite(o.league.id, inv.tokenHash);
  await sendInvite({ leagueId: o.league.id, email: inv.email, role: inv.role, teamId: inv.teamId, invitedBy: { id: o.viewer.id, name: displayName(o.viewer) } });
  redirect(withFlash(back, { ok: `Sent a new link to ${inv.email}; the old one no longer works.${outboxNote()}` }));
}

export async function cancelInvite(slug: string, tokenHash: string): Promise<void> {
  const o = await adminOffice(slug);
  const back = `${o.base}/staff`;
  const inv = await findInvite(o.league.id, String(tokenHash || ''));
  if (!inv || !(await revokeInvite(o.league.id, inv.tokenHash))) redirect(withFlash(back, { err: 'That invitation was already answered, cancelled or has expired.' }));
  redirect(withFlash(back, { ok: `Cancelled the invitation to ${inv.email}.` }));
}

/** The league's other admins whose accounts work. */
async function otherAdmins(leagueId: number, memberId: number): Promise<number> {
  const [{ n }] = await db.select({ n: count() }).from(leagueMembers)
    .innerJoin(users, eq(users.id, leagueMembers.userId))
    .where(and(eq(leagueMembers.leagueId, leagueId), eq(leagueMembers.role, 'admin'), ne(leagueMembers.id, memberId), isNull(users.disabledAt)));
  return n;
}

async function membership(o: Office, memberId: number) {
  const [m] = await db.select({ id: leagueMembers.id, userId: leagueMembers.userId, role: leagueMembers.role, teamId: leagueMembers.teamId, email: users.email, name: users.name })
    .from(leagueMembers).innerJoin(users, eq(users.id, leagueMembers.userId))
    .where(and(eq(leagueMembers.id, memberId), eq(leagueMembers.leagueId, o.league.id))).limit(1);
  return m ? { ...m, role: m.role as LeagueRole } : null;
}

export async function changeRole(slug: string, memberId: number, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await adminOffice(slug);
  const m = await membership(o, idOf(memberId) ?? 0);
  if (!m) return refuse(fd, 'That role is no longer in this league.');
  const p = parseForm(roleSchema, fd);
  if (!p.ok) return p.state;
  const t = await checkTeam(o, p.data.role, p.data.teamId);
  if (t.error) return refuse(fd, t.error, 'teamId');
  if (p.data.role === m.role && t.teamId === m.teamId) return { ok: true, message: 'Nothing changed.' };
  if (m.role === 'admin' && p.data.role !== 'admin' && (await otherAdmins(o.league.id, m.id)) === 0) {
    return refuse(fd, 'Every league needs an admin. Invite another admin before changing this one.', 'role');
  }
  if (await alreadyHasRole(o.league.id, m.email, p.data.role, t.teamId)) return refuse(fd, `${m.name || m.email} already has that role.`, 'role');
  await audited(o, 'staff', tx => tx.update(leagueMembers).set({ role: p.data.role, teamId: t.teamId })
    .where(and(eq(leagueMembers.id, m.id), eq(leagueMembers.leagueId, o.league.id))));
  if (m.userId === o.viewer.id && m.role === 'admin' && p.data.role !== 'admin') redirect(withFlash(`/office/${o.league.slug}`, { ok: 'You are no longer an admin of this league.' }));
  refresh();
  return { ok: true, message: `${m.name || m.email} is now ${ROLE_LABELS[p.data.role]}.` };
}

export async function removeRole(slug: string, memberId: number): Promise<void> {
  const o = await adminOffice(slug);
  const back = `${o.base}/staff`;
  const m = await membership(o, idOf(memberId) ?? 0);
  if (!m) redirect(withFlash(back, { err: 'That role is no longer in this league.' }));
  if (m.role === 'admin' && (await otherAdmins(o.league.id, m.id)) === 0) {
    redirect(withFlash(back, { err: 'Every league needs an admin. Invite another admin before removing this one.' }));
  }
  await audited(o, 'staff', tx => tx.delete(leagueMembers).where(and(eq(leagueMembers.id, m.id), eq(leagueMembers.leagueId, o.league.id))));
  const who = m.name || m.email;
  if (m.userId === o.viewer.id && m.role === 'admin') {
    const [{ n }] = await db.select({ n: count() }).from(leagueMembers).where(and(eq(leagueMembers.leagueId, o.league.id), eq(leagueMembers.userId, m.userId)));
    redirect(withFlash(n ? `/office/${o.league.slug}` : '/account', { ok: 'You are no longer an admin of this league.' }));
  }
  redirect(withFlash(back, { ok: `Removed ${who}’s role as ${ROLE_LABELS[m.role]}.` }));
}

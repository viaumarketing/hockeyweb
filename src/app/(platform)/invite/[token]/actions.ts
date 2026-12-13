'use server';
// Answering an invitation to a league office: the signed-in person accepts it, or someone new
// creates their account from it. Either way the role is given in the same transaction that uses
// the link up, so a link gives one role once.
import { eq, sql } from 'drizzle-orm';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { db } from '@/db';
import { withActor } from '@/db/actor';
import { users } from '@/db/schema';
import { displayName } from '@/lib/auth/permissions';
import { hashPassword, passwordProblem } from '@/lib/auth/password';
import { allow } from '@/lib/auth/rate-limit';
import { clearSessionCookie, createSession, destroySession, markLogin, SESSION_COOKIE, setSessionCookie } from '@/lib/auth/session';
import { consumeUserToken, peekUserToken } from '@/lib/auth/user-tokens';
import { clientIp, getViewer, userAgent } from '@/lib/auth/viewer';
import { withFlash, type FormState } from '@/lib/forms';
import { describeInvite, grantRole, readInvite, roleText } from '@/lib/people/invites';

const TOKEN = /^[A-Za-z0-9_-]{20,200}$/;
const here = (token: string) => `/invite/${token}`;

class Refused extends Error {}

/** The signed-in person accepts. */
export async function acceptInvite(token: string): Promise<void> {
  if (!TOKEN.test(String(token || ''))) redirect('/');
  const viewer = await getViewer();
  if (!viewer) redirect(`/login?next=${encodeURIComponent(here(token))}`);
  if (viewer.impersonatorId) redirect(withFlash(here(token), { err: 'You are viewing the site as this person: they have to accept it themselves.' }));
  const ip = await clientIp();
  if (!(await allow(`invite-accept:ip:${ip || 'unknown'}`, 30, 900))) redirect(withFlash(here(token), { err: 'Too many attempts. Wait a few minutes and try again.' }));

  const view = await describeInvite(await peekUserToken('invite', token));
  if (!view) redirect(here(token));
  let done: { slug: string; name: string; what: string };
  try {
    done = await withActor({ userId: viewer.id, name: displayName(viewer), role: view.data.role, leagueId: view.league.id, via: 'invitation', ip }, async tx => {
      const row = await consumeUserToken('invite', token, tx);
      const data = readInvite(row?.data);
      if (!row || !data) throw new Refused('This invitation was already used, cancelled or has expired.');
      if (row.email !== viewer.email.toLowerCase()) throw new Refused(`This invitation is for ${row.email}, not for the account you’re signed in with.`);
      await grantRole(tx, viewer.id, data);
      // following the emailed link shows the address is theirs
      await tx.update(users).set({ emailVerifiedAt: sql`coalesce(${users.emailVerifiedAt}, now())` }).where(eq(users.id, viewer.id));
      return { slug: view.league.slug, name: view.league.name, what: roleText(data.role, view.teamName) };
    });
  } catch (e) {
    if (e instanceof Refused) redirect(withFlash(here(token), { err: e.message }));
    throw e;
  }
  redirect(withFlash(`/office/${done.slug}`, { ok: `Welcome to the ${done.name} office: you’re ${done.what}.` }));
}

/** Someone new creates their account from the invitation, and is signed in. */
export async function joinFromInvite(token: string, _prev: FormState, fd: FormData): Promise<FormState> {
  if (!TOKEN.test(String(token || ''))) return { error: 'This invitation link isn’t complete. Open it again from the email.' };
  const name = String(fd.get('name') || '').trim().replace(/\s+/g, ' ').slice(0, 80);
  const password = String(fd.get('password') || '');
  const values = { name };
  if (await getViewer()) return { error: 'You are signed in already. Reload the page to accept with your account.', values };
  const ip = await clientIp();
  if (!(await allow(`invite-accept:ip:${ip || 'unknown'}`, 30, 900))) return { error: 'Too many attempts. Wait a few minutes and try again.', values };

  const view = await describeInvite(await peekUserToken('invite', token));
  if (!view) return { error: 'This invitation was already used, cancelled or has expired. Ask the league for a new one.', values };
  if (name.length < 2) return { error: 'Enter your name.', fieldErrors: { name: 'Enter your name.' }, values };
  const problem = passwordProblem(password, view.email);
  if (problem) return { error: problem, fieldErrors: { password: problem }, values };
  const [taken] = await db.select({ id: users.id }).from(users).where(eq(users.email, view.email)).limit(1);
  if (taken) return { error: `There is already an account for ${view.email}. Sign in to accept the invitation.`, values };

  const hash = await hashPassword(password);
  let userId: number;
  try {
    userId = await db.transaction(async tx => {
      const [u] = await tx.insert(users).values({ email: view.email, name, passwordHash: hash, emailVerifiedAt: new Date() }).returning({ id: users.id });
      // from here on the change history records the new person as the author
      await tx.execute(sql`select
        set_config('hw.actor_id', ${String(u.id)}, true),
        set_config('hw.actor_name', ${name}, true),
        set_config('hw.actor_role', ${view.data.role}, true),
        set_config('hw.via', 'invitation', true),
        set_config('hw.ip', ${ip || ''}, true),
        set_config('hw.league_id', ${String(view.league.id)}, true)`);
      const row = await consumeUserToken('invite', token, tx);
      const data = readInvite(row?.data);
      if (!row || !data || row.email !== view.email) throw new Refused('This invitation was already used, cancelled or has expired. Ask the league for a new one.');
      await grantRole(tx, u.id, data);
      return u.id;
    });
  } catch (e) {
    if (e instanceof Refused) return { error: e.message, values };
    if ((e as { code?: string })?.code === '23505') return { error: `There is already an account for ${view.email}. Sign in to accept the invitation.`, values };
    throw e;
  }
  const session = await createSession(userId, { ip, userAgent: await userAgent() });
  await setSessionCookie(session);
  await markLogin(userId);
  redirect(withFlash(`/office/${view.league.slug}`, { ok: `Welcome to the ${view.league.name} office: you’re ${roleText(view.data.role, view.teamName)}.` }));
}

/** Signed in as someone else: sign out, then come back to the invitation. */
export async function signOutForInvite(token: string): Promise<void> {
  const session = (await cookies()).get(SESSION_COOKIE)?.value;
  await destroySession(session);
  await clearSessionCookie();
  redirect(TOKEN.test(String(token || '')) ? here(token) : '/login');
}

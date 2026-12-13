'use server';
// Following a team or a league from any page (team pages, My Hockey, the account pages).
import { revalidatePath } from 'next/cache';
import { followLeague, followTeam, unfollowLeague, unfollowTeam } from '@/lib/accounts/follows';
import { within } from '@/lib/accounts/limits';
import { getViewer } from '@/lib/auth/viewer';

export type FollowResult = { ok: true; following: boolean } | { ok: false; error: string; signIn?: boolean };

export async function setTeamFollowAction(teamId: number, follow: boolean): Promise<FollowResult> {
  const v = await getViewer();
  if (!v) return { ok: false, signIn: true, error: 'Sign in to follow teams.' };
  const id = Number(teamId);
  if (!Number.isInteger(id) || id <= 0) return { ok: false, error: 'That team was not found.' };
  if (!(await within('follow', v.id))) return { ok: false, error: 'You changed a lot of follows just now. Try again in a little while.' };
  if (follow) {
    if (!(await followTeam(v.id, id))) return { ok: false, error: 'That team can’t be followed right now.' };
  } else {
    await unfollowTeam(v.id, id);
  }
  revalidatePath('/my');
  revalidatePath('/account/following');
  return { ok: true, following: !!follow };
}

export async function setLeagueFollowAction(leagueId: number, follow: boolean): Promise<FollowResult> {
  const v = await getViewer();
  if (!v) return { ok: false, signIn: true, error: 'Sign in to follow leagues.' };
  const id = Number(leagueId);
  if (!Number.isInteger(id) || id <= 0) return { ok: false, error: 'That league was not found.' };
  if (!(await within('follow', v.id))) return { ok: false, error: 'You changed a lot of follows just now. Try again in a little while.' };
  if (follow) {
    if (!(await followLeague(v.id, id))) return { ok: false, error: 'That league can’t be followed right now.' };
  } else {
    await unfollowLeague(v.id, id);
  }
  revalidatePath('/my');
  revalidatePath('/account/following');
  return { ok: true, following: !!follow };
}

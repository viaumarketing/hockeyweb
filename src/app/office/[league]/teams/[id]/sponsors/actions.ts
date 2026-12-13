'use server';
// A team's sponsors, from its office page: its managers and the league office.
import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import { withFlash, type FormState } from '@/lib/forms';
import { office, requireTeam, toId } from '@/lib/office/context';
import { deleteTeamSponsor, moveTeamSponsor, saveTeamSponsor } from '@/lib/office/team-sponsors';

async function teamOffice(slug: string, teamId: number) {
  const o = await office(slug);
  const id = toId(teamId);
  if (!id) redirect(`${o.base}/teams`);
  requireTeam(o, id);
  return { o, id, back: `${o.base}/teams/${id}/sponsors` };
}

export async function saveSponsor(slug: string, teamId: number, sponsorId: number | null, _prev: FormState, fd: FormData): Promise<FormState> {
  const { o, id } = await teamOffice(slug, teamId);
  const r = await saveTeamSponsor(o, id, sponsorId ? toId(sponsorId) : null, fd);
  if (r.ok) refresh();
  return r;
}

export async function deleteSponsor(slug: string, teamId: number, sponsorId: number): Promise<void> {
  const { o, id, back } = await teamOffice(slug, teamId);
  redirect(withFlash(back, await deleteTeamSponsor(o, id, toId(sponsorId))));
}

export async function moveSponsor(slug: string, teamId: number, sponsorId: number, dir: 'up' | 'down'): Promise<void> {
  const { o, id, back } = await teamOffice(slug, teamId);
  await moveTeamSponsor(o, id, toId(sponsorId), dir === 'up' ? 'up' : 'down');
  redirect(back);
}

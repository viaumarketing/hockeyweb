'use server';
// Sponsors: the league's and its teams', with their logos, links, tiers and order.
import { and, asc, eq, isNull, max } from 'drizzle-orm';
import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { db } from '@/db';
import { mediaFiles, sponsors, teams } from '@/db/schema';
import { invalidateLeague } from '@/lib/cache';
import { f, parseForm, withFlash, type FormState } from '@/lib/forms';
import { UploadError } from '@/lib/storage';
import { cleanUrl } from '@/lib/text';
import { audited, contentOffice, idOf } from '@/lib/people/context';
import { refuse } from '@/lib/people/forms';
import { storeImage } from '@/lib/people/media';

const sponsorSchema = z.object({
  name: f.required('A name', 120),
  url: f.optional(300),
  tier: f.optional(40),
  teamId: f.optInt(1),
  active: f.bool(),
  removeImage: f.bool(),
  libraryKey: f.optional(300),
});

export async function saveSponsor(slug: string, sponsorId: number | null, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await contentOffice(slug);
  const leagueId = o.league.id;
  const id = sponsorId ? idOf(sponsorId) : null;
  const [existing] = id ? await db.select().from(sponsors).where(and(eq(sponsors.id, id), eq(sponsors.leagueId, leagueId))).limit(1) : [];
  if (id && !existing) return refuse(fd, 'This sponsor was deleted.');
  const p = parseForm(sponsorSchema, fd);
  if (!p.ok) return p.state;
  const d = p.data;
  // "example.com" is taken as https://example.com
  const url = d.url ? cleanUrl(/^[a-z][a-z0-9+.-]*:/i.test(d.url) ? d.url : `https://${d.url}`) : null;
  if (d.url && !url) return refuse(fd, 'Enter the sponsor’s website address, like https://example.com.', 'url');
  if (d.teamId) {
    const [t] = await db.select({ id: teams.id }).from(teams).where(and(eq(teams.id, d.teamId), eq(teams.leagueId, leagueId))).limit(1);
    if (!t) return refuse(fd, 'Pick one of the league’s teams.', 'teamId');
  }
  let logoKey: string | null | undefined;
  if (d.libraryKey) {
    const [m] = await db.select({ key: mediaFiles.key }).from(mediaFiles).where(and(eq(mediaFiles.leagueId, leagueId), eq(mediaFiles.key, d.libraryKey))).limit(1);
    if (!m) return refuse(fd, 'That picture is no longer in the media library.', 'image');
    logoKey = m.key;
  } else if (d.removeImage) logoKey = null;

  try {
    await audited(o, 'sponsors', async tx => {
      const up = await storeImage(leagueId, o.viewer.id, fd.get('image'), 'sponsor', tx);
      if (up) logoKey = up.key;
      const values = { name: d.name, url, tier: d.tier, teamId: d.teamId, active: existing ? d.active : true, ...(logoKey !== undefined ? { logoKey } : {}) };
      if (existing) {
        await tx.update(sponsors).set(values).where(and(eq(sponsors.id, existing.id), eq(sponsors.leagueId, leagueId)));
        return;
      }
      // a new sponsor goes last in its group
      const [{ last }] = await tx.select({ last: max(sponsors.sortOrder) }).from(sponsors)
        .where(and(eq(sponsors.leagueId, leagueId), d.teamId ? eq(sponsors.teamId, d.teamId) : isNull(sponsors.teamId)));
      await tx.insert(sponsors).values({ ...values, leagueId, sortOrder: (last ?? -1) + 1 });
    });
  } catch (e) {
    if (e instanceof UploadError) return refuse(fd, e.message, 'image');
    throw e;
  }
  invalidateLeague(leagueId);
  refresh();
  return { ok: true, message: existing ? `Saved ${d.name}.` : `Added ${d.name}.` };
}

export async function deleteSponsor(slug: string, sponsorId: number): Promise<void> {
  const o = await contentOffice(slug);
  const back = `${o.base}/sponsors`;
  const id = idOf(sponsorId);
  const [s] = id ? await db.select({ id: sponsors.id, name: sponsors.name }).from(sponsors).where(and(eq(sponsors.id, id), eq(sponsors.leagueId, o.league.id))).limit(1) : [];
  if (!s) redirect(withFlash(back, { err: 'That sponsor was already deleted.' }));
  await audited(o, 'sponsors', tx => tx.delete(sponsors).where(and(eq(sponsors.id, s.id), eq(sponsors.leagueId, o.league.id))));
  invalidateLeague(o.league.id);
  redirect(withFlash(back, { ok: `Deleted ${s.name}. Its logo stays in the media library.` }));
}

/** Move a sponsor up or down within its group (the league's own, or a team's). */
export async function moveSponsor(slug: string, sponsorId: number, dir: 'up' | 'down'): Promise<void> {
  const o = await contentOffice(slug);
  const back = `${o.base}/sponsors`;
  const id = idOf(sponsorId);
  const [s] = id ? await db.select().from(sponsors).where(and(eq(sponsors.id, id), eq(sponsors.leagueId, o.league.id))).limit(1) : [];
  if (!s) redirect(withFlash(back, { err: 'That sponsor was deleted.' }));
  await audited(o, 'sponsors', async tx => {
    const group = await tx.select({ id: sponsors.id }).from(sponsors)
      .where(and(eq(sponsors.leagueId, o.league.id), s.teamId ? eq(sponsors.teamId, s.teamId) : isNull(sponsors.teamId)))
      .orderBy(asc(sponsors.sortOrder), asc(sponsors.id));
    const ids = group.map(g => g.id);
    const i = ids.indexOf(s.id);
    const j = dir === 'up' ? i - 1 : i + 1;
    if (i < 0 || j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    // number the whole group again, so equal or missing orders sort out too
    for (const [n, sid] of ids.entries()) await tx.update(sponsors).set({ sortOrder: n }).where(eq(sponsors.id, sid));
  });
  invalidateLeague(o.league.id);
  redirect(back);
}

// A team's sponsors, edited from the team's office page by its managers and the league office.
// Every change is checked against the team: a manager reaches their own team's sponsors only,
// never the league's or another team's. (The league's Sponsors page stays with content editors.)
import 'server-only';
import { and, asc, desc, eq, max } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/db';
import { withActor } from '@/db/actor';
import { mediaFiles, sponsors, teams } from '@/db/schema';
import { invalidateLeague } from '@/lib/cache';
import { f, parseForm, type FormState } from '@/lib/forms';
import { refuse } from '@/lib/people/forms';
import { storeImage } from '@/lib/people/media';
import { UploadError } from '@/lib/storage';
import { cleanUrl } from '@/lib/text';
import { actorFor, canTeam, type Office } from './context';

export type TeamSponsor = typeof sponsors.$inferSelect;

const schema = z.object({
  name: f.required('A name', 120),
  url: f.optional(300),
  tier: f.optional(40),
  active: f.bool(),
  removeImage: f.bool(),
  libraryKey: f.optional(300),
});

/** Whether this person manages the team, and the team is the league's. */
export async function mayEditTeamSponsors(o: Office, teamId: number): Promise<boolean> {
  if (!canTeam(o, teamId)) return false;
  const [t] = await db.select({ id: teams.id }).from(teams).where(and(eq(teams.id, teamId), eq(teams.leagueId, o.league.id))).limit(1);
  return !!t;
}

/** The media library is the league's: its office and editors pick from it, managers upload. */
export const usesLibrary = (o: Office): boolean => o.isAdmin || o.isEditor;

export async function teamSponsorList(o: Office, teamId: number): Promise<TeamSponsor[]> {
  return db.select().from(sponsors).where(and(eq(sponsors.leagueId, o.league.id), eq(sponsors.teamId, teamId)))
    .orderBy(asc(sponsors.sortOrder), asc(sponsors.id));
}

export async function sponsorLibrary(o: Office): Promise<{ key: string; name: string }[]> {
  if (!usesLibrary(o)) return [];
  return db.select({ key: mediaFiles.key, name: mediaFiles.name }).from(mediaFiles).where(eq(mediaFiles.leagueId, o.league.id))
    .orderBy(desc(mediaFiles.createdAt)).limit(80);
}

/** One of the team's sponsors (null for the league's, another team's or a deleted one). */
async function sponsorOf(o: Office, teamId: number, sponsorId: number | null): Promise<TeamSponsor | null> {
  if (!sponsorId) return null;
  const [s] = await db.select().from(sponsors)
    .where(and(eq(sponsors.id, sponsorId), eq(sponsors.leagueId, o.league.id), eq(sponsors.teamId, teamId))).limit(1);
  return s ?? null;
}

const NOT_YOURS = 'You can change the sponsors of the teams you manage only.';

export async function saveTeamSponsor(o: Office, teamId: number, sponsorId: number | null, fd: FormData): Promise<FormState> {
  if (!(await mayEditTeamSponsors(o, teamId))) return refuse(fd, NOT_YOURS);
  const existing = await sponsorOf(o, teamId, sponsorId);
  if (sponsorId && !existing) return refuse(fd, 'This sponsor was deleted.');
  const p = parseForm(schema, fd);
  if (!p.ok) return p.state;
  const d = p.data;
  // "example.com" is taken as https://example.com
  const url = d.url ? cleanUrl(/^[a-z][a-z0-9+.-]*:/i.test(d.url) ? d.url : `https://${d.url}`) : null;
  if (d.url && !url) return refuse(fd, 'Enter the sponsor’s website address, like https://example.com.', 'url');
  let logoKey: string | null | undefined;
  if (d.libraryKey) {
    if (!usesLibrary(o)) return refuse(fd, 'Upload the logo from your computer.', 'image');
    const [m] = await db.select({ key: mediaFiles.key }).from(mediaFiles).where(and(eq(mediaFiles.leagueId, o.league.id), eq(mediaFiles.key, d.libraryKey))).limit(1);
    if (!m) return refuse(fd, 'That picture is no longer in the media library.', 'image');
    logoKey = m.key;
  } else if (d.removeImage) logoKey = null;

  try {
    await withActor(await actorFor(o, `teams/${teamId}/sponsors`), async tx => {
      const up = await storeImage(o.league.id, o.viewer.id, fd.get('image'), 'sponsor', tx);
      if (up) logoKey = up.key;
      const values = { name: d.name, url, tier: d.tier, active: existing ? d.active : true, ...(logoKey !== undefined ? { logoKey } : {}) };
      if (existing) {
        await tx.update(sponsors).set(values)
          .where(and(eq(sponsors.id, existing.id), eq(sponsors.leagueId, o.league.id), eq(sponsors.teamId, teamId)));
        return;
      }
      // a new sponsor goes last
      const [{ last }] = await tx.select({ last: max(sponsors.sortOrder) }).from(sponsors)
        .where(and(eq(sponsors.leagueId, o.league.id), eq(sponsors.teamId, teamId)));
      await tx.insert(sponsors).values({ ...values, leagueId: o.league.id, teamId, sortOrder: (last ?? -1) + 1 });
    });
  } catch (e) {
    if (e instanceof UploadError) return refuse(fd, e.message, 'image');
    throw e;
  }
  invalidateLeague(o.league.id);
  return { ok: true, message: existing ? `Saved ${d.name}.` : `Added ${d.name}.` };
}

export async function deleteTeamSponsor(o: Office, teamId: number, sponsorId: number | null): Promise<{ ok: string } | { err: string }> {
  if (!(await mayEditTeamSponsors(o, teamId))) return { err: NOT_YOURS };
  const s = await sponsorOf(o, teamId, sponsorId);
  if (!s) return { err: 'That sponsor was already deleted.' };
  await withActor(await actorFor(o, `teams/${teamId}/sponsors`), tx =>
    tx.delete(sponsors).where(and(eq(sponsors.id, s.id), eq(sponsors.leagueId, o.league.id), eq(sponsors.teamId, teamId))));
  invalidateLeague(o.league.id);
  return { ok: `Deleted ${s.name}.` };
}

/** Move one of the team's sponsors up or down its list. */
export async function moveTeamSponsor(o: Office, teamId: number, sponsorId: number | null, dir: 'up' | 'down'): Promise<boolean> {
  if (!(await mayEditTeamSponsors(o, teamId))) return false;
  const s = await sponsorOf(o, teamId, sponsorId);
  if (!s) return false;
  await withActor(await actorFor(o, `teams/${teamId}/sponsors`), async tx => {
    const ids = (await tx.select({ id: sponsors.id }).from(sponsors)
      .where(and(eq(sponsors.leagueId, o.league.id), eq(sponsors.teamId, teamId)))
      .orderBy(asc(sponsors.sortOrder), asc(sponsors.id))).map(r => r.id);
    const i = ids.indexOf(s.id);
    const j = dir === 'up' ? i - 1 : i + 1;
    if (i < 0 || j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    // number the whole list again, so equal or missing orders sort out too
    for (const [n, id] of ids.entries()) await tx.update(sponsors).set({ sortOrder: n }).where(and(eq(sponsors.id, id), eq(sponsors.teamId, teamId)));
  });
  invalidateLeague(o.league.id);
  return true;
}

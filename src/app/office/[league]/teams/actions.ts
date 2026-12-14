'use server';
// Teams and their staff. League admins edit everything; a team manager edits their own team's
// colours, logo, contact details and staff (not its name, address or league standing).
import { and, count, eq, ne, or } from 'drizzle-orm';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { db } from '@/db';
import { withActor } from '@/db/actor';
import { games, playoffSeries, rosterEntries, seasons, seasonTeams, staff, teams, venues } from '@/db/schema';
import { invalidateLeague } from '@/lib/cache';
import { f, parseForm, withFlash, type FormState } from '@/lib/forms';
import { actorFor, office, officeAdmin, requireTeam, toId } from '@/lib/office/context';
import { failed, field } from '@/lib/office/form';
import { deleteObject, saveImage, UploadError } from '@/lib/storage';
import { storeHeadshot } from '@/lib/site/photos';
import { cleanUrl, slugify } from '@/lib/text';
import { teamLimitProblem } from '@/lib/billing/standing';

const url = () => z.string().trim().max(300).optional().transform((v, ctx) => {
  if (!v) return null;
  const u = cleanUrl(v);
  if (!u) {
    ctx.addIssue({ code: 'custom', message: 'Enter a web address that starts with https://' });
    return z.NEVER;
  }
  return u;
});

const contactSchema = z.object({
  primaryColor: f.color(),
  secondaryColor: f.color(),
  website: url(),
  ticketsUrl: url(),
  streamUrl: url(),
  email: z.union([z.literal(''), f.email()]).optional().transform(v => v || null),
  phone: f.optional(40),
  ticketsInfo: f.optional(500),
  about: f.optional(5000),
  founded: f.optional(20),
  facebook: url(),
  instagram: url(),
  x: url(),
  youtube: url(),
  tiktok: url(),
  removeLogo: f.bool(),
});

const adminSchema = contactSchema.extend({
  city: f.required('The city', 60),
  name: f.required('The team name', 60),
  abbr: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{2,5}$/, 'Use 2 to 5 letters or digits'),
  slug: z.string().trim().toLowerCase().max(60).optional(),
  homeVenueId: f.optInt(1, 2 ** 31 - 1),
  active: f.bool(),
});

const SLUG = /^[a-z0-9]([a-z0-9-]{0,58}[a-z0-9])?$/;

async function checkAdminFields(leagueId: number, d: z.infer<typeof adminSchema>, exceptId: number | null): Promise<{ slug: string; errors: Record<string, string> }> {
  const errors: Record<string, string> = {};
  const slug = d.slug ? d.slug : slugify(`${d.city} ${d.name}`, 60);
  if (!SLUG.test(slug)) errors.slug = 'Use lowercase letters, digits and dashes.';
  const [taken] = await db.select({ id: teams.id, abbr: teams.abbr, slug: teams.slug }).from(teams)
    .where(and(eq(teams.leagueId, leagueId), or(eq(teams.slug, slug), eq(teams.abbr, d.abbr)), exceptId ? ne(teams.id, exceptId) : undefined)).limit(1);
  if (taken?.slug === slug) errors.slug = 'Another team has this address.';
  if (taken?.abbr === d.abbr) errors.abbr = 'Another team uses this abbreviation.';
  if (d.homeVenueId) {
    const [v] = await db.select({ id: venues.id }).from(venues).where(and(eq(venues.id, d.homeVenueId), eq(venues.leagueId, leagueId))).limit(1);
    if (!v) errors.homeVenueId = 'Pick one of the league’s venues.';
  }
  return { slug, errors };
}

async function logoFrom(fd: FormData, leagueId: number): Promise<{ key?: string; error?: string }> {
  const file = fd.get('logo');
  if (!(file instanceof File) || !file.size) return {};
  try {
    const saved = await saveImage(file, `leagues/${leagueId}/teams`, 4 * 1024 * 1024);
    return { key: saved?.key };
  } catch (err) {
    if (err instanceof UploadError) return { error: err.message };
    throw err;
  }
}

const social = (d: z.infer<typeof contactSchema>) => Object.fromEntries(
  (['facebook', 'instagram', 'x', 'youtube', 'tiktok'] as const).filter(k => d[k]).map(k => [k, d[k] as string]),
);

export async function createTeam(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await officeAdmin(slug);
  const r = parseForm(adminSchema, fd);
  if (!r.ok) return r.state;
  const d = r.data;
  const check = await checkAdminFields(o.league.id, d, null);
  if (Object.keys(check.errors).length) return failed(fd, 'Check the highlighted fields.', check.errors);
  const overLimit = d.active ? await teamLimitProblem(o.league.id) : null;
  if (overLimit) return failed(fd, overLimit);
  const logo = await logoFrom(fd, o.league.id);
  if (logo.error) return failed(fd, logo.error, { logo: logo.error });
  const [current] = await db.select({ id: seasons.id }).from(seasons).where(and(eq(seasons.leagueId, o.league.id), eq(seasons.isCurrent, true))).limit(1);
  const [{ n }] = await db.select({ n: count() }).from(teams).where(eq(teams.leagueId, o.league.id));
  const id = await withActor(await actorFor(o, 'teams/new'), async tx => {
    const [t] = await tx.insert(teams).values({
      leagueId: o.league.id, slug: check.slug, city: d.city, name: d.name, abbr: d.abbr, primaryColor: d.primaryColor, secondaryColor: d.secondaryColor,
      logoKey: logo.key ?? null, homeVenueId: d.homeVenueId, website: d.website, email: d.email, phone: d.phone, social: social(d),
      ticketsUrl: d.ticketsUrl, ticketsInfo: d.ticketsInfo, about: d.about, founded: d.founded, streamUrl: d.streamUrl, active: d.active, sortOrder: Number(n),
    }).returning({ id: teams.id });
    if (current && d.active) await tx.insert(seasonTeams).values({ seasonId: current.id, teamId: t.id, leagueId: o.league.id }).onConflictDoNothing();
    return t.id;
  });
  invalidateLeague(o.league.id);
  redirect(withFlash(`${o.base}/teams/${id}`, { ok: `The ${d.city} ${d.name} were added${current && d.active ? ' to the current season (give them a division on the season’s page)' : ''}.` }));
}

export async function updateTeam(slug: string, teamId: number, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await office(slug);
  requireTeam(o, teamId);
  const [team] = await db.select().from(teams).where(and(eq(teams.id, teamId), eq(teams.leagueId, o.league.id))).limit(1);
  if (!team) return failed(fd, 'That team is gone.');
  let set: Partial<typeof teams.$inferInsert>;
  if (o.isAdmin) {
    const r = parseForm(adminSchema, fd);
    if (!r.ok) return r.state;
    const d = r.data;
    const check = await checkAdminFields(o.league.id, d, team.id);
    if (Object.keys(check.errors).length) return failed(fd, 'Check the highlighted fields.', check.errors);
    const overLimit = d.active && !team.active ? await teamLimitProblem(o.league.id) : null;
    if (overLimit) return failed(fd, overLimit);
    set = {
      slug: check.slug, city: d.city, name: d.name, abbr: d.abbr, homeVenueId: d.homeVenueId, active: d.active,
      primaryColor: d.primaryColor, secondaryColor: d.secondaryColor, website: d.website, email: d.email, phone: d.phone, social: social(d),
      ticketsUrl: d.ticketsUrl, ticketsInfo: d.ticketsInfo, about: d.about, founded: d.founded, streamUrl: d.streamUrl,
    };
    if (d.removeLogo) set.logoKey = null;
  } else {
    const r = parseForm(contactSchema, fd);
    if (!r.ok) return r.state;
    const d = r.data;
    set = {
      primaryColor: d.primaryColor, secondaryColor: d.secondaryColor, website: d.website, email: d.email, phone: d.phone, social: social(d),
      ticketsUrl: d.ticketsUrl, ticketsInfo: d.ticketsInfo, about: d.about, founded: d.founded, streamUrl: d.streamUrl,
    };
    if (d.removeLogo) set.logoKey = null;
  }
  const logo = await logoFrom(fd, o.league.id);
  if (logo.error) return failed(fd, logo.error, { logo: logo.error });
  if (logo.key) set.logoKey = logo.key;
  await withActor(await actorFor(o, `teams/${team.id}`), async tx => {
    await tx.update(teams).set(set).where(and(eq(teams.id, team.id), eq(teams.leagueId, o.league.id)));
  });
  invalidateLeague(o.league.id);
  redirect(withFlash(`${o.base}/teams/${team.id}`, { ok: 'Team saved.' }));
}

export async function deleteTeam(slug: string, teamId: number): Promise<void> {
  const o = await officeAdmin(slug);
  const [team] = await db.select().from(teams).where(and(eq(teams.id, teamId), eq(teams.leagueId, o.league.id))).limit(1);
  if (!team) redirect(withFlash(`${o.base}/teams`, { err: 'That team is gone.' }));
  const [[g], [r], [s]] = await Promise.all([
    db.select({ n: count() }).from(games).where(or(eq(games.homeTeamId, team.id), eq(games.awayTeamId, team.id))),
    db.select({ n: count() }).from(rosterEntries).where(eq(rosterEntries.teamId, team.id)),
    db.select({ n: count() }).from(playoffSeries).where(or(eq(playoffSeries.highTeamId, team.id), eq(playoffSeries.lowTeamId, team.id))),
  ]);
  if (Number(g.n) || Number(r.n) || Number(s.n)) {
    redirect(withFlash(`${o.base}/teams/${team.id}`, { err: 'This team has games or rosters, which keep their history. Make it inactive instead.' }));
  }
  await withActor(await actorFor(o, `teams/${team.id}`), async tx => {
    await tx.delete(teams).where(and(eq(teams.id, team.id), eq(teams.leagueId, o.league.id)));
  });
  invalidateLeague(o.league.id);
  redirect(withFlash(`${o.base}/teams`, { ok: `The ${team.city} ${team.name} were deleted.` }));
}

const staffSchema = z.object({
  name: f.required('A name', 80),
  role: f.required('A role', 60),
  email: z.union([z.literal(''), f.email()]).optional().transform(v => v || null),
  phone: f.optional(40),
  bio: f.optional(1000).transform(v => (v ? v.replace(/\r\n?/g, '\n') : null)),
});

/** A head shot no other staff member uses any more: out of the file store. */
async function dropHeadshot(leagueId: number, key: string | null | undefined): Promise<void> {
  if (!key) return;
  const [still] = await db.select({ id: staff.id }).from(staff).where(and(eq(staff.leagueId, leagueId), eq(staff.photoKey, key))).limit(1);
  if (still) return;
  try {
    await deleteObject(key);
  } catch (err) {
    console.warn(`[staff] ${key} stays in storage:`, (err as Error).message);
  }
}

export async function addStaff(slug: string, teamId: number, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await office(slug);
  requireTeam(o, teamId);
  const r = parseForm(staffSchema, fd);
  if (!r.ok) return r.state;
  const [team] = await db.select({ id: teams.id }).from(teams).where(and(eq(teams.id, teamId), eq(teams.leagueId, o.league.id))).limit(1);
  if (!team) return failed(fd, 'That team is gone.');
  let photoKey: string | null = null;
  try {
    photoKey = await storeHeadshot(o.league.id, fileOf(fd, 'photo'));
  } catch (e) {
    if (e instanceof UploadError) return failed(fd, e.message, { photo: e.message });
    throw e;
  }
  const [{ n }] = await db.select({ n: count() }).from(staff).where(eq(staff.teamId, team.id));
  await withActor(await actorFor(o, `teams/${team.id}`), async tx => {
    await tx.insert(staff).values({ leagueId: o.league.id, teamId: team.id, ...r.data, photoKey, sortOrder: Number(n) });
  });
  invalidateLeague(o.league.id);
  redirect(withFlash(`${o.base}/teams/${team.id}#staff`, { ok: `${r.data.name} added to the staff.` }));
}

/** An uploaded file of a form, or null when none was chosen. */
function fileOf(fd: FormData, name: string): File | null {
  const v = fd.get(name);
  return v && typeof v !== 'string' && v.size > 0 ? v : null;
}

export async function saveStaff(slug: string, teamId: number, staffId: number, fd: FormData): Promise<void> {
  const o = await office(slug);
  requireTeam(o, teamId);
  const back = `${o.base}/teams/${teamId}#staff`;
  const name = field(fd, 'name', 80);
  const role = field(fd, 'role', 60);
  const email = field(fd, 'email', 254).toLowerCase();
  if (!name || !role) redirect(withFlash(back, { err: 'A staff member needs a name and a role.' }));
  if (email && !z.email().safeParse(email).success) redirect(withFlash(back, { err: `“${email}” isn’t an email address.` }));
  const [was] = await db.select({ id: staff.id, photoKey: staff.photoKey }).from(staff)
    .where(and(eq(staff.id, staffId), eq(staff.teamId, teamId), eq(staff.leagueId, o.league.id))).limit(1);
  if (!was) redirect(withFlash(back, { err: 'That staff member is gone.' }));
  const bioRaw = String(fd.get('bio') ?? '').replace(/\r\n?/g, '\n').trim();
  if (bioRaw.length > 1000) redirect(withFlash(back, { err: `${name}’s bio is too long: keep it under 1,000 characters.` }));
  // the head shot: a new one, none, or the one they had
  let photoKey = was.photoKey;
  try {
    const upload = await storeHeadshot(o.league.id, fileOf(fd, 'photo'));
    if (upload) photoKey = upload;
    else if (field(fd, 'removePhoto', 3) === 'on') photoKey = null;
  } catch (e) {
    if (e instanceof UploadError) redirect(withFlash(back, { err: `${name}’s photo: ${e.message}` }));
    throw e;
  }
  const order = Number.parseInt(field(fd, 'sortOrder', 4), 10);
  await withActor(await actorFor(o, `teams/${teamId}`), async tx => {
    await tx.update(staff).set({
      name, role, email: email || null, phone: field(fd, 'phone', 40) || null, sortOrder: Number.isFinite(order) ? order : 0,
      bio: bioRaw || null, photoKey,
    }).where(and(eq(staff.id, was.id), eq(staff.teamId, teamId), eq(staff.leagueId, o.league.id)));
  });
  if (was.photoKey && was.photoKey !== photoKey) await dropHeadshot(o.league.id, was.photoKey);
  invalidateLeague(o.league.id);
  redirect(withFlash(back, { ok: `${name} saved.` }));
}

export async function deleteStaff(slug: string, teamId: number, staffId: number): Promise<void> {
  const o = await office(slug);
  requireTeam(o, teamId);
  const [s] = await db.select().from(staff).where(and(eq(staff.id, staffId), eq(staff.teamId, teamId), eq(staff.leagueId, o.league.id))).limit(1);
  if (!s) redirect(withFlash(`${o.base}/teams/${teamId}#staff`, { err: 'That staff member is gone.' }));
  await withActor(await actorFor(o, `teams/${teamId}`), async tx => {
    await tx.delete(staff).where(eq(staff.id, s.id));
  });
  await dropHeadshot(o.league.id, s.photoKey);
  invalidateLeague(o.league.id);
  redirect(withFlash(`${o.base}/teams/${teamId}#staff`, { ok: `${s.name} removed from the staff.` }));
}

/** League admins: put the teams in the order the league lists them. */
export async function moveTeam(slug: string, teamId: number, dir: 'up' | 'down'): Promise<void> {
  const o = await officeAdmin(slug);
  const list = await db.select({ id: teams.id, sortOrder: teams.sortOrder }).from(teams).where(eq(teams.leagueId, o.league.id)).orderBy(teams.sortOrder, teams.city, teams.name);
  const i = list.findIndex(t => t.id === toId(teamId));
  const j = dir === 'up' ? i - 1 : i + 1;
  if (i < 0 || j < 0 || j >= list.length) redirect(`${o.base}/teams`);
  [list[i], list[j]] = [list[j], list[i]];
  await withActor(await actorFor(o, 'teams'), async tx => {
    for (const [k, t] of list.entries()) if (t.sortOrder !== k) await tx.update(teams).set({ sortOrder: k }).where(eq(teams.id, t.id));
  });
  invalidateLeague(o.league.id);
  redirect(`${o.base}/teams`);
}

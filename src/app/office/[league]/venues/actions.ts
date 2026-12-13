'use server';
// The league's venues (arenas): name, address and city, for game pages and directions.
import { and, eq, sql } from 'drizzle-orm';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { db } from '@/db';
import { withActor } from '@/db/actor';
import { cameras, games, teams, venues } from '@/db/schema';
import { invalidateLeague } from '@/lib/cache';
import { f, parseForm, withFlash, type FormState } from '@/lib/forms';
import { actorFor, officeAdmin, toId } from '@/lib/office/context';
import { field } from '@/lib/office/form';

const venueSchema = z.object({
  name: f.required('A name', 120),
  address: f.optional(200),
  city: f.optional(80),
});

async function nameTaken(leagueId: number, name: string, exceptId = 0): Promise<boolean> {
  const rows = await db.select({ id: venues.id }).from(venues)
    .where(and(eq(venues.leagueId, leagueId), sql`lower(${venues.name}) = lower(${name})`));
  return rows.some(r => r.id !== exceptId);
}

export async function addVenue(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await officeAdmin(slug);
  const r = parseForm(venueSchema, fd);
  if (!r.ok) return r.state;
  if (await nameTaken(o.league.id, r.data.name)) {
    return {
      ok: false,
      error: `There is already a venue called ${r.data.name}.`,
      fieldErrors: { name: 'Pick another name' },
      values: { name: r.data.name, address: r.data.address ?? '', city: r.data.city ?? '' },
    };
  }
  await withActor(await actorFor(o, 'venues'), async tx => {
    await tx.insert(venues).values({ leagueId: o.league.id, ...r.data });
  });
  invalidateLeague(o.league.id);
  redirect(withFlash(`${o.base}/venues`, { ok: `${r.data.name} added.` }));
}

export async function saveVenue(slug: string, venueId: number, fd: FormData): Promise<void> {
  const o = await officeAdmin(slug);
  const back = `${o.base}/venues`;
  const name = field(fd, 'name', 120);
  if (!name) redirect(withFlash(back, { err: 'A venue needs a name.' }));
  if (await nameTaken(o.league.id, name, venueId)) redirect(withFlash(back, { err: `There is already a venue called ${name}.` }));
  const done = await withActor(await actorFor(o, 'venues'), tx =>
    tx.update(venues).set({ name, address: field(fd, 'address', 200) || null, city: field(fd, 'city', 80) || null })
      .where(and(eq(venues.id, venueId), eq(venues.leagueId, o.league.id))).returning({ id: venues.id }));
  if (!done.length) redirect(withFlash(back, { err: 'That venue is gone.' }));
  invalidateLeague(o.league.id);
  redirect(withFlash(back, { ok: `${name} saved.` }));
}

/**
 * Deletes a venue. Its games, home teams and cameras can move to another venue first ("into"):
 * the way to merge two names for the same rink. Without one they keep no venue.
 */
export async function deleteVenue(slug: string, venueId: number, fd: FormData): Promise<void> {
  const o = await officeAdmin(slug);
  const back = `${o.base}/venues`;
  const mine = (id: number) => and(eq(venues.id, id), eq(venues.leagueId, o.league.id));
  const [v] = await db.select().from(venues).where(mine(venueId)).limit(1);
  if (!v) redirect(withFlash(back, { err: 'That venue is gone.' }));
  const intoId = toId(fd.get('into'));
  const [into] = intoId && intoId !== v.id ? await db.select().from(venues).where(mine(intoId)).limit(1) : [];
  if (intoId && !into) redirect(withFlash(back, { err: 'Pick one of the league’s other venues to move the games to.' }));
  let moved = 0;
  await withActor(await actorFor(o, 'venues'), async tx => {
    if (into) {
      const g = await tx.update(games).set({ venueId: into.id, version: sql`${games.version} + 1` })
        .where(and(eq(games.leagueId, o.league.id), eq(games.venueId, v.id))).returning({ id: games.id });
      moved = g.length;
      await tx.update(teams).set({ homeVenueId: into.id }).where(and(eq(teams.leagueId, o.league.id), eq(teams.homeVenueId, v.id)));
      await tx.update(cameras).set({ venueId: into.id }).where(and(eq(cameras.leagueId, o.league.id), eq(cameras.venueId, v.id)));
    }
    await tx.delete(venues).where(eq(venues.id, v.id));
  });
  invalidateLeague(o.league.id);
  redirect(withFlash(back, {
    ok: into ? `${v.name} merged into ${into.name}${moved ? ` (${moved} game${moved === 1 ? '' : 's'} moved)` : ''}.` : `${v.name} deleted.`,
  }));
}

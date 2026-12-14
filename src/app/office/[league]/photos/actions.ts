'use server';
// Photo albums: make an album (for a game or any day), upload photos to it (one per call, so a big
// batch never runs into the upload size limit), caption and order them, pick the cover, tag the
// players in them, publish the album, delete photos or the whole album. Admins and editors.
import { and, eq } from 'drizzle-orm';
import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { db } from '@/db';
import { games, photoAlbums, photos, photoTags, players, teams } from '@/db/schema';
import { allow } from '@/lib/auth/rate-limit';
import { invalidateLeague } from '@/lib/cache';
import { todayIn } from '@/lib/dates';
import { f, parseForm, withFlash, type FormState } from '@/lib/forms';
import { leagueTeams } from '@/lib/hockey/queries';
import { getCurrentSeason } from '@/lib/leagues';
import { audited, contentOffice, idOf, type Office } from '@/lib/people/context';
import { multiline, refuse } from '@/lib/people/forms';
import { ALBUM_MAX_PHOTOS, albumSlug, albumTitleFor, reorder } from '@/lib/site/photo-rules';
import {
  dropPhotoFiles, findPlayers, freeAlbumSlug, nextPhotoPlace, photoCount, storePhoto, type PlayerHit, type TaggedPlayer,
} from '@/lib/site/photos';
import { UploadError } from '@/lib/storage';
import { slugify } from '@/lib/text';

async function albumOf(o: Office, albumId: number) {
  const id = idOf(albumId);
  const [a] = id ? await db.select().from(photoAlbums).where(and(eq(photoAlbums.id, id), eq(photoAlbums.leagueId, o.league.id))).limit(1) : [];
  return a ?? null;
}

const albumPath = (o: Office, id: number) => `${o.base}/photos/${id}`;

// ---------------------------------------------------------------------------------------------
// The album
// ---------------------------------------------------------------------------------------------

const albumSchema = z.object({
  title: f.optional(120),
  slug: f.optional(120),
  takenOn: f.optDay(),
  gameId: f.optInt(1, 2_147_483_647),
  teamId: f.optInt(1, 2_147_483_647),
  photographer: f.optional(80),
  description: f.optional(1000).transform(multiline),
  status: z.enum(['draft', 'published'], { message: 'Choose draft or published' }),
});

export async function saveAlbum(slug: string, albumId: number | null, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await contentOffice(slug);
  const leagueId = o.league.id;
  const existing = albumId ? await albumOf(o, albumId) : null;
  if (albumId && !existing) return refuse(fd, 'This album was deleted.');
  const p = parseForm(albumSchema, fd);
  if (!p.ok) return p.state;
  const d = p.data;

  const [game] = d.gameId ? await db.select({ id: games.id, date: games.date, homeTeamId: games.homeTeamId, awayTeamId: games.awayTeamId }).from(games)
    .where(and(eq(games.id, d.gameId), eq(games.leagueId, leagueId))).limit(1) : [];
  if (d.gameId && !game) return refuse(fd, 'Pick one of the league’s games.', 'gameId');
  if (d.teamId) {
    const [t] = await db.select({ id: teams.id }).from(teams).where(and(eq(teams.id, d.teamId), eq(teams.leagueId, leagueId))).limit(1);
    if (!t) return refuse(fd, 'Pick one of the league’s teams.', 'teamId');
  }
  let title = d.title;
  if (!title && game) {
    const tm = await leagueTeams(leagueId);
    const home = tm.get(game.homeTeamId);
    const away = tm.get(game.awayTeamId);
    if (home && away) title = albumTitleFor(away, home);
  }
  if (!title) return refuse(fd, 'Give the album a title (or pick its game, to name it after the game).', 'title');
  const takenOn = d.takenOn ?? game?.date ?? existing?.takenOn ?? todayIn(o.league.timezone);

  // the address: typed, else kept (links to it keep working), else made from the title and date
  let address = existing?.slug ?? '';
  const typed = d.slug ? slugify(d.slug, 90) : '';
  if (typed && typed !== existing?.slug) {
    const free = await freeAlbumSlug(db, leagueId, typed, existing?.id);
    if (free !== typed) return refuse(fd, `Another album uses the address “${typed}”. Choose another one.`, 'slug');
    address = typed;
  } else if (!existing) address = await freeAlbumSlug(db, leagueId, albumSlug(title, takenOn));

  const publishing = d.status === 'published' && existing?.status !== 'published';
  const values = {
    title, slug: address, takenOn, gameId: game?.id ?? null, teamId: d.teamId, photographer: d.photographer, description: d.description,
    status: d.status, ...(publishing && !existing?.publishedAt ? { publishedAt: new Date() } : {}),
  };
  let saved: { id: number };
  try {
    saved = await audited(o, existing ? `photos/${existing.id}` : 'photos', async tx => {
      if (existing) {
        const [row] = await tx.update(photoAlbums).set(values).where(and(eq(photoAlbums.id, existing.id), eq(photoAlbums.leagueId, leagueId))).returning({ id: photoAlbums.id });
        return row;
      }
      const [row] = await tx.insert(photoAlbums).values({ ...values, leagueId, createdBy: o.viewer.id }).returning({ id: photoAlbums.id });
      return row;
    });
  } catch (e) {
    if ((e as { code?: string })?.code === '23505') return refuse(fd, 'Another album took that address a moment ago. Save again.', 'slug');
    throw e;
  }
  invalidateLeague(leagueId);
  if (!existing) redirect(withFlash(albumPath(o, saved.id), { ok: 'Album made. Add its photos below.' }));
  const n = await photoCount(db, existing.id);
  const message = d.status === 'draft'
    ? 'Saved as a draft: only the office sees it.'
    : !n ? 'Published, but it has no photos yet: the website lists it once it has some.'
      : publishing ? 'Published: the album is on the website now.' : 'Saved: the website shows the changes now.';
  refresh();
  return { ok: true, message };
}

export async function deleteAlbum(slug: string, albumId: number): Promise<void> {
  const o = await contentOffice(slug);
  const a = await albumOf(o, albumId);
  if (!a) redirect(withFlash(`${o.base}/photos`, { err: 'That album was already deleted.' }));
  const files = await db.select({ key: photos.key, thumbKey: photos.thumbKey }).from(photos).where(eq(photos.albumId, a.id));
  // its photos and their tags go with it
  await audited(o, `photos/${a.id}`, tx => tx.delete(photoAlbums).where(and(eq(photoAlbums.id, a.id), eq(photoAlbums.leagueId, o.league.id))));
  await dropPhotoFiles(o.league.id, files.flatMap(r => [r.key, r.thumbKey]));
  invalidateLeague(o.league.id);
  redirect(withFlash(`${o.base}/photos`, { ok: `Deleted the album “${a.title}” and its ${files.length === 1 ? 'photo' : `${files.length} photos`}.` }));
}

// ---------------------------------------------------------------------------------------------
// Uploading
// ---------------------------------------------------------------------------------------------

export interface UploadAnswer {
  ok: boolean;
  name: string;
  error?: string;
  /** the same picture was in the album already */
  duplicate?: boolean;
}

export async function uploadPhoto(slug: string, albumId: number, fd: FormData): Promise<UploadAnswer> {
  const o = await contentOffice(slug);
  const file = fd.get('file');
  const name = String(fd.get('name') || (file && typeof file !== 'string' ? file.name : '') || 'photo').slice(0, 200);
  const a = await albumOf(o, albumId);
  if (!a) return { ok: false, name, error: 'This album was deleted.' };
  if (!file || typeof file === 'string' || !file.size) return { ok: false, name, error: 'The file is empty.' };
  if (await photoCount(db, a.id) >= ALBUM_MAX_PHOTOS) return { ok: false, name, error: `An album holds ${ALBUM_MAX_PHOTOS} photos. Make another album for the rest.` };
  if (!(await allow(`photos:upload:${o.league.id}`, 1000, 3600))) return { ok: false, name, error: 'That’s a lot of photos at once. Wait a while and try again.' };
  let stored;
  try {
    stored = await storePhoto(o.league.id, Buffer.from(await file.arrayBuffer()));
  } catch (e) {
    if (e instanceof UploadError) return { ok: false, name, error: e.message };
    throw e;
  }
  const added = await audited(o, `photos/${a.id}`, async tx => {
    const [dup] = await tx.select({ id: photos.id }).from(photos).where(and(eq(photos.albumId, a.id), eq(photos.key, stored.key))).limit(1);
    if (dup) return false;
    await tx.insert(photos).values({
      leagueId: o.league.id, albumId: a.id, key: stored.key, thumbKey: stored.thumbKey, width: stored.width, height: stored.height,
      size: stored.size, contentType: stored.contentType, sortOrder: await nextPhotoPlace(tx, a.id), uploadedBy: o.viewer.id,
    });
    return true;
  });
  return added ? { ok: true, name } : { ok: true, name, duplicate: true };
}

/** After a batch of uploads: show them (and on the website, for a published album). */
export async function uploadsDone(slug: string, albumId: number): Promise<void> {
  const o = await contentOffice(slug);
  const a = await albumOf(o, albumId);
  if (a?.status === 'published') invalidateLeague(o.league.id);
  refresh();
}

// ---------------------------------------------------------------------------------------------
// Captions, order, cover, delete
// ---------------------------------------------------------------------------------------------

/** The captions and places typed in the album's photo form, saved; the album's photos, in order. */
async function applyEdits(o: Office, albumId: number, fd: FormData): Promise<{ id: number; key: string; thumbKey: string | null }[]> {
  const rows = await db.select({ id: photos.id, key: photos.key, thumbKey: photos.thumbKey, caption: photos.caption, sortOrder: photos.sortOrder })
    .from(photos).where(eq(photos.albumId, albumId)).orderBy(photos.sortOrder, photos.id);
  const captions = new Map<number, string | null>();
  const wanted = new Map<number, number>();
  for (const r of rows) {
    const c = fd.get(`caption-${r.id}`);
    if (typeof c === 'string') captions.set(r.id, multiline(c.slice(0, 300)));
    const place = Number(fd.get(`place-${r.id}`));
    if (Number.isInteger(place) && place >= 1) wanted.set(r.id, Math.min(place, rows.length));
  }
  const order = reorder(rows.map(r => r.id), wanted);
  const changes = rows.flatMap(r => {
    const sortOrder = order.indexOf(r.id);
    const caption = captions.has(r.id) ? captions.get(r.id)! : r.caption;
    return sortOrder !== r.sortOrder || caption !== r.caption ? [{ id: r.id, sortOrder, caption }] : [];
  });
  if (changes.length) {
    await audited(o, `photos/${albumId}`, async tx => {
      for (const c of changes) await tx.update(photos).set({ sortOrder: c.sortOrder, caption: c.caption }).where(and(eq(photos.id, c.id), eq(photos.albumId, albumId)));
    });
  }
  return order.map(id => rows.find(r => r.id === id)!);
}

export async function savePhotos(slug: string, albumId: number, fd: FormData): Promise<void> {
  const o = await contentOffice(slug);
  const a = await albumOf(o, albumId);
  if (!a) redirect(withFlash(`${o.base}/photos`, { err: 'That album was deleted.' }));
  await applyEdits(o, a.id, fd);
  if (a.status === 'published') invalidateLeague(o.league.id);
  redirect(withFlash(`${albumPath(o, a.id)}#photos`, { ok: 'Captions and order saved.' }));
}

export async function setCover(slug: string, albumId: number, photoId: number, fd: FormData): Promise<void> {
  const o = await contentOffice(slug);
  const a = await albumOf(o, albumId);
  if (!a) redirect(withFlash(`${o.base}/photos`, { err: 'That album was deleted.' }));
  const list = await applyEdits(o, a.id, fd);
  const id = idOf(photoId);
  if (!id || !list.some(p => p.id === id)) redirect(withFlash(`${albumPath(o, a.id)}#photos`, { err: 'That photo was deleted.' }));
  await audited(o, `photos/${a.id}`, tx => tx.update(photoAlbums).set({ coverPhotoId: id }).where(eq(photoAlbums.id, a.id)));
  if (a.status === 'published') invalidateLeague(o.league.id);
  redirect(withFlash(`${albumPath(o, a.id)}#photos`, { ok: 'Cover photo chosen.' }));
}

export async function deletePhoto(slug: string, albumId: number, photoId: number, fd: FormData): Promise<void> {
  const o = await contentOffice(slug);
  const a = await albumOf(o, albumId);
  if (!a) redirect(withFlash(`${o.base}/photos`, { err: 'That album was deleted.' }));
  const list = await applyEdits(o, a.id, fd);
  const id = idOf(photoId);
  const ph = list.find(p => p.id === id);
  if (!ph) redirect(withFlash(`${albumPath(o, a.id)}#photos`, { err: 'That photo was already deleted.' }));
  await audited(o, `photos/${a.id}`, async tx => {
    await tx.delete(photos).where(and(eq(photos.id, ph.id), eq(photos.albumId, a.id)));
    if (a.coverPhotoId === ph.id) await tx.update(photoAlbums).set({ coverPhotoId: null }).where(eq(photoAlbums.id, a.id));
  });
  await dropPhotoFiles(o.league.id, [ph.key, ph.thumbKey]);
  if (a.status === 'published') invalidateLeague(o.league.id);
  redirect(withFlash(`${albumPath(o, a.id)}#photos`, { ok: 'Photo deleted.' }));
}

// ---------------------------------------------------------------------------------------------
// Tagging players
// ---------------------------------------------------------------------------------------------

export interface FoundPlayer extends PlayerHit { team: string | null }

/** Players to tag in the album's photos: those on its teams first. */
export async function findPlayersToTag(slug: string, albumId: number, q: string): Promise<FoundPlayer[]> {
  const o = await contentOffice(slug);
  const a = await albumOf(o, albumId);
  if (!a || typeof q !== 'string') return [];
  const [season, game] = await Promise.all([
    getCurrentSeason(o.league.id),
    a.gameId ? db.select({ homeTeamId: games.homeTeamId, awayTeamId: games.awayTeamId, seasonId: games.seasonId }).from(games).where(eq(games.id, a.gameId)).limit(1).then(r => r[0]) : undefined,
  ]);
  const teamIds = [a.teamId, game?.homeTeamId, game?.awayTeamId].filter((x): x is number => !!x);
  const [hits, tm] = await Promise.all([
    findPlayers(o.league.id, q.slice(0, 80), { seasonId: game?.seasonId ?? season?.id ?? null, teamIds, limit: 8 }),
    leagueTeams(o.league.id),
  ]);
  return hits.map(h => ({ ...h, team: h.teamId ? tm.get(h.teamId)?.abbr ?? null : null }));
}

async function tagsOf(photoId: number): Promise<TaggedPlayer[]> {
  const rows = await db.select({ playerId: players.id, first: players.firstName, last: players.lastName }).from(photoTags)
    .innerJoin(players, eq(players.id, photoTags.playerId)).where(eq(photoTags.photoId, photoId)).orderBy(players.lastName, players.firstName);
  return rows.map(r => ({ playerId: r.playerId, name: `${r.first} ${r.last}`.trim() }));
}

export type TagAnswer = { ok: true; tags: TaggedPlayer[] } | { ok: false; error: string };

async function photoOf(o: Office, photoId: number) {
  const id = idOf(photoId);
  const [ph] = id ? await db.select({ id: photos.id, albumId: photos.albumId, status: photoAlbums.status }).from(photos)
    .innerJoin(photoAlbums, eq(photoAlbums.id, photos.albumId))
    .where(and(eq(photos.id, id), eq(photos.leagueId, o.league.id))).limit(1) : [];
  return ph ?? null;
}

export async function tagPlayer(slug: string, photoId: number, playerId: number): Promise<TagAnswer> {
  const o = await contentOffice(slug);
  const ph = await photoOf(o, photoId);
  if (!ph) return { ok: false, error: 'This photo was deleted.' };
  const pid = idOf(playerId);
  const [pl] = pid ? await db.select({ id: players.id }).from(players).where(and(eq(players.id, pid), eq(players.leagueId, o.league.id))).limit(1) : [];
  if (!pl) return { ok: false, error: 'That player isn’t in the league any more.' };
  const now = await tagsOf(ph.id);
  if (now.length >= 30 && !now.some(t => t.playerId === pl.id)) return { ok: false, error: 'A photo can have 30 players tagged.' };
  await audited(o, `photos/${ph.albumId}`, tx => tx.insert(photoTags).values({ photoId: ph.id, playerId: pl.id }).onConflictDoNothing());
  if (ph.status === 'published') invalidateLeague(o.league.id);
  return { ok: true, tags: await tagsOf(ph.id) };
}

export async function untagPlayer(slug: string, photoId: number, playerId: number): Promise<TagAnswer> {
  const o = await contentOffice(slug);
  const ph = await photoOf(o, photoId);
  if (!ph) return { ok: false, error: 'This photo was deleted.' };
  const pid = idOf(playerId);
  if (pid) await audited(o, `photos/${ph.albumId}`, tx => tx.delete(photoTags).where(and(eq(photoTags.photoId, ph.id), eq(photoTags.playerId, pid))));
  if (ph.status === 'published') invalidateLeague(o.league.id);
  return { ok: true, tags: await tagsOf(ph.id) };
}

// Photo albums, from the database and the file store: cleaning an uploaded photo (turned the right
// way up, every bit of metadata stripped, the place it was taken included, then sized), the albums
// and photos the public sees once published, a game's album, the photos a player is tagged in, and
// the office's lists. The rules (sizes, order, titles) are in photo-rules.ts; the office's pages in
// src/app/office/[league]/photos; the public pages in src/app/[league]/photos.
import 'server-only';
import { createHash } from 'node:crypto';
import { and, asc, desc, eq, ilike, inArray, ne, or, sql, type SQL } from 'drizzle-orm';
import { db, type Tx } from '@/db';
import { games, photoAlbums, photos, photoTags, players, rosterEntries } from '@/db/schema';
import { cached, scopes } from '@/lib/cache';
import { deleteObject, putObject, sniffImage, UploadError } from '@/lib/storage';
import { words } from '@/lib/text';
import {
  HEADSHOT_LONG_SIDE, HEADSHOT_MAX_BYTES, PHOTO_LONG_SIDE, PHOTO_MAX_BYTES, PHOTO_MAX_PIXELS, PHOTO_THUMB_WIDTH, PHOTO_TYPES,
} from './photo-rules';

export type AlbumRow = typeof photoAlbums.$inferSelect;
export type PhotoRow = typeof photos.$inferSelect;
type Reader = Pick<Tx, 'select' | 'selectDistinctOn'>;

// ---------------------------------------------------------------------------------------------
// Cleaning and storing an uploaded photo
// ---------------------------------------------------------------------------------------------

export interface CleanPicture {
  /** the picture as JPEG, at most `longSide` pixels on its long side, without any metadata */
  full: Buffer;
  /** a copy `thumbWidth` pixels wide (null: the picture is no wider than that) */
  thumb: Buffer | null;
  width: number;
  height: number;
  /** a hash of the picture, for its file name */
  hash: string;
}

const BROKEN = 'That photo can’t be opened: the file may be damaged. Export it again and upload the new copy.';

/**
 * A photo as the site keeps it: checked by its content (JPEG, PNG or WebP), turned the way its EXIF
 * orientation says, flattened on white, sized to fit `longSide` and saved as JPEG. Sharp writes no
 * metadata unless asked, so the camera, the date and the GPS position are all gone.
 */
export async function cleanPicture(buf: Buffer, opts: { longSide?: number; thumbWidth?: number | null; maxBytes?: number } = {}): Promise<CleanPicture> {
  const longSide = opts.longSide ?? PHOTO_LONG_SIDE;
  const thumbWidth = opts.thumbWidth === undefined ? PHOTO_THUMB_WIDTH : opts.thumbWidth;
  const maxBytes = opts.maxBytes ?? PHOTO_MAX_BYTES;
  if (!buf.length) throw new UploadError('The file is empty.');
  if (buf.length > maxBytes) throw new UploadError(`Too big: a photo can be up to ${Math.round(maxBytes / 1024 / 1024)} MB.`);
  const type = sniffImage(buf);
  if (!type || !(type in PHOTO_TYPES)) throw new UploadError('That file isn’t a photo we can use. Upload JPEG, PNG or WebP photos.');
  // loaded on first use, so the pages that only read albums never load the image library
  const { default: sharp } = await import('sharp');
  const open = () => sharp(buf, { failOn: 'error', limitInputPixels: PHOTO_MAX_PIXELS, pages: 1 }).rotate();
  try {
    const meta = await sharp(buf, { failOn: 'error', limitInputPixels: PHOTO_MAX_PIXELS, pages: 1 }).metadata();
    if (!meta.width || !meta.height) throw new UploadError(BROKEN);
    const { data: full, info } = await open()
      .resize({ width: longSide, height: longSide, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 85, mozjpeg: true })
      .toBuffer({ resolveWithObject: true });
    const thumb = thumbWidth && info.width > thumbWidth
      ? await open().resize({ width: thumbWidth, withoutEnlargement: true }).flatten({ background: '#ffffff' }).jpeg({ quality: 78, mozjpeg: true }).toBuffer()
      : null;
    return { full, thumb, width: info.width, height: info.height, hash: createHash('sha256').update(full).digest('hex').slice(0, 20) };
  } catch (err) {
    if (err instanceof UploadError) throw err;
    const msg = String((err as Error)?.message || '');
    if (/pixel limit/i.test(msg)) throw new UploadError('That photo has too many pixels to open. Make it smaller (under 100 megapixels) and upload it again.');
    throw new UploadError(BROKEN);
  }
}

export interface StoredPhoto {
  key: string;
  thumbKey: string | null;
  width: number;
  height: number;
  size: number;
  contentType: string;
}

/** Clean a photo for an album and put it (and its grid copy) in the file store. */
export async function storePhoto(leagueId: number, buf: Buffer): Promise<StoredPhoto> {
  const p = await cleanPicture(buf);
  const folder = `leagues/${leagueId}/photos`;
  const key = `${folder}/${p.hash}.jpg`;
  const thumbKey = p.thumb ? `${folder}/${p.hash}-${PHOTO_THUMB_WIDTH}.jpg` : null;
  await putObject(key, p.full, 'image/jpeg');
  if (thumbKey && p.thumb) await putObject(thumbKey, p.thumb, 'image/jpeg');
  return { key, thumbKey, width: p.width, height: p.height, size: p.full.length, contentType: 'image/jpeg' };
}

/** A staff member's head shot: cleaned like an album's photos, 800 pixels at most. */
export async function storeHeadshot(leagueId: number, file: File | Blob | null | undefined): Promise<string | null> {
  if (!file || !file.size) return null;
  if (file.size > HEADSHOT_MAX_BYTES) throw new UploadError(`That photo is too big: a head shot can be up to ${HEADSHOT_MAX_BYTES / 1024 / 1024} MB.`);
  const p = await cleanPicture(Buffer.from(await file.arrayBuffer()), { longSide: HEADSHOT_LONG_SIDE, thumbWidth: null, maxBytes: HEADSHOT_MAX_BYTES });
  const key = `leagues/${leagueId}/staff/${p.hash}.jpg`;
  await putObject(key, p.full, 'image/jpeg');
  return key;
}

/**
 * Remove files no photo uses any more, once their photos are deleted. A file's name is a hash of the
 * picture, so the same picture uploaded twice is one file.
 */
export async function dropPhotoFiles(leagueId: number, keys: (string | null | undefined)[]): Promise<void> {
  const list = [...new Set(keys.filter((k): k is string => !!k))];
  if (!list.length) return;
  const used = await db.select({ key: photos.key, thumbKey: photos.thumbKey }).from(photos)
    .where(and(eq(photos.leagueId, leagueId), or(inArray(photos.key, list), inArray(photos.thumbKey, list))));
  const still = new Set(used.flatMap(u => [u.key, u.thumbKey]));
  for (const k of list) {
    if (still.has(k)) continue;
    try {
      await deleteObject(k);
    } catch (err) {
      console.warn(`[photos] ${k} stays in storage:`, (err as Error).message);
    }
  }
}


// ---------------------------------------------------------------------------------------------
// Albums with their cover and photo count
// ---------------------------------------------------------------------------------------------

export interface PhotoLite {
  id: number;
  key: string;
  thumbKey: string | null;
  width: number | null;
  height: number | null;
}

export interface AlbumCard {
  id: number;
  slug: string;
  title: string;
  description: string | null;
  takenOn: string | null;
  photographer: string | null;
  teamId: number | null;
  gameId: number | null;
  status: string;
  publishedAt: Date | null;
  updatedAt: Date;
  count: number;
  cover: PhotoLite | null;
  /** its game's teams */
  homeTeamId: number | null;
  awayTeamId: number | null;
}

const liteCols = { id: photos.id, key: photos.key, thumbKey: photos.thumbKey, width: photos.width, height: photos.height };

async function loadAlbums(run: Reader, where: SQL): Promise<AlbumCard[]> {
  const rows = await run.select({
    id: photoAlbums.id, slug: photoAlbums.slug, title: photoAlbums.title, description: photoAlbums.description, takenOn: photoAlbums.takenOn,
    photographer: photoAlbums.photographer, teamId: photoAlbums.teamId, gameId: photoAlbums.gameId, status: photoAlbums.status,
    publishedAt: photoAlbums.publishedAt, updatedAt: photoAlbums.updatedAt, coverPhotoId: photoAlbums.coverPhotoId,
    homeTeamId: games.homeTeamId, awayTeamId: games.awayTeamId,
  }).from(photoAlbums).leftJoin(games, eq(games.id, photoAlbums.gameId)).where(where)
    .orderBy(sql`${photoAlbums.takenOn} desc nulls last`, sql`${photoAlbums.publishedAt} desc nulls last`, desc(photoAlbums.id));
  if (!rows.length) return [];
  const ids = rows.map(r => r.id);
  const coverIds = rows.map(r => r.coverPhotoId).filter((x): x is number => !!x);
  const [counts, firsts, chosen] = await Promise.all([
    run.select({ albumId: photos.albumId, n: sql<number>`count(*)::int` }).from(photos).where(inArray(photos.albumId, ids)).groupBy(photos.albumId),
    run.selectDistinctOn([photos.albumId], { albumId: photos.albumId, ...liteCols }).from(photos).where(inArray(photos.albumId, ids))
      .orderBy(photos.albumId, asc(photos.sortOrder), asc(photos.id)),
    coverIds.length ? run.select({ albumId: photos.albumId, ...liteCols }).from(photos).where(inArray(photos.id, coverIds)) : Promise.resolve([]),
  ]);
  const n = new Map(counts.map(c => [c.albumId, c.n]));
  const first = new Map(firsts.map(({ albumId, ...p }) => [albumId, p]));
  const pick = new Map(chosen.map(({ albumId, ...p }) => [`${albumId}:${p.id}`, p]));
  return rows.map(({ coverPhotoId, ...r }) => ({
    ...r,
    count: n.get(r.id) ?? 0,
    cover: (coverPhotoId ? pick.get(`${r.id}:${coverPhotoId}`) : null) ?? first.get(r.id) ?? null,
  }));
}

/** Is the album about this team (its own team, or one of its game's)? */
export const albumOfTeam = (a: Pick<AlbumCard, 'teamId' | 'homeTeamId' | 'awayTeamId'>, teamId: number): boolean =>
  a.teamId === teamId || a.homeTeamId === teamId || a.awayTeamId === teamId;

// ---------------------------------------------------------------------------------------------
// The public site
// ---------------------------------------------------------------------------------------------

/** A league's published albums that have photos, newest first. */
export function publishedAlbums(leagueId: number): Promise<AlbumCard[]> {
  return cached(`site:albums:${leagueId}`, [scopes.league(leagueId)], async () =>
    (await loadAlbums(db, and(eq(photoAlbums.leagueId, leagueId), eq(photoAlbums.status, 'published'))!)).filter(a => a.count > 0));
}

/** Does the site (the league's, or a team's) have photos to show, for its menu? */
export async function hasPublicPhotos(leagueId: number, teamId: number | null): Promise<boolean> {
  const all = await publishedAlbums(leagueId);
  return teamId ? all.some(a => albumOfTeam(a, teamId)) : all.length > 0;
}

export interface TaggedPlayer { playerId: number; name: string }
export interface AlbumPhoto extends PhotoLite {
  caption: string | null;
  sortOrder: number;
  tags: TaggedPlayer[];
}

async function loadPhotos(run: Reader, albumId: number): Promise<AlbumPhoto[]> {
  const rows = await run.select({ ...liteCols, caption: photos.caption, sortOrder: photos.sortOrder }).from(photos)
    .where(eq(photos.albumId, albumId)).orderBy(asc(photos.sortOrder), asc(photos.id));
  if (!rows.length) return [];
  const tags = await run.select({ photoId: photoTags.photoId, playerId: players.id, first: players.firstName, last: players.lastName })
    .from(photoTags).innerJoin(players, eq(players.id, photoTags.playerId))
    .where(inArray(photoTags.photoId, rows.map(r => r.id))).orderBy(asc(players.lastName), asc(players.firstName));
  const by = new Map<number, TaggedPlayer[]>();
  for (const t of tags) by.set(t.photoId, [...(by.get(t.photoId) ?? []), { playerId: t.playerId, name: `${t.first} ${t.last}`.trim() }]);
  return rows.map(r => ({ ...r, tags: by.get(r.id) ?? [] }));
}

/** An album's photos in their order, with the players tagged in each. */
export function albumPhotos(leagueId: number, albumId: number): Promise<AlbumPhoto[]> {
  return cached(`site:album-photos:${albumId}`, [scopes.league(leagueId)], () => loadPhotos(db, albumId));
}

export interface AlbumView { album: AlbumCard; photos: AlbumPhoto[] }

/** A published album with its photos, by its address. */
export async function publishedAlbum(leagueId: number, slug: string): Promise<AlbumView | null> {
  const album = (await publishedAlbums(leagueId)).find(a => a.slug === slug);
  return album ? { album, photos: await albumPhotos(leagueId, album.id) } : null;
}

/** Any album by its address, drafts and empty ones too (the preview the league's office sees). */
export async function anyAlbum(leagueId: number, slug: string): Promise<AlbumView | null> {
  const [album] = await loadAlbums(db, and(eq(photoAlbums.leagueId, leagueId), eq(photoAlbums.slug, slug))!);
  return album ? { album, photos: await loadPhotos(db, album.id) } : null;
}

/** The newest published album of a game, with its photos. */
export async function gameAlbum(leagueId: number, gameId: number): Promise<AlbumView | null> {
  const album = (await publishedAlbums(leagueId)).find(a => a.gameId === gameId);
  return album ? { album, photos: await albumPhotos(leagueId, album.id) } : null;
}

export interface PlayerPhoto extends PhotoLite {
  caption: string | null;
  album: { id: number; slug: string; title: string; takenOn: string | null; photographer: string | null };
}

/** Every photo a player is tagged in, in published albums, newest album first (200 at most). */
function taggedPhotos(leagueId: number, playerId: number): Promise<PlayerPhoto[]> {
  return cached(`site:player-photos:${playerId}`, [scopes.league(leagueId)], async () => {
    const rows = await db.select({
      ...liteCols, caption: photos.caption,
      albumId: photoAlbums.id, slug: photoAlbums.slug, title: photoAlbums.title, takenOn: photoAlbums.takenOn, photographer: photoAlbums.photographer,
    }).from(photoTags).innerJoin(photos, eq(photos.id, photoTags.photoId)).innerJoin(photoAlbums, eq(photoAlbums.id, photos.albumId))
      .where(and(eq(photoTags.playerId, playerId), eq(photoAlbums.leagueId, leagueId), eq(photoAlbums.status, 'published')))
      .orderBy(sql`${photoAlbums.takenOn} desc nulls last`, desc(photoAlbums.id), asc(photos.sortOrder), asc(photos.id)).limit(200);
    return rows.map(({ albumId, slug, title, takenOn, photographer, ...p }) => ({ ...p, album: { id: albumId, slug, title, takenOn, photographer } }));
  });
}

/** The photos a player is tagged in, newest album first; on a team's site, only that team's albums. */
export async function playerPhotos(leagueId: number, playerId: number, opts: { limit?: number; teamId?: number | null } = {}): Promise<{ photos: PlayerPhoto[]; total: number }> {
  let list = await taggedPhotos(leagueId, playerId);
  if (opts.teamId) {
    const teamId = opts.teamId;
    const ok = new Set((await publishedAlbums(leagueId)).filter(a => albumOfTeam(a, teamId)).map(a => a.id));
    list = list.filter(p => ok.has(p.album.id));
  }
  return { photos: list.slice(0, opts.limit ?? 12), total: list.length };
}

// ---------------------------------------------------------------------------------------------
// The office
// ---------------------------------------------------------------------------------------------

/** Every album of the league, drafts too, newest first. */
export function officeAlbums(leagueId: number): Promise<AlbumCard[]> {
  return loadAlbums(db, eq(photoAlbums.leagueId, leagueId));
}

/** One album of the league, with its photos (drafts too). */
export async function officeAlbum(leagueId: number, id: number): Promise<{ album: AlbumRow; photos: AlbumPhoto[] } | null> {
  const [album] = await db.select().from(photoAlbums).where(and(eq(photoAlbums.leagueId, leagueId), eq(photoAlbums.id, id))).limit(1);
  return album ? { album, photos: await loadPhotos(db, album.id) } : null;
}

/** An album's address: the title's, made unique in the league (title-2, title-3…). */
export async function freeAlbumSlug(run: Reader, leagueId: number, base: string, exceptId?: number): Promise<string> {
  const rows = await run.select({ id: photoAlbums.id, slug: photoAlbums.slug }).from(photoAlbums)
    .where(and(eq(photoAlbums.leagueId, leagueId), or(eq(photoAlbums.slug, base), ilike(photoAlbums.slug, `${base}-%`))));
  const taken = new Set(rows.filter(r => r.id !== exceptId).map(r => r.slug));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
}

export interface GameChoice {
  id: number;
  date: string;
  homeTeamId: number;
  awayTeamId: number;
  homeScore: number;
  awayScore: number;
  status: string;
}

/** Games an album can be for: this season's played and scheduled games up to today, newest first (and the album's own game). */
export async function albumGames(leagueId: number, seasonId: number | null, today: string, keep: number | null): Promise<GameChoice[]> {
  const cols = {
    id: games.id, date: games.date, homeTeamId: games.homeTeamId, awayTeamId: games.awayTeamId,
    homeScore: games.homeScore, awayScore: games.awayScore, status: games.status,
  };
  const recent = seasonId
    ? await db.select(cols).from(games)
      .where(and(eq(games.leagueId, leagueId), eq(games.seasonId, seasonId), ne(games.status, 'cancelled'), sql`${games.date} <= ${today}`))
      .orderBy(desc(games.date), desc(games.id)).limit(300)
    : [];
  if (keep && !recent.some(g => g.id === keep)) {
    const [g] = await db.select(cols).from(games).where(and(eq(games.leagueId, leagueId), eq(games.id, keep))).limit(1);
    if (g) recent.unshift(g);
  }
  return recent;
}

export interface PlayerHit { id: number; name: string; position: string; teamId: number | null; number: string | null }

/** Players to tag, by name: those on the album's teams this season first. */
export async function findPlayers(leagueId: number, q: string, opts: { seasonId: number | null; teamIds?: number[]; limit?: number } = { seasonId: null }): Promise<PlayerHit[]> {
  const w = words(q);
  if (!w) return [];
  const found = await db.select({ id: players.id, first: players.firstName, last: players.lastName, position: players.position }).from(players)
    .where(and(eq(players.leagueId, leagueId), ilike(players.searchName, `%${w}%`)))
    .orderBy(asc(players.lastName), asc(players.firstName), asc(players.id)).limit(40);
  if (!found.length) return [];
  const roster = opts.seasonId
    ? await db.select({ playerId: rosterEntries.playerId, teamId: rosterEntries.teamId, number: rosterEntries.number }).from(rosterEntries)
      .where(and(eq(rosterEntries.seasonId, opts.seasonId), inArray(rosterEntries.playerId, found.map(p => p.id))))
      .orderBy(asc(rosterEntries.id))
    : [];
  const on = new Map<number, { teamId: number; number: string | null }>();
  for (const r of roster) on.set(r.playerId, { teamId: r.teamId, number: r.number }); // the latest team they joined
  const mine = new Set(opts.teamIds ?? []);
  const hits = found.map(p => ({ id: p.id, name: `${p.first} ${p.last}`.trim(), position: p.position, teamId: on.get(p.id)?.teamId ?? null, number: on.get(p.id)?.number ?? null }));
  hits.sort((a, b) => Number(mine.has(b.teamId ?? 0)) - Number(mine.has(a.teamId ?? 0)) || Number(!!b.teamId) - Number(!!a.teamId));
  return hits.slice(0, opts.limit ?? 10);
}

/** The place after an album's last photo. */
export async function nextPhotoPlace(run: Reader, albumId: number): Promise<number> {
  const [r] = await run.select({ n: sql<number | null>`max(${photos.sortOrder})` }).from(photos).where(eq(photos.albumId, albumId));
  return (r?.n ?? -1) + 1;
}

/** How many photos an album has. */
export async function photoCount(run: Reader, albumId: number): Promise<number> {
  const [r] = await run.select({ n: sql<number>`count(*)::int` }).from(photos).where(eq(photos.albumId, albumId));
  return r?.n ?? 0;
}

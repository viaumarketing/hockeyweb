// Photo albums against the test database, through the office's server actions: only admins and
// editors make albums; an album for a game is named after it; uploads are turned the right way up,
// stripped of every bit of metadata (the GPS position included), sized to 2400 pixels at most with a
// 640-pixel copy for grids, and the same picture twice is kept once; the public sees an album once
// it is published and has photos; captions, order, the cover, tags (the player's page shows the
// photos they're in), deleting a photo (its files go unless another photo uses them) and the whole
// album. Team staff get head shots cleaned the same way, and bios (a team manager, their own team
// only). Then the demo: a league gets its pages, menu links, staff bios and a game's album once.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { and, eq, isNull } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { dbAvailable, truncateAll } from '../../helpers/db';

const signedIn = vi.hoisted(() => ({ viewer: null as unknown }));
// audited() reads the request's address; redirect(), forbidden() and notFound() end a request
vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock('next/cache', async orig => ({ ...(await orig<typeof import('next/cache')>()), refresh: () => {} }));
vi.mock('next/navigation', async orig => ({
  ...(await orig<typeof import('next/navigation')>()),
  redirect: (url: string) => {
    throw new Error(`redirect ${url}`);
  },
  forbidden: () => {
    throw new Error('forbidden');
  },
  notFound: () => {
    throw new Error('not found');
  },
}));
vi.mock('@/lib/auth/viewer', async orig => ({
  ...(await orig<typeof import('@/lib/auth/viewer')>()),
  getViewer: async () => signedIn.viewer,
  requireViewer: async () => {
    if (!signedIn.viewer) throw new Error('redirect /login');
    return signedIn.viewer;
  },
}));

const ok = await dbAvailable();

describe.skipIf(!ok)('photo albums', async () => {
  // this file's own folder for the stored photos, emptied at the end
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-site-photos-'));
  process.env.DATA_DIR = dataDir;
  afterAll(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  const { db } = await import('@/db');
  const S = await import('@/db/schema');
  const { addDays, todayIn } = await import('@/lib/dates');
  const { getLeagueById } = await import('@/lib/leagues');
  const { getObjectBuffer } = await import('@/lib/storage');
  const { playerSearchName } = await import('@/lib/text');
  const Ph = await import('@/lib/site/photos');
  const { siteMenu } = await import('@/lib/site/pages');
  const A = await import('@/app/office/[league]/photos/actions');
  const { seedDemoSite } = await import('@/server/demo/site');
  type Role = 'admin' | 'editor' | 'team';

  const slug = 'phl';
  const TZ = 'America/Toronto';
  const gameDay = addDays(todayIn(TZ), -2);
  let leagueId = 0;
  let otherLeagueId = 0;
  let seasonId = 0;
  let home = 0;
  let away = 0;
  let foxes = 0;
  let gameId = 0;
  let otherGame = 0;
  const pl: Record<'avery' | 'blair' | 'aaron' | 'dana', number> = { avery: 0, blair: 0, aaron: 0, dana: 0 };
  const user: Record<'admin' | 'editor' | 'manager' | 'fan', number> = { admin: 0, editor: 0, manager: 0, fan: 0 };
  let albumId = 0;
  const photoIds: number[] = [];

  const form = (v: Record<string, string>) => {
    const fd = new FormData();
    for (const [k, x] of Object.entries(v)) fd.set(k, x);
    return fd;
  };
  const fileForm = (buf: Buffer, name: string, type: string) => {
    const fd = new FormData();
    fd.set('file', new File([new Uint8Array(buf)], name, { type }));
    fd.set('name', name);
    return fd;
  };
  /** The address a server action sent the browser to, decoded ('' when it didn't redirect). */
  const redirected = async (p: Promise<unknown>) => decodeURIComponent(String((await p.then(() => null, e => e as Error))?.message ?? '').replace(/\+/g, ' '));
  const signIn = (who: keyof typeof user, role?: Role, teamId: number | null = null) => {
    signedIn.viewer = {
      id: user[who], email: `${who}@example.com`, name: who, platformRole: null, emailVerified: true, twoStepOn: false, impersonatorId: null,
      memberships: role ? [{ leagueId, role, teamId }] : [],
    };
  };
  const albumForm = (v: Partial<Record<'title' | 'slug' | 'takenOn' | 'gameId' | 'teamId' | 'photographer' | 'description' | 'status', string>>) =>
    form({ title: '', slug: '', takenOn: '', gameId: '', teamId: '', photographer: '', description: '', status: 'draft', ...v });
  const rows = async (id = albumId) => db.select().from(S.photos).where(eq(S.photos.albumId, id)).orderBy(S.photos.sortOrder, S.photos.id);
  const stored = async (key: string | null) => (key ? getObjectBuffer(key) : null);

  // pictures made for the test: a camera photo turned on its side, with the camera's name and where it was taken
  const camera = () => sharp({ create: { width: 1600, height: 800, channels: 3, background: '#b91c1c' } })
    .withExif({ IFD0: { Make: 'TestCam' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '45/1 30/1 0/1', GPSLongitudeRef: 'W', GPSLongitude: '73/1 34/1 0/1' } })
    .withMetadata({ orientation: 6 })
    .jpeg().toBuffer();
  const GPS_IFD = Buffer.from([0x25, 0x88]); // the GPS tag (0x8825), as the test's pictures store it

  beforeAll(async () => {
    await truncateAll();
    const [lg] = await db.insert(S.leagues).values({ slug, name: 'Photo League', abbreviation: 'PHL', timezone: TZ }).returning();
    leagueId = lg.id;
    const [other] = await db.insert(S.leagues).values({ slug: 'otherp', name: 'Other League', abbreviation: 'OTP', timezone: TZ }).returning();
    otherLeagueId = other.id;
    const [season] = await db.insert(S.seasons).values({ leagueId, name: '2026-27', isCurrent: true }).returning();
    seasonId = season.id;
    [{ id: home }, { id: away }, { id: foxes }] = await db.insert(S.teams).values([
      { leagueId, slug: 'hawks', city: 'Hometown', name: 'Hawks', abbr: 'HAW', primaryColor: '#7a1f2b', secondaryColor: '#f2c14e' },
      { leagueId, slug: 'owls', city: 'Awayville', name: 'Owls', abbr: 'OWL', primaryColor: '#0b2346', secondaryColor: '#9ad1ff' },
      { leagueId, slug: 'foxes', city: 'Foxton', name: 'Foxes', abbr: 'FOX' },
    ]).returning({ id: S.teams.id });
    const [otherTeam] = await db.insert(S.teams).values({ leagueId: otherLeagueId, slug: 'bears', city: 'Elsewhere', name: 'Bears', abbr: 'BEA' }).returning();
    const [otherSeason] = await db.insert(S.seasons).values({ leagueId: otherLeagueId, name: '2026-27', isCurrent: true }).returning();
    [{ id: otherGame }] = await db.insert(S.games).values({ leagueId: otherLeagueId, seasonId: otherSeason.id, date: gameDay, homeTeamId: otherTeam.id, awayTeamId: otherTeam.id, status: 'final' }).returning({ id: S.games.id });
    [{ id: gameId }] = await db.insert(S.games).values({ leagueId, seasonId, date: gameDay, time: '19:00', homeTeamId: home, awayTeamId: away, status: 'final', homeScore: 3, awayScore: 2 }).returning({ id: S.games.id });
    const people: [keyof typeof pl, string, string, number, number | null][] = [
      ['avery', 'Avery', 'Stone', leagueId, home], ['blair', 'Blair', 'Stone', leagueId, away], ['aaron', 'Aaron', 'Stone', leagueId, foxes], ['dana', 'Dana', 'Stone', otherLeagueId, null],
    ];
    for (const [k, first, last, lgId, teamId] of people) {
      const [p] = await db.insert(S.players).values({ leagueId: lgId, firstName: first, lastName: last, searchName: playerSearchName(first, last), position: 'C' }).returning();
      if (teamId) await db.insert(S.rosterEntries).values({ leagueId, seasonId, teamId, playerId: p.id, number: String(10 + Object.values(pl).filter(Boolean).length), status: 'active' });
      pl[k] = p.id;
    }
    for (const k of Object.keys(user) as (keyof typeof user)[]) {
      const [u] = await db.insert(S.users).values({ email: `${k}@example.com`, name: k }).returning({ id: S.users.id });
      user[k] = u.id;
    }
  });

  it('lets only the league’s admins and editors make albums and upload', async () => {
    signedIn.viewer = null;
    await expect(A.saveAlbum(slug, null, {}, albumForm({ gameId: String(gameId) }))).rejects.toThrow('redirect /login');
    signIn('fan');
    await expect(A.saveAlbum(slug, null, {}, albumForm({ gameId: String(gameId) }))).rejects.toThrow('forbidden');
    signIn('manager', 'team', home);
    await expect(A.saveAlbum(slug, null, {}, albumForm({ gameId: String(gameId) }))).rejects.toThrow('forbidden');
    await expect(A.uploadPhoto(slug, 1, fileForm(await camera(), 'a.jpg', 'image/jpeg'))).rejects.toThrow('forbidden');
    await expect(A.tagPlayer(slug, 1, pl.avery)).rejects.toThrow('forbidden');
    expect(await db.select().from(S.photoAlbums)).toHaveLength(0);
  });

  it('names a game’s album after the game', async () => {
    signIn('editor', 'editor');
    expect(await A.saveAlbum(slug, null, {}, albumForm({ gameId: String(otherGame) }))).toMatchObject({ ok: false, fieldErrors: { gameId: 'Pick one of the league’s games.' } });
    expect((await A.saveAlbum(slug, null, {}, albumForm({}))).fieldErrors?.title).toBe('Give the album a title (or pick its game, to name it after the game).');
    const to = await redirected(A.saveAlbum(slug, null, {}, albumForm({ gameId: String(gameId), photographer: 'League media team' })));
    const m = /^redirect \/office\/phl\/photos\/(\d+)\?ok=Album made\. Add its photos below\.$/.exec(to);
    expect(m, to).not.toBeNull();
    albumId = Number(m![1]);
    const [a] = await db.select().from(S.photoAlbums).where(eq(S.photoAlbums.id, albumId));
    expect(a).toMatchObject({
      title: 'Awayville Owls at Hometown Hawks', takenOn: gameDay, slug: `awayville-owls-at-hometown-hawks-${gameDay}`, gameId, status: 'draft',
      photographer: 'League media team', createdBy: user.editor, publishedAt: null,
    });
  });

  it('turns, strips and sizes uploads, and keeps the same picture once', async () => {
    signIn('editor', 'editor');
    const raw = await camera();
    const before = await sharp(raw).metadata();
    expect(before.orientation).toBe(6);
    expect(before.exif?.includes(GPS_IFD)).toBe(true);

    expect(await A.uploadPhoto(slug, albumId, fileForm(raw, 'IMG_0001.JPG', 'image/jpeg'))).toEqual({ ok: true, name: 'IMG_0001.JPG' });
    const [p1] = await rows();
    expect(p1).toMatchObject({ width: 800, height: 1600, contentType: 'image/jpeg', sortOrder: 0, uploadedBy: user.editor });
    expect(p1.key).toMatch(new RegExp(`^leagues/${leagueId}/photos/[0-9a-f]{20}\\.jpg$`));
    expect(p1.thumbKey).toBe(p1.key.replace('.jpg', '-640.jpg'));
    const full = await stored(p1.key);
    const meta = await sharp(full!).metadata();
    // upright, and nothing left of the camera's data: no EXIF (no GPS), no colour profile, no XMP
    expect({ w: meta.width, h: meta.height, orientation: meta.orientation, exif: meta.exif, icc: meta.icc, xmp: meta.xmp }).toEqual({ w: 800, h: 1600, orientation: undefined, exif: undefined, icc: undefined, xmp: undefined });
    expect(full!.includes(Buffer.from('TestCam'))).toBe(false);
    expect(p1.size).toBe(full!.length);
    const thumb = await sharp((await stored(p1.thumbKey))!).metadata();
    expect({ w: thumb.width, h: thumb.height, exif: thumb.exif }).toEqual({ w: 640, h: 1280, exif: undefined });

    // a big PNG: 2400 pixels on its long side
    const png = await sharp({ create: { width: 3000, height: 1200, channels: 4, background: { r: 0, g: 80, b: 160, alpha: 0.5 } } }).png().toBuffer();
    expect((await A.uploadPhoto(slug, albumId, fileForm(png, 'banner.png', 'image/png'))).ok).toBe(true);
    // a small WebP: kept at its size, no grid copy needed
    const webp = await sharp({ create: { width: 500, height: 300, channels: 3, background: '#16a34a' } }).webp().toBuffer();
    expect((await A.uploadPhoto(slug, albumId, fileForm(webp, 'small.webp', 'image/webp'))).ok).toBe(true);
    // the first one again
    expect(await A.uploadPhoto(slug, albumId, fileForm(raw, 'IMG_0001 copy.JPG', 'image/jpeg'))).toEqual({ ok: true, name: 'IMG_0001 copy.JPG', duplicate: true });
    const all = await rows();
    expect(all.map(r => [r.width, r.height, r.sortOrder, !!r.thumbKey])).toEqual([[800, 1600, 0, true], [2400, 960, 1, true], [500, 300, 2, false]]);
    photoIds.push(...all.map(r => r.id));

    // what can't be used, and why
    const said = async (buf: Buffer, name: string, type: string) => (await A.uploadPhoto(slug, albumId, fileForm(buf, name, type))).error;
    expect(await said(Buffer.from('not a photo at all'), 'notes.jpg', 'image/jpeg')).toBe('That file isn’t a photo we can use. Upload JPEG, PNG or WebP photos.');
    expect(await said(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]), 'broken.jpg', 'image/jpeg')).toBe('That photo can’t be opened: the file may be damaged. Export it again and upload the new copy.');
    expect(await said(Buffer.alloc(0), 'empty.jpg', 'image/jpeg')).toBe('The file is empty.');
    const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64');
    expect(await said(gif, 'dot.gif', 'image/gif')).toBe('That file isn’t a photo we can use. Upload JPEG, PNG or WebP photos.');
    expect(await A.uploadPhoto(slug, 999_999, fileForm(webp, 'small.webp', 'image/webp'))).toEqual({ ok: false, name: 'small.webp', error: 'This album was deleted.' });
    expect(await rows()).toHaveLength(3);
  });

  it('shows an album to the public once it is published and has photos', async () => {
    signIn('editor', 'editor');
    const a = (await db.select().from(S.photoAlbums).where(eq(S.photoAlbums.id, albumId)))[0];
    expect(await Ph.publishedAlbums(leagueId)).toEqual([]);
    expect(await Ph.publishedAlbum(leagueId, a.slug)).toBeNull();
    expect(await Ph.gameAlbum(leagueId, gameId)).toBeNull();
    expect(await Ph.hasPublicPhotos(leagueId, null)).toBe(false);
    // the office's preview sees the draft
    expect((await Ph.anyAlbum(leagueId, a.slug))?.photos).toHaveLength(3);

    const r = await A.saveAlbum(slug, albumId, {}, albumForm({ title: a.title, gameId: String(gameId), photographer: 'League media team', status: 'published' }));
    expect(r).toEqual({ ok: true, message: 'Published: the album is on the website now.' });
    expect((await db.select().from(S.photoAlbums).where(eq(S.photoAlbums.id, albumId)))[0].publishedAt).toBeInstanceOf(Date);
    const [card] = await Ph.publishedAlbums(leagueId);
    expect(card).toMatchObject({ id: albumId, count: 3, gameId, homeTeamId: home, awayTeamId: away, slug: a.slug });
    expect(card.cover?.id).toBe(photoIds[0]);
    expect((await Ph.gameAlbum(leagueId, gameId))?.photos.map(p => p.id)).toEqual(photoIds);
    expect(await Ph.hasPublicPhotos(leagueId, null)).toBe(true);
    // a team's website: the albums of its games
    expect(await Ph.hasPublicPhotos(leagueId, home)).toBe(true);
    expect(await Ph.hasPublicPhotos(leagueId, foxes)).toBe(false);

    // an album without photos stays off the website, and the office is told why
    const to = await redirected(A.saveAlbum(slug, null, {}, albumForm({ title: 'Awards night', takenOn: gameDay, teamId: String(foxes) })));
    const empty = Number(/photos\/(\d+)\?/.exec(to)![1]);
    const said = await A.saveAlbum(slug, empty, {}, albumForm({ title: 'Awards night', takenOn: gameDay, teamId: String(foxes), status: 'published' }));
    expect(said).toEqual({ ok: true, message: 'Published, but it has no photos yet: the website lists it once it has some.' });
    expect((await Ph.publishedAlbums(leagueId)).map(x => x.id)).toEqual([albumId]);
    expect(await A.saveAlbum(slug, empty, {}, albumForm({ title: 'Awards night', teamId: String(foxes), slug: card.slug, status: 'published' }))).toMatchObject({
      ok: false, fieldErrors: { slug: `Another album uses the address “${card.slug}”. Choose another one.` },
    });
  });

  it('saves captions and order, and the cover', async () => {
    signIn('admin', 'admin');
    const [p1, p2, p3] = photoIds;
    const to = await redirected(A.savePhotos(slug, albumId, form({ [`caption-${p3}`]: '  The winning goal\r\nin overtime ', [`place-${p3}`]: '1', [`caption-${p1}`]: 'Warm-up', [`place-${p1}`]: '2' })));
    expect(to).toBe(`redirect /office/phl/photos/${albumId}?ok=Captions and order saved.#photos`);
    expect((await rows()).map(r => [r.id, r.caption])).toEqual([[p3, 'The winning goal\nin overtime'], [p1, 'Warm-up'], [p2, null]]);
    expect((await Ph.gameAlbum(leagueId, gameId))?.photos.map(p => p.id)).toEqual([p3, p1, p2]);
    // with nothing chosen the cover is the first photo
    expect((await Ph.publishedAlbums(leagueId))[0].cover?.id).toBe(p3);

    expect(await redirected(A.setCover(slug, albumId, p2, form({})))).toBe(`redirect /office/phl/photos/${albumId}?ok=Cover photo chosen.#photos`);
    expect((await Ph.publishedAlbums(leagueId))[0].cover?.id).toBe(p2);
    expect(await redirected(A.setCover(slug, albumId, 999_999, form({})))).toBe(`redirect /office/phl/photos/${albumId}?err=That photo was deleted.#photos`);
  });

  it('tags players, and their page shows the photos they’re in', async () => {
    signIn('editor', 'editor');
    const [p1, p2, p3] = photoIds;
    // the album's teams first; nobody from another league
    const found = await A.findPlayersToTag(slug, albumId, 'stone');
    expect(found.map(f => [f.name, f.team])).toEqual([['Avery Stone', 'HAW'], ['Blair Stone', 'OWL'], ['Aaron Stone', 'FOX']]);
    expect(await A.findPlayersToTag(slug, albumId, '  ')).toEqual([]);

    expect(await A.tagPlayer(slug, p3, pl.avery)).toEqual({ ok: true, tags: [{ playerId: pl.avery, name: 'Avery Stone' }] });
    expect(await A.tagPlayer(slug, p3, pl.avery)).toEqual({ ok: true, tags: [{ playerId: pl.avery, name: 'Avery Stone' }] });
    expect((await A.tagPlayer(slug, p3, pl.blair)).ok).toBe(true);
    expect((await A.tagPlayer(slug, p1, pl.avery)).ok).toBe(true);
    expect(await A.tagPlayer(slug, p2, pl.dana)).toEqual({ ok: false, error: 'That player isn’t in the league any more.' });
    expect(await A.tagPlayer(slug, 999_999, pl.avery)).toEqual({ ok: false, error: 'This photo was deleted.' });

    const avery = await Ph.playerPhotos(leagueId, pl.avery);
    expect(avery.total).toBe(2);
    expect(avery.photos.map(p => p.id)).toEqual([p3, p1]);
    expect(avery.photos[0]).toMatchObject({ caption: 'The winning goal\nin overtime', album: { id: albumId, photographer: 'League media team' } });
    expect((await Ph.playerPhotos(leagueId, pl.avery, { limit: 1 })).photos).toHaveLength(1);
    // on the Hawks' website (their game) and not on the Foxes'
    expect((await Ph.playerPhotos(leagueId, pl.avery, { teamId: home })).total).toBe(2);
    expect((await Ph.playerPhotos(leagueId, pl.avery, { teamId: foxes })).total).toBe(0);
    expect((await Ph.gameAlbum(leagueId, gameId))?.photos[0].tags.map(t => t.name)).toEqual(['Avery Stone', 'Blair Stone']);

    expect(await A.untagPlayer(slug, p1, pl.avery)).toEqual({ ok: true, tags: [] });
    expect((await Ph.playerPhotos(leagueId, pl.avery)).total).toBe(1);

    // a draft album's photos stay off the player's page
    await A.saveAlbum(slug, albumId, {}, albumForm({ title: 'Awayville Owls at Hometown Hawks', gameId: String(gameId), status: 'draft' }));
    expect((await Ph.playerPhotos(leagueId, pl.avery)).total).toBe(0);
    expect(await Ph.gameAlbum(leagueId, gameId)).toBeNull();
    await A.saveAlbum(slug, albumId, {}, albumForm({ title: 'Awayville Owls at Hometown Hawks', gameId: String(gameId), photographer: 'League media team', status: 'published' }));
    expect((await Ph.playerPhotos(leagueId, pl.avery)).total).toBe(1);
  });

  it('deletes a photo (its files unless another photo uses them) and a whole album', async () => {
    signIn('admin', 'admin');
    const [p1, p2] = photoIds;
    const [r1] = await db.select().from(S.photos).where(eq(S.photos.id, p1));
    const [r2] = await db.select().from(S.photos).where(eq(S.photos.id, p2));
    // the same picture in a second album: one file for both
    const to = await redirected(A.saveAlbum(slug, null, {}, albumForm({ title: 'Best of the season', takenOn: gameDay })));
    const second = Number(/photos\/(\d+)\?/.exec(to)![1]);
    expect((await A.uploadPhoto(slug, second, fileForm(await camera(), 'again.jpg', 'image/jpeg'))).ok).toBe(true);
    expect((await rows(second))[0].key).toBe(r1.key);

    // the cover goes: the album's cover is its first photo again
    expect(await redirected(A.deletePhoto(slug, albumId, p2, form({})))).toBe(`redirect /office/phl/photos/${albumId}?ok=Photo deleted.#photos`);
    expect((await db.select().from(S.photoAlbums).where(eq(S.photoAlbums.id, albumId)))[0].coverPhotoId).toBeNull();
    expect(await stored(r2.key)).toBeNull();
    expect(await stored(r2.thumbKey)).toBeNull();
    expect(await redirected(A.deletePhoto(slug, albumId, p2, form({})))).toBe(`redirect /office/phl/photos/${albumId}?err=That photo was already deleted.#photos`);

    expect(await redirected(A.deletePhoto(slug, albumId, p1, form({})))).toMatch(/ok=Photo deleted\./);
    // still used by the second album
    expect(await stored(r1.key)).not.toBeNull();
    expect(await stored(r1.thumbKey)).not.toBeNull();

    expect(await redirected(A.deleteAlbum(slug, second))).toBe('redirect /office/phl/photos?ok=Deleted the album “Best of the season” and its photo.');
    expect(await stored(r1.key)).toBeNull();
    expect(await db.select().from(S.photos).where(eq(S.photos.albumId, second))).toHaveLength(0);
    expect(await redirected(A.deleteAlbum(slug, second))).toBe('redirect /office/phl/photos?err=That album was already deleted.');

    // tags go with their photos
    const [left] = await rows();
    expect(await db.select().from(S.photoTags).where(eq(S.photoTags.photoId, left.id))).toHaveLength(2);
    expect(await redirected(A.deleteAlbum(slug, albumId))).toBe('redirect /office/phl/photos?ok=Deleted the album “Awayville Owls at Hometown Hawks” and its photo.');
    expect(await db.select().from(S.photoTags)).toHaveLength(0);
    expect(await Ph.publishedAlbums(leagueId)).toEqual([]);
    expect((await Ph.playerPhotos(leagueId, pl.avery)).total).toBe(0);
  });

  it('records albums and photos in the change history, with who made the change', async () => {
    const log = await db.select().from(S.auditLog).where(eq(S.auditLog.leagueId, leagueId));
    expect(log.some(l => l.tableName === 'photo_albums' && l.op === 'insert' && l.userId === user.editor)).toBe(true);
    expect(log.some(l => l.tableName === 'photo_albums' && l.op === 'delete' && l.userId === user.admin)).toBe(true);
    expect(log.some(l => l.tableName === 'photos' && l.op === 'insert' && l.userId === user.editor)).toBe(true);
    expect(log.some(l => l.tableName === 'photos' && l.op === 'update' && l.userId === user.admin)).toBe(true);
  });

  it('gives team staff a head shot (cleaned like album photos) and a bio', async () => {
    const T = await import('@/app/office/[league]/teams/actions');
    const { teamStaff } = await import('@/lib/site/teamsite');
    const staffForm = (v: Record<string, string>, photo?: [Buffer, string, string]) => {
      const fd = form({ name: 'Pat Example', role: 'Head coach', email: '', phone: '', bio: '', ...v });
      if (photo) fd.set('photo', new File([new Uint8Array(photo[0])], photo[1], { type: photo[2] }));
      return fd;
    };
    signIn('manager', 'team', home);
    // another team's staff is out of reach
    await expect(T.addStaff(slug, away, {}, staffForm({}))).rejects.toThrow('forbidden');
    const bad = await T.addStaff(slug, home, {}, staffForm({}, [Buffer.from('not a photo'), 'pat.jpg', 'image/jpeg']));
    expect(bad).toMatchObject({ ok: false, fieldErrors: { photo: 'That file isn’t a photo we can use. Upload JPEG, PNG or WebP photos.' } });

    const to = await redirected(T.addStaff(slug, home, {}, staffForm({ bio: 'Coached for six seasons.\r\nPlayed junior nearby.' }, [await camera(), 'pat.jpg', 'image/jpeg'])));
    expect(to).toBe(`redirect /office/phl/teams/${home}?ok=Pat Example added to the staff.#staff`);
    const [pat] = await db.select().from(S.staff).where(eq(S.staff.teamId, home));
    expect(pat.bio).toBe('Coached for six seasons.\nPlayed junior nearby.');
    expect(pat.photoKey).toMatch(new RegExp(`^leagues/${leagueId}/staff/[0-9a-f]{20}\\.jpg$`));
    const shot = await sharp((await stored(pat.photoKey))!).metadata();
    // turned upright, 800 pixels at most, nothing of the camera's data
    expect({ w: shot.width, h: shot.height, exif: shot.exif, icc: shot.icc }).toEqual({ w: 400, h: 800, exif: undefined, icc: undefined });
    expect(await teamStaff(leagueId, home)).toEqual([{ id: pat.id, name: 'Pat Example', role: 'Head coach', photoKey: pat.photoKey, bio: 'Coached for six seasons.\nPlayed junior nearby.' }]);

    // a new photo: the old file goes
    const webp = await sharp({ create: { width: 900, height: 900, channels: 3, background: '#0369a1' } }).webp().toBuffer();
    expect(await redirected(T.saveStaff(slug, home, pat.id, staffForm({ bio: 'Coached for six seasons.', sortOrder: '0' }, [webp, 'new.webp', 'image/webp'])))).toBe(`redirect /office/phl/teams/${home}?ok=Pat Example saved.#staff`);
    const [after] = await db.select().from(S.staff).where(eq(S.staff.id, pat.id));
    expect(after.photoKey).not.toBe(pat.photoKey);
    expect(await stored(pat.photoKey)).toBeNull();
    expect((await sharp((await stored(after.photoKey))!).metadata()).width).toBe(800);
    // saved without a new file: the photo stays
    await redirected(T.saveStaff(slug, home, pat.id, staffForm({ bio: 'Coached for six seasons.', sortOrder: '0' })));
    expect((await db.select().from(S.staff).where(eq(S.staff.id, pat.id)))[0].photoKey).toBe(after.photoKey);
    expect(await redirected(T.saveStaff(slug, home, pat.id, staffForm({ bio: 'x'.repeat(1001) })))).toBe(`redirect /office/phl/teams/${home}?err=Pat Example’s bio is too long: keep it under 1,000 characters.#staff`);
    // taken off
    await redirected(T.saveStaff(slug, home, pat.id, staffForm({ bio: '', removePhoto: 'on', sortOrder: '0' })));
    expect((await db.select().from(S.staff).where(eq(S.staff.id, pat.id)))[0]).toMatchObject({ photoKey: null, bio: null });
    expect(await stored(after.photoKey)).toBeNull();

    await redirected(T.saveStaff(slug, home, pat.id, staffForm({ sortOrder: '0' }, [webp, 'new.webp', 'image/webp'])));
    const [last] = await db.select().from(S.staff).where(eq(S.staff.id, pat.id));
    expect(await redirected(T.deleteStaff(slug, home, pat.id))).toBe(`redirect /office/phl/teams/${home}?ok=Pat Example removed from the staff.#staff`);
    expect(await stored(last.photoKey)).toBeNull();
  });

  it('gives a demo league its pages, links, staff bios and a game’s album, once', { timeout: 90_000 }, async () => {
    const [lg] = await db.insert(S.leagues).values({ slug: 'demosite', name: 'Demo Site League', abbreviation: 'DSL', timezone: TZ }).returning();
    const [season] = await db.insert(S.seasons).values({ leagueId: lg.id, name: '2026-27', isCurrent: true }).returning();
    const [h, v] = await db.insert(S.teams).values([
      { leagueId: lg.id, slug: 'stallions', city: 'Avon', name: 'Stallions', abbr: 'AVS', primaryColor: '#14532d', secondaryColor: '#facc15', sortOrder: 0 },
      { leagueId: lg.id, slug: 'bears', city: 'Brant', name: 'Bears', abbr: 'BRB', primaryColor: '#1e3a8a', secondaryColor: '#e5e7eb', sortOrder: 1 },
    ]).returning();
    const [scorer] = await db.insert(S.players).values({ leagueId: lg.id, firstName: 'Robin', lastName: 'Example', searchName: 'robin example', position: 'C' }).returning();
    const [helper] = await db.insert(S.players).values({ leagueId: lg.id, firstName: 'Sky', lastName: 'Example', searchName: 'sky example', position: 'D' }).returning();
    const [g] = await db.insert(S.games).values({ leagueId: lg.id, seasonId: season.id, date: gameDay, homeTeamId: h.id, awayTeamId: v.id, status: 'final', homeScore: 1, awayScore: 0 }).returning();
    await db.insert(S.gameEvents).values({ leagueId: lg.id, gameId: g.id, type: 'goal', teamId: h.id, period: 2, elapsed: 300, playerId: scorer.id, assist1Id: helper.id, strength: 'EV' });
    // a later game not played yet is passed over
    await db.insert(S.games).values({ leagueId: lg.id, seasonId: season.id, date: addDays(todayIn(TZ), 3), homeTeamId: v.id, awayTeamId: h.id });

    expect(await seedDemoSite(lg.id)).toEqual({ pages: 3, links: 2, bios: 2, photos: 6 });
    const league = (await getLeagueById(lg.id))!;
    const menu = await siteMenu({ league, teamId: null, base: '/demosite' });
    expect(menu.map(m => m.label)).toEqual(['Tickets', 'Contact us', 'Code of conduct', 'Gear shop', 'Volunteer']);
    expect(menu[0].href).toBe('/demosite/p/tickets');
    expect((await siteMenu({ league, teamId: null, base: '/demosite' }, 'fr')).map(m => m.label)).toEqual(['Billets', 'Nous joindre', 'Code de conduite', 'Boutique', 'Bénévolat']);

    const [album] = await Ph.publishedAlbums(lg.id);
    expect(album).toMatchObject({ title: 'Brant Bears at Avon Stallions', gameId: g.id, takenOn: gameDay, count: 6, photographer: 'League media team' });
    const view = (await Ph.gameAlbum(lg.id, g.id))!;
    expect(album.cover?.id).toBe(view.photos[0].id);
    expect(view.photos.every(p => p.width === 1800 && p.height === 1200 && p.thumbKey && p.caption)).toBe(true);
    expect(view.photos[2].tags.map(t => t.playerId).sort()).toEqual([scorer.id, helper.id].sort());
    expect(view.photos[4].caption).toBe('Final score: Brant Bears 0, Avon Stallions 1.');
    expect(await stored(view.photos[0].key)).not.toBeNull();
    expect((await Ph.playerPhotos(lg.id, scorer.id)).total).toBe(1);

    const crew = await db.select().from(S.staff).where(eq(S.staff.leagueId, lg.id)).orderBy(S.staff.teamId, S.staff.sortOrder);
    expect(crew.map(c => [c.teamId, c.role, !!c.bio])).toEqual([[h.id, 'Head coach', true], [h.id, 'Assistant coach', false], [v.id, 'Head coach', true], [v.id, 'Assistant coach', false]]);
    expect(crew.every(c => !c.email && !c.phone)).toBe(true);

    // again: nothing more
    expect(await seedDemoSite(lg.id)).toEqual({ pages: 0, links: 0, bios: 0, photos: 0 });
    expect(await db.select().from(S.sitePages).where(and(eq(S.sitePages.leagueId, lg.id), isNull(S.sitePages.teamId)))).toHaveLength(3);
    expect(await db.select().from(S.photos).where(eq(S.photos.leagueId, lg.id))).toHaveLength(6);
    expect(await db.select().from(S.staff).where(eq(S.staff.leagueId, lg.id))).toHaveLength(4);
    // nothing the demo wrote is in the change history (no one made it)
    expect(await db.select().from(S.auditLog).where(eq(S.auditLog.leagueId, lg.id))).toHaveLength(0);
  });
});

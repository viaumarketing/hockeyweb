// A league's images: every upload from the office (library, logo, story, sponsor) is stored in the
// bucket under leagues/<id>/<folder>/<hash>.<ext> and listed in the media library.
import 'server-only';
import { and, desc, eq, ilike, isNotNull, or } from 'drizzle-orm';
import { db, type Executor } from '@/db';
import { leagues, mediaFiles, news, players, sponsors, teams } from '@/db/schema';
import { saveImage, type SavedFile } from '@/lib/storage';

export type MediaSource = 'library' | 'logo' | 'news' | 'sponsor';
export type MediaRow = typeof mediaFiles.$inferSelect;

const FOLDER: Record<MediaSource, string> = { library: 'media', logo: 'logos', news: 'news', sponsor: 'sponsors' };

/** Images the library takes at once: a server action's body is limited to 12 MB. */
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

/**
 * Store an uploaded image for a league and list it in its media library. Null when no file was
 * chosen; throws UploadError for anything that isn't an image or is too big.
 */
export async function storeImage(
  leagueId: number, userId: number | null, file: FormDataEntryValue | null, source: MediaSource, ex: Executor = db,
): Promise<SavedFile | null> {
  if (!file || typeof file === 'string' || file.size === 0) return null;
  const saved = await saveImage(file, `leagues/${leagueId}/${FOLDER[source]}`, MAX_IMAGE_BYTES);
  if (!saved) return null;
  const name = (file instanceof File && file.name ? file.name : `${source}-image`).slice(0, 200);
  await ex.insert(mediaFiles).values({
    leagueId, key: saved.key, name, contentType: saved.contentType, size: saved.size, source, uploadedBy: userId,
  }).onConflictDoNothing();
  return saved;
}

export async function listMedia(leagueId: number, opts: { source?: MediaSource | null; q?: string | null } = {}): Promise<MediaRow[]> {
  const where = [eq(mediaFiles.leagueId, leagueId)];
  if (opts.source) where.push(eq(mediaFiles.source, opts.source));
  if (opts.q) {
    const like = `%${opts.q.replace(/[%_\\]/g, m => `\\${m}`)}%`;
    where.push(or(ilike(mediaFiles.name, like), ilike(mediaFiles.alt, like))!);
  }
  return db.select().from(mediaFiles).where(and(...where)).orderBy(desc(mediaFiles.createdAt), desc(mediaFiles.id)).limit(500);
}

/**
 * Where each of a league's images is used: "League logo", "Team logo: Ironwood Miners",
 * "Story: Opening night"... An image in use is not deleted.
 */
export async function mediaUsage(leagueId: number): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const add = (key: string | null, what: string) => {
    if (!key) return;
    const list = out.get(key);
    if (list) list.push(what);
    else out.set(key, [what]);
  };
  const [lg, ts, ns, ss, ps] = await Promise.all([
    db.select({ logoKey: leagues.logoKey }).from(leagues).where(eq(leagues.id, leagueId)),
    db.select({ key: teams.logoKey, city: teams.city, name: teams.name }).from(teams)
      .where(and(eq(teams.leagueId, leagueId), isNotNull(teams.logoKey))),
    db.select({ key: news.imageKey, title: news.title, body: news.body }).from(news).where(eq(news.leagueId, leagueId)),
    db.select({ key: sponsors.logoKey, name: sponsors.name }).from(sponsors)
      .where(and(eq(sponsors.leagueId, leagueId), isNotNull(sponsors.logoKey))),
    db.select({ key: players.photoKey, first: players.firstName, last: players.lastName }).from(players)
      .where(and(eq(players.leagueId, leagueId), isNotNull(players.photoKey))),
  ]);
  for (const l of lg) add(l.logoKey, 'League logo');
  for (const t of ts) add(t.key, `Team logo: ${t.city} ${t.name}`);
  for (const s of ss) add(s.key, `Sponsor: ${s.name}`);
  for (const p of ps) add(p.key, `Player photo: ${p.first} ${p.last}`);
  for (const n of ns) {
    add(n.key, `Story picture: ${n.title}`);
    // pictures placed in a story's text
    for (const m of String(n.body || '').matchAll(/\/media\/([A-Za-z0-9/_.-]+)/g)) add(m[1], `In the story: ${n.title}`);
  }
  for (const [k, v] of out) out.set(k, [...new Set(v)]);
  return out;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

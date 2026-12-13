// News in the office: free addresses (slugs) for stories, and the job that makes a scheduled story
// appear on the site at its time.
import 'server-only';
import { and, eq, like, ne, or } from 'drizzle-orm';
import { db } from '@/db';
import { news } from '@/db/schema';
import { enqueue } from '@/lib/jobs';
import { slugify } from '@/lib/text';
import { freeSlug } from './news-status';

export type NewsRow = typeof news.$inferSelect;

/** A story address that no other story of the league uses. */
export async function uniqueNewsSlug(leagueId: number, wanted: string, exceptId?: number | null): Promise<string> {
  const base = slugify(wanted, 80);
  const rows = await db.select({ slug: news.slug }).from(news).where(and(
    eq(news.leagueId, leagueId), or(eq(news.slug, base), like(news.slug, `${base}-%`)), exceptId ? ne(news.id, exceptId) : undefined,
  ));
  return freeSlug(base, rows.map(r => r.slug));
}

/** The site shows a scheduled story at its time: the cache is cleared then (src/server/tasks/people.ts). */
export async function scheduleGoLive(leagueId: number, newsId: number, at: Date): Promise<void> {
  const delaySec = Math.ceil((at.getTime() - Date.now()) / 1000) + 2;
  if (delaySec <= 0) return;
  try {
    await enqueue('people.news-live', { leagueId, newsId, at: at.toISOString() }, { delaySec, singletonKey: `news-live:${newsId}:${at.getTime()}` });
  } catch (err) {
    // the story is saved; the five-minute check (people.news-due) still shows it at its time
    console.warn(`[news] couldn't queue the go-live of story ${newsId}:`, (err as Error).message);
  }
}

'use server';
// News: write, schedule, publish and delete stories. Admins and editors work on every story;
// team managers on their own teams' stories.
import { and, eq } from 'drizzle-orm';
import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { db } from '@/db';
import { mediaFiles, news, teams } from '@/db/schema';
import { canEditNews, managedTeamIds } from '@/lib/auth/permissions';
import { invalidateLeague } from '@/lib/cache';
import { zonedToUtc } from '@/lib/dates';
import { f, parseForm, withFlash, type FormState } from '@/lib/forms';
import { UploadError } from '@/lib/storage';
import { audited, editsAllNews, idOf, newsOffice } from '@/lib/people/context';
import { multiline, refuse } from '@/lib/people/forms';
import { storeImage } from '@/lib/people/media';
import { scheduleGoLive, uniqueNewsSlug } from '@/lib/people/news';
import { decidePublish, newsState } from '@/lib/people/news-status';
import { storyPublished } from '@/lib/social/hooks';

const storySchema = z.object({
  title: f.required('A headline', 160),
  slug: f.optional(80),
  summary: f.optional(400).transform(multiline),
  body: f.optional(100_000).transform(multiline),
  author: f.optional(80),
  teamId: f.optInt(1),
  featured: f.bool(),
  publish: z.enum(['draft', 'now', 'schedule'], { message: 'Choose when it goes out' }),
  scheduleDay: f.optDay(),
  scheduleTime: f.time(),
  removeImage: f.bool(),
  libraryKey: f.optional(300),
});

export async function saveStory(slug: string, storyId: number | null, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await newsOffice(slug);
  const leagueId = o.league.id;
  const id = storyId ? idOf(storyId) : null;
  const [existing] = id ? await db.select().from(news).where(and(eq(news.id, id), eq(news.leagueId, leagueId))).limit(1) : [];
  if (id && !existing) return refuse(fd, 'This story was deleted.');
  if (existing && !canEditNews(o.viewer, leagueId, existing.teamId)) return refuse(fd, 'Only the league office and editors can change this story.');

  const p = parseForm(storySchema, fd);
  if (!p.ok) return p.state;
  const d = p.data;
  const all = editsAllNews(o.viewer, leagueId);

  // the team the story belongs to: a team manager writes for their own teams only
  let teamId = d.teamId;
  if (teamId) {
    const [t] = await db.select({ id: teams.id }).from(teams).where(and(eq(teams.id, teamId), eq(teams.leagueId, leagueId))).limit(1);
    if (!t) return refuse(fd, 'Pick one of the league’s teams.', 'teamId');
  }
  if (!all) {
    const mine = managedTeamIds(o.viewer, leagueId);
    if (!teamId && mine.length === 1) teamId = mine[0];
    if (!teamId || !mine.includes(teamId)) return refuse(fd, 'Pick your team: team managers write their own team’s stories.', 'teamId');
  }

  const when = d.publish === 'schedule' && d.scheduleDay ? zonedToUtc(d.scheduleDay, d.scheduleTime || '09:00', o.league.timezone) : null;
  const pub = decidePublish(d.publish, existing ?? null, when);
  if ('error' in pub) return refuse(fd, pub.error, pub.field);

  const wanted = d.slug || (existing && !d.slug ? existing.slug : d.title);
  const newSlug = existing && wanted === existing.slug ? existing.slug : await uniqueNewsSlug(leagueId, wanted, id);

  // the picture: a new upload, one from the library, none, or the one it had
  let imageKey: string | null | undefined;
  if (d.libraryKey) {
    const [m] = await db.select({ key: mediaFiles.key }).from(mediaFiles).where(and(eq(mediaFiles.leagueId, leagueId), eq(mediaFiles.key, d.libraryKey))).limit(1);
    if (!m) return refuse(fd, 'That picture is no longer in the media library.', 'image');
    imageKey = m.key;
  } else if (d.removeImage) imageKey = null;

  let saved: { id: number; slug: string };
  try {
    saved = await audited(o, existing ? `news/${existing.id}` : 'news', async tx => {
      const upload = await storeImage(leagueId, o.viewer.id, fd.get('image'), 'news', tx);
      if (upload) imageKey = upload.key;
      const values = {
        title: d.title, slug: newSlug, summary: d.summary, body: d.body,
        author: d.author,
        teamId, featured: all ? d.featured : existing?.featured ?? false,
        status: pub.status, publishedAt: pub.publishedAt,
        ...(imageKey !== undefined ? { imageKey } : {}),
      };
      if (existing) {
        const [row] = await tx.update(news).set(values).where(and(eq(news.id, existing.id), eq(news.leagueId, leagueId))).returning({ id: news.id, slug: news.slug });
        return row;
      }
      const [row] = await tx.insert(news).values({ ...values, leagueId, kind: 'story', createdBy: o.viewer.id }).returning({ id: news.id, slug: news.slug });
      return row;
    });
  } catch (e) {
    if (e instanceof UploadError) return refuse(fd, e.message, 'image');
    if ((e as { code?: string })?.code === '23505') return refuse(fd, 'Another story took that address a moment ago. Save again.', 'slug');
    throw e;
  }

  invalidateLeague(leagueId);
  const state = newsState({ status: pub.status, publishedAt: pub.publishedAt });
  if (state === 'scheduled' && pub.publishedAt) await scheduleGoLive(leagueId, saved.id, pub.publishedAt);
  // the league's social media accounts post it when it's live (src/lib/social)
  if (state === 'published' || state === 'scheduled') await storyPublished(saved.id, state === 'scheduled' ? pub.publishedAt : null);
  const message = state === 'draft' ? 'Saved as a draft: only the office sees it.'
    : state === 'scheduled' ? 'Scheduled: it goes live on the site at its time.'
      : existing && newsState(existing) === 'published' ? 'Saved: the site shows the changes now.' : 'Published: it’s on the site now.';
  if (!existing) redirect(withFlash(`${o.base}/news/${saved.id}`, { ok: message }));
  refresh();
  return { ok: true, message };
}

export async function deleteStory(slug: string, storyId: number): Promise<void> {
  const o = await newsOffice(slug);
  const id = idOf(storyId);
  const [n] = id ? await db.select({ id: news.id, title: news.title, teamId: news.teamId }).from(news).where(and(eq(news.id, id), eq(news.leagueId, o.league.id))).limit(1) : [];
  if (!n) redirect(withFlash(`${o.base}/news`, { err: 'That story was already deleted.' }));
  if (!canEditNews(o.viewer, o.league.id, n.teamId)) redirect(withFlash(`${o.base}/news/${n.id}`, { err: 'Only the league office and editors can delete this story.' }));
  await audited(o, `news/${n.id}`, tx => tx.delete(news).where(and(eq(news.id, n.id), eq(news.leagueId, o.league.id))));
  invalidateLeague(o.league.id);
  redirect(withFlash(`${o.base}/news`, { ok: `Deleted “${n.title}”.` }));
}

/** Pin or unpin a story from the list (admins and editors). */
export async function togglePinned(slug: string, storyId: number): Promise<void> {
  const o = await newsOffice(slug);
  const back = `${o.base}/news`;
  if (!editsAllNews(o.viewer, o.league.id)) redirect(withFlash(back, { err: 'Only the league office and editors pin stories.' }));
  const id = idOf(storyId);
  const [n] = id ? await db.select({ id: news.id, featured: news.featured, title: news.title }).from(news).where(and(eq(news.id, id), eq(news.leagueId, o.league.id))).limit(1) : [];
  if (!n) redirect(withFlash(back, { err: 'That story was deleted.' }));
  await audited(o, `news/${n.id}`, tx => tx.update(news).set({ featured: !n.featured }).where(eq(news.id, n.id)));
  invalidateLeague(o.league.id);
  redirect(withFlash(back, { ok: n.featured ? `Unpinned “${n.title}”.` : `Pinned “${n.title}” to the top of the news.` }));
}

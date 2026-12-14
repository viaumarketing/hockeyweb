// What other modules call when something worth posting happens: a story published (the office's
// news), a recap published (src/lib/scoring/recap), the players of the week approved (the office's
// awards). Each only queues a job (src/server/tasks/social.ts) and never throws: posting must never
// get in the way of the save that started it. A game going final is heard as a game event there.
import 'server-only';
import { enqueue } from '@/lib/jobs';

async function later(name: string, data: object, key: string, delaySec = 0): Promise<void> {
  try {
    await enqueue(name, data, { delaySec, singletonKey: key });
  } catch (err) {
    console.warn(`[social] couldn’t queue ${name}:`, (err as Error).message);
  }
}

/** A story was published, or scheduled to go live at `at`: posted when it's live. */
export async function storyPublished(newsId: number, at?: Date | null): Promise<void> {
  const delaySec = at ? Math.max(0, Math.ceil((at.getTime() - Date.now()) / 1000) + 5) : 0;
  await later('social.story', { newsId }, `social-story:${newsId}:${delaySec ? at!.getTime() : 'now'}`, delaySec);
}

/** A game's recap was published. */
export async function recapPublished(gameId: number): Promise<void> {
  await later('social.recap', { gameId }, `social-recap:${gameId}`);
}

/** The office approved the players of a week or month. */
export async function starsApproved(leagueId: number, period: string, start: string): Promise<void> {
  await later('social.stars', { leagueId, period, start }, `social-stars:${leagueId}:${period}:${start}`);
}

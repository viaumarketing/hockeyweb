// Where a story stands (draft, scheduled, published) and what saving it with a publish choice
// does. A story is published with a publish time; a time still to come means it is scheduled.
// Pure functions, shared by the office pages and the tests.

export type NewsState = 'draft' | 'scheduled' | 'published';
export type PublishChoice = 'draft' | 'now' | 'schedule';

export interface NewsTiming {
  status: string;
  publishedAt: Date | null;
}

export function newsState(n: NewsTiming, now: Date = new Date()): NewsState {
  if (n.status !== 'published' || !n.publishedAt) return 'draft';
  return n.publishedAt.getTime() > now.getTime() ? 'scheduled' : 'published';
}

/** The choice the editor starts on for a story. */
export function currentChoice(n: NewsTiming | null, now: Date = new Date()): PublishChoice {
  if (!n) return 'draft';
  const s = newsState(n, now);
  return s === 'draft' ? 'draft' : s === 'scheduled' ? 'schedule' : 'now';
}

/**
 * The status and publish time a save gives. Publishing a story that is already out keeps its
 * original time, so a correction doesn't move it to the top of the news.
 */
export function decidePublish(
  choice: PublishChoice, current: NewsTiming | null, scheduledAt: Date | null, now: Date = new Date(),
): { status: 'draft' | 'published'; publishedAt: Date | null } | { error: string; field: string } {
  if (choice === 'draft') return { status: 'draft', publishedAt: null };
  if (choice === 'now') {
    const out = current && newsState(current, now) === 'published' ? current.publishedAt : now;
    return { status: 'published', publishedAt: out };
  }
  if (!scheduledAt || Number.isNaN(scheduledAt.getTime())) return { error: 'Pick the day and time it goes live.', field: 'scheduleDay' };
  if (scheduledAt.getTime() <= now.getTime() + 60_000) return { error: 'Pick a time still to come, or publish it now.', field: 'scheduleTime' };
  if (scheduledAt.getTime() > now.getTime() + 366 * 86_400_000) return { error: 'Schedule it within the next year.', field: 'scheduleDay' };
  return { status: 'published', publishedAt: scheduledAt };
}

/** "season-preview", "season-preview-2", ... the first not in `taken`. */
export function freeSlug(base: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  if (!used.has(base)) return base;
  for (let i = 2; i < 1000; i++) {
    const s = `${base.slice(0, 76)}-${i}`;
    if (!used.has(s)) return s;
  }
  return `${base.slice(0, 60)}-${Date.now().toString(36)}`;
}

// Watch time. While a video plays, the player reports every 30 seconds (and when the page is
// left). Each report adds at most a minute, and never more than the time since the last report,
// so a view can't be inflated by sending more often. Watch time per league drives the revenue
// share of packages that cover several leagues (the commerce module's reports).
import 'server-only';
import { sql } from 'drizzle-orm';
import { db } from '@/db';

/** Most seconds one report can add. */
export const PING_MAX_SEC = 60;
/** Most seconds one view can reach. */
export const VIEW_MAX_SEC = 6 * 3600;
/** Leeway for reports that arrive a little early. */
export const PING_SLACK_SEC = 5;
/** Most seconds a view's first report can add: the player reports 30 seconds after it starts. */
export const FIRST_PING_MAX_SEC = 30 + PING_SLACK_SEC;
/** A view id, made by the player (random, url-safe). */
export const VIEW_ID_RE = /^[A-Za-z0-9_-]{16,64}$/;

/** Seconds a report is credited with: what it claims, capped by the limit and the time since the last one. */
export function creditFor(claimedSec: number, lastPingAt: number | null, now = Date.now()): number {
  const claimed = Math.max(0, Math.min(PING_MAX_SEC, Math.floor(Number(claimedSec) || 0)));
  if (lastPingAt == null) return claimed;
  const since = Math.max(0, (now - lastPingAt) / 1000);
  return Math.max(0, Math.min(claimed, Math.floor(since + PING_SLACK_SEC)));
}

export interface PingInput {
  viewId: string;
  userId: number | null;
  leagueId: number;
  gameId: number;
  kind: 'live' | 'replay';
  /** the purchase the viewer watches with, for the revenue share */
  purchaseId: number | null;
  /** seconds watched since the last report */
  claimed: number;
}

/**
 * Add a report to its view (or start the view). Returns the view's seconds, or null when the
 * view id belongs to another person, game or kind.
 */
export async function recordPing(p: PingInput): Promise<number | null> {
  const cap = creditFor(p.claimed, null);
  const opening = Math.min(cap, FIRST_PING_MAX_SEC);
  const res = await db.execute<{ seconds: number }>(sql`
    insert into video_views (id, user_id, league_id, game_id, purchase_id, kind, seconds, started_at, last_ping_at)
    values (${p.viewId}, ${p.userId}, ${p.leagueId}, ${p.gameId}, ${p.purchaseId}, ${p.kind}, ${opening}, now(), now())
    on conflict (id) do update set
      seconds = least(${VIEW_MAX_SEC}, video_views.seconds + least(
        ${cap},
        greatest(0, floor(extract(epoch from (now() - video_views.last_ping_at)) + ${PING_SLACK_SEC}))::int
      )),
      last_ping_at = now(),
      purchase_id = coalesce(video_views.purchase_id, excluded.purchase_id)
    where video_views.user_id is not distinct from excluded.user_id
      and video_views.game_id is not distinct from excluded.game_id
      and video_views.kind = excluded.kind
    returning seconds`);
  const row = res.rows[0];
  return row ? Number(row.seconds) : null;
}

/** Whether a view has reported before (a report for an unknown id starts a new view). */
export async function viewExists(viewId: string): Promise<boolean> {
  const res = await db.execute(sql`select 1 from video_views where id = ${viewId} limit 1`);
  return res.rows.length > 0;
}

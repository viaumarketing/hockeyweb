// Small extras of the public game page: whether the result is official (and how it became so),
// and when each team pulled its goalie.
import 'server-only';
import { and, eq } from 'drizzle-orm';
import { db } from '@/db';
import { gameSignoffs } from '@/db/schema';
import type { GameDetail, GameRow } from '@/lib/hockey/queries';

export interface Official { at: Date; byReferee: boolean }

/** A final game the league made official: signed by the referee, or approved by the office. */
export async function gameOfficial(g: Pick<GameRow, 'id' | 'status' | 'officialAt'>): Promise<Official | null> {
  if (g.status !== 'final' || !g.officialAt) return null;
  const [ref] = await db.select({ side: gameSignoffs.side }).from(gameSignoffs)
    .where(and(eq(gameSignoffs.gameId, g.id), eq(gameSignoffs.side, 'referee'))).limit(1);
  return { at: g.officialAt, byReferee: !!ref };
}

export interface PulledGoalie { teamId: number; period: string; pulled: string; back: string | null }

/** Each time a team emptied its net, and when its goalie came back (pure, from the box score). */
export function pulledGoalies(d: Pick<GameDetail, 'goalieChanges'>): PulledGoalie[] {
  const out: PulledGoalie[] = [];
  const open = new Map<number, PulledGoalie>();
  for (const c of d.goalieChanges) {
    if (!c.player) {
      if (open.has(c.teamId)) continue;
      const p = { teamId: c.teamId, period: c.periodLabel, pulled: c.time, back: null };
      open.set(c.teamId, p);
      out.push(p);
    } else {
      const p = open.get(c.teamId);
      if (p) {
        p.back = p.period === c.periodLabel ? c.time : `${c.periodLabel} ${c.time}`;
        open.delete(c.teamId);
      }
    }
  }
  return out;
}

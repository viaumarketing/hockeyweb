// Demo data for the scoring module, added after the core demo (src/server/demo/seed.ts) in the
// same transaction. Keep it deterministic: use ctx.random, not Math.random.
//
// The demo leagues are marked settings.demo, so the demo simulator (src/lib/scoring/demo.ts) plays
// their games live: it continues today's live games and starts the others at puck drop. Leagues
// that haven't chosen how recaps go out publish them at once, so a finished demo game has its story.
import { inArray, sql } from 'drizzle-orm';
import { leagues } from '@/db/schema';
import type { DemoLeagueContext } from '../context';

export async function seed(ctx: DemoLeagueContext): Promise<void> {
  if (!ctx.leagueIds.length) return;
  await ctx.tx.update(leagues)
    .set({
      settings: sql`${leagues.settings} || jsonb_build_object('demo', true)
        || case when ${leagues.settings} ? 'recaps' then '{}'::jsonb else '{"recaps": {"mode": "publish", "writer": "template"}}'::jsonb end`,
    })
    .where(inArray(leagues.id, ctx.leagueIds));
}

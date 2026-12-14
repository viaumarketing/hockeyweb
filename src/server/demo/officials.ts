// Officials' pay and availability for a demo league: the league's fees (referee $75, linesman $50,
// $25 more in the playoffs, in Canadian dollars), a few days some officials can't work (now, soon,
// later, and one already over), a little mileage on some crews, and the older games paid, so the
// Pay and Availability tabs and My officiating have something to show. Runs after the league's
// officials and crews are in (outside the seed's transaction). Safe to run again: each part is
// skipped when the league already has it.
import { and, asc, eq, isNotNull } from 'drizzle-orm';
import { db } from '@/db';
import { gameOfficials, games, leagues, officialBlackouts, officials } from '@/db/schema';
import type { LeagueSettings } from '@/db/schema/types';
import { invalidateLeague } from '@/lib/cache';
import { addDays, todayIn } from '@/lib/dates';
import { resolveSettings } from '@/lib/hockey/settings';
import { officiatingOf, payRows } from '@/lib/office/officials';
import { payReport, unpaidLines } from '@/lib/people/official-pay';

const FEES: NonNullable<LeagueSettings['officiating']> = {
  currency: 'cad',
  fees: { referee: { regular: 7500, playoff: 10000 }, linesman: { regular: 5000, playoff: 7500 } },
};

/** What was added: fees set, periods away, crews with expenses, assignments marked paid. */
export async function seedDemoOfficiating(leagueId: number, now: Date | number = Date.now()) {
  const done = { fees: false, away: 0, expenses: 0, paid: 0 };
  const [league] = await db.select({ id: leagues.id, timezone: leagues.timezone, settings: leagues.settings }).from(leagues).where(eq(leagues.id, leagueId)).limit(1);
  if (!league) return done;
  const today = todayIn(league.timezone, now);

  // the league's fees
  let settings = league.settings ?? {};
  if (!settings.officiating?.fees || !Object.keys(settings.officiating.fees).length) {
    settings = { ...settings, officiating: FEES };
    await db.update(leagues).set({ settings }).where(eq(leagues.id, league.id));
    done.fees = true;
  }

  // days some officials can't work, marked by the league office
  const crew = await db.select({ id: officials.id }).from(officials)
    .where(and(eq(officials.leagueId, league.id), eq(officials.active, true))).orderBy(asc(officials.id));
  const [anyAway] = await db.select({ id: officialBlackouts.id }).from(officialBlackouts).where(eq(officialBlackouts.leagueId, league.id)).limit(1);
  if (!anyAway && crew.length >= 4) {
    const plan = [
      { who: crew[1], startsOn: addDays(today, 1), endsOn: addDays(today, 4), note: 'Family trip' },
      { who: crew[2], startsOn: addDays(today, 9), endsOn: addDays(today, 9), note: 'Work shift' },
      { who: crew[3], startsOn: addDays(today, 18), endsOn: addDays(today, 25), note: 'Holidays' },
      { who: crew[0], startsOn: addDays(today, -30), endsOn: addDays(today, -27), note: 'Tournament out of town' },
    ];
    await db.insert(officialBlackouts).values(plan.map(p => ({ leagueId: league.id, officialId: p.who.id, startsOn: p.startsOn, endsOn: p.endsOn, note: p.note })));
    done.away = plan.length;
  }

  const officiating = officiatingOf({ settings, rules: resolveSettings(settings) });
  const rows = await payRows(league.id, addDays(today, -90), today);

  // mileage on a few crews (only if no crew has expenses yet)
  const [anyExpenses] = await db.select({ id: gameOfficials.gameId }).from(gameOfficials).innerJoin(games, eq(games.id, gameOfficials.gameId))
    .where(and(eq(games.leagueId, league.id), isNotNull(gameOfficials.expenses))).limit(1);
  if (!anyExpenses) {
    const some = rows.filter((r, i) => !r.paidAt && i % 5 === 2);
    for (const r of some) {
      await db.update(gameOfficials).set({ expenses: 1850 }).where(and(eq(gameOfficials.gameId, r.gameId), eq(gameOfficials.officialId, r.officialId)));
      r.expenses = 1850;
    }
    done.expenses = some.length;
  }

  // the games of more than a week ago are paid (only if nothing was paid yet), at the fee of the day
  const [anyPaid] = await db.select({ id: gameOfficials.gameId }).from(gameOfficials).innerJoin(games, eq(games.id, gameOfficials.gameId))
    .where(and(eq(games.leagueId, league.id), isNotNull(gameOfficials.paidAt))).limit(1);
  if (!anyPaid) {
    const older = rows.filter(r => r.date <= addDays(today, -8));
    const lines = unpaidLines(payReport(older, officiating, today));
    const paidAt = new Date(new Date(now).getTime() - 3 * 86_400_000);
    for (const l of lines) {
      await db.update(gameOfficials).set({ paidAt, fee: l.row.fee ?? l.pay.fee })
        .where(and(eq(gameOfficials.gameId, l.row.gameId), eq(gameOfficials.officialId, l.row.officialId)));
    }
    done.paid = lines.length;
  }

  invalidateLeague(league.id);
  return done;
}

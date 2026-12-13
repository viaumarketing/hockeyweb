// Demo data for the office module, added after the core demo (src/server/demo/seed.ts) in the
// same transaction. Keep it deterministic: use ctx.random, not Math.random.
// Each league gets its referees and linesmen; the first league's recent and next few games get
// crews, so the officials pages, the crews board and the dashboard have something to show.
import { and, asc, eq, gte, lte, ne } from 'drizzle-orm';
import { gameOfficials, games, leagues, officials } from '@/db/schema';
import { addDays, todayIn } from '@/lib/dates';
import { suggestCrews } from '@/lib/office/crews';
import type { DemoLeagueContext } from '../context';

const FIRST = ['Alex', 'Jordan', 'Sam', 'Chris', 'Taylor', 'Morgan', 'Casey', 'Jamie', 'Riley', 'Devon', 'Pat', 'Robin', 'Drew', 'Avery'];
const LAST = ['Tremblay', 'MacLeod', 'Novak', 'Bergeron', 'Lindqvist', 'Okafor', 'Murphy', 'Gagnon', 'Petrov', 'Sato', 'Brennan', 'Haddad', 'Kowalski', 'Doucet'];
const LEVELS = ['Level 2', 'Level 3', 'Level 3', 'Level 4'];

export async function seed(ctx: DemoLeagueContext): Promise<void> {
  const pick = <T>(list: T[]) => list[Math.floor(ctx.random() * list.length)];
  for (const [i, leagueId] of ctx.leagueIds.entries()) {
    const used = new Set<string>();
    const rows = Array.from({ length: i === 0 ? 10 : 6 }, (_, n) => {
      let first = pick(FIRST);
      let last = pick(LAST);
      while (used.has(`${first} ${last}`)) {
        first = pick(FIRST);
        last = pick(LAST);
      }
      used.add(`${first} ${last}`);
      const role = n % 2 === 0 ? 'referee' : 'linesman';
      return {
        leagueId, firstName: first, lastName: last, role, number: String(10 + n * 3 + Math.floor(ctx.random() * 3)),
        email: `${first}.${last}@officials.example.com`.toLowerCase(), level: pick(LEVELS), active: n !== 9,
      };
    });
    const offs = await ctx.tx.insert(officials).values(rows).returning({ id: officials.id, role: officials.role, active: officials.active });
    if (i !== 0) continue;

    // crews for the first league: the last two weeks' games and the next three days
    const [league] = await ctx.tx.select({ timezone: leagues.timezone }).from(leagues).where(eq(leagues.id, leagueId)).limit(1);
    const today = todayIn(league?.timezone || 'America/Toronto');
    const list = await ctx.tx.select({ id: games.id, date: games.date, time: games.time, homeTeamId: games.homeTeamId, awayTeamId: games.awayTeamId })
      .from(games)
      .where(and(eq(games.leagueId, leagueId), gte(games.date, addDays(today, -14)), lte(games.date, addDays(today, 3)), ne(games.status, 'cancelled')))
      .orderBy(asc(games.date), asc(games.time), asc(games.id));
    const crews = suggestCrews(list.map(g => ({ ...g, time: g.time ? g.time.slice(0, 5) : null })), offs, []);
    // leave a few places of the coming games open, for the dashboard's "crews to complete"
    const keep = crews.filter(a => {
      const g = list.find(x => x.id === a.gameId)!;
      return g.date <= today || a.role === 'referee' || ctx.random() < 0.5;
    });
    if (keep.length) await ctx.tx.insert(gameOfficials).values(keep);
  }
}

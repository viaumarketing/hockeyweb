// The demo simulator on the server. Every few seconds each game of a demo league (settings.demo)
// takes its next step (simulator.ts): live games play on, scheduled ones start at puck drop. Every
// change goes through runCommand, the console's own path, so the site, the game centre, alerts and
// recaps see a demo game exactly as they see a real one. One runner at a time across instances
// (a PostgreSQL advisory lock); the job in src/server/tasks/scoring.ts starts it every minute.
import { and, asc, eq, gt, lte, or, sql } from 'drizzle-orm';
import { db, pool } from '@/db';
import { gameOfficials, games, leagues, officials, staff } from '@/db/schema';
import { loadContext, loadSheet, runCommand } from './server';
import { simulateStep, START_WINDOW_MS, type SimOptions, type SimPerson } from './simulator';

/** pg advisory lock key: one simulator at a time */
const LOCK_KEY = 730_194_711;

export interface DemoGame {
  id: number;
  /** game seconds per real second (settings.demoSpeed, 1 to 60) */
  speed: number;
}

/** Live games of the demo leagues, and their scheduled games whose puck drop has come. */
export async function demoGames(now = Date.now()): Promise<DemoGame[]> {
  const rows = await db.select({ id: games.id, speed: sql<string | null>`${leagues.settings} ->> 'demoSpeed'` })
    .from(games).innerJoin(leagues, eq(leagues.id, games.leagueId))
    .where(and(
      sql`(${leagues.settings} ->> 'demo') = 'true'`,
      or(
        eq(games.status, 'live'),
        and(eq(games.status, 'scheduled'), lte(games.startsAt, new Date(now)), gt(games.startsAt, new Date(now - START_WINDOW_MS))),
      ),
    ))
    .orderBy(asc(games.id));
  return rows.map(r => ({ id: r.id, speed: Math.max(1, Math.min(60, Number(r.speed) || 1)) }));
}

/** Who signs a demo game sheet: its referee, and a coach of each team (nobody without a referee). */
async function signers(g: { id: number; homeTeamId: number; awayTeamId: number }): Promise<SimOptions['signers']> {
  const crew = await db.select({ first: officials.firstName, last: officials.lastName, role: gameOfficials.role })
    .from(gameOfficials).innerJoin(officials, eq(officials.id, gameOfficials.officialId))
    .where(eq(gameOfficials.gameId, g.id)).orderBy(asc(gameOfficials.slot));
  const ref = crew.find(c => c.role === 'referee');
  if (!ref) return {};
  const coach = async (teamId: number): Promise<SimPerson | null> => {
    const [s] = await db.select({ name: staff.name, role: staff.role }).from(staff).where(eq(staff.teamId, teamId))
      .orderBy(sql`(lower(${staff.role}) = 'head coach') desc`, asc(staff.sortOrder), asc(staff.id)).limit(1);
    return s ? { name: s.name, title: s.role } : null;
  };
  return { referee: { name: `${ref.first} ${ref.last}`, title: 'Referee' }, away: await coach(g.awayTeamId), home: await coach(g.homeTeamId) };
}

/** One step of one demo game. Returns how many commands were saved. */
export async function stepDemoGame(gameId: number, o: { tickSec: number; speed?: number; now?: number; random?: () => number }): Promise<number> {
  const loaded = await loadSheet(db, gameId);
  if (!loaded) return 0;
  const { row, sheet } = loaded;
  const ctx = await loadContext(db, row, sheet);
  const now = o.now ?? Date.now();
  const commands = simulateStep(sheet, ctx.rules, ctx.roster, {
    now,
    random: o.random ?? Math.random,
    tickSec: o.tickSec,
    speed: o.speed ?? 1,
    changedAt: row.updatedAt.getTime(),
    startsAt: row.startsAt ? row.startsAt.getTime() : null,
    // the signatures only matter at the end
    signers: (row.period ?? 0) >= ctx.rules.regulation ? await signers(row) : undefined,
  });
  let saved = 0;
  for (const [i, command] of commands.entries()) {
    try {
      const out = await runCommand({ gameId, requestId: `sim-${gameId}-${now.toString(36)}-${i}`, command, viewer: null, now: o.now ?? Date.now() });
      if (!out.repeat) saved++;
    } catch (err) {
      // the rest of this step depended on it: the next step starts again from the saved sheet
      console.error(`[simulator] game ${gameId}: ${command.type} refused: ${(err as Error).message}`);
      break;
    }
  }
  return saved;
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, Math.max(0, ms)));

/**
 * Step every demo game every tickMs for forMs (the job runs this each minute). Another instance
 * already running it: nothing happens here.
 */
export async function runDemoSimulator(o: { forMs?: number; tickMs?: number } = {}): Promise<void> {
  const forMs = o.forMs ?? 55_000;
  const tickMs = o.tickMs ?? 5_000;
  const client = await pool.connect();
  try {
    const { rows } = await client.query<{ ok: boolean }>('select pg_try_advisory_lock($1) as ok', [LOCK_KEY]);
    if (!rows[0]?.ok) return;
    try {
      const until = Date.now() + forMs;
      let last = Date.now() - tickMs;
      for (;;) {
        const started = Date.now();
        const tickSec = Math.max(1, Math.min(30, (started - last) / 1000));
        last = started;
        for (const g of await demoGames(started)) {
          await stepDemoGame(g.id, { tickSec, speed: g.speed }).catch(err => console.error(`[simulator] game ${g.id}:`, (err as Error).message));
        }
        if (Date.now() + tickMs > until) break;
        await sleep(tickMs - (Date.now() - started));
      }
    } finally {
      await client.query('select pg_advisory_unlock($1)', [LOCK_KEY]).catch(() => {});
    }
  } finally {
    client.release();
  }
}

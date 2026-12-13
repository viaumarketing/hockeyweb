// The demo simulator on the server. Every few seconds each game of a demo league (settings.demo)
// takes its next step (simulator.ts): live games play on, scheduled ones start at puck drop. A
// demo game left behind (its puck drop long past while nobody ran the simulator, a live game from
// the day before) is played out to a final at once, so the demo never looks stale. Every change
// goes through runCommand, the console's own path, so the site, the game centre, alerts and recaps
// see a demo game exactly as they see a real one. One runner at a time across instances (a
// PostgreSQL advisory lock); the job in src/server/tasks/scoring.ts starts it every minute.
import { and, asc, desc, eq, lte, or, sql } from 'drizzle-orm';
import { db, pool } from '@/db';
import { gameOfficials, games, leagues, officials, staff } from '@/db/schema';
import { loadContext, loadSheet, runCommand } from './server';
import { simulateStep, START_WINDOW_MS, type SimOptions, type SimPerson } from './simulator';

/** pg advisory lock key: one simulator at a time */
const LOCK_KEY = 730_194_711;

/** a live demo game older than this (from its puck drop or its last change) is played out at once */
export const STALE_LIVE_MS = 4 * 3_600_000;
/** demo games played out at once in one step of the runner */
const CATCH_UP_PER_TICK = 2;

export interface DemoGame {
  id: number;
  /** game seconds per real second (settings.demoSpeed, 1 to 60) */
  speed: number;
  /** left behind: played out to a final at once */
  catchUp: boolean;
}

/**
 * Live games of the demo leagues, and their scheduled games whose puck drop has come; the ones
 * left behind (the newest first) after the rest.
 */
export async function demoGames(now = Date.now()): Promise<DemoGame[]> {
  const rows = await db.select({
    id: games.id, status: games.status, startsAt: games.startsAt, updatedAt: games.updatedAt,
    speed: sql<string | null>`${leagues.settings} ->> 'demoSpeed'`,
  })
    .from(games).innerJoin(leagues, eq(leagues.id, games.leagueId))
    .where(and(
      sql`(${leagues.settings} ->> 'demo') = 'true'`,
      or(eq(games.status, 'live'), and(eq(games.status, 'scheduled'), lte(games.startsAt, new Date(now)))),
    ))
    .orderBy(desc(games.startsAt), asc(games.id));
  const list = rows.map(r => {
    const since = Math.max(r.startsAt?.getTime() ?? 0, r.updatedAt.getTime());
    const catchUp = r.status === 'scheduled'
      ? now - (r.startsAt?.getTime() ?? now) > START_WINDOW_MS
      : now - (r.startsAt?.getTime() ?? since) > STALE_LIVE_MS && now - since > STALE_LIVE_MS / 4;
    return { id: r.id, speed: Math.max(1, Math.min(60, Number(r.speed) || 1)), catchUp };
  });
  return [...list.filter(g => !g.catchUp).sort((a, b) => a.id - b.id), ...list.filter(g => g.catchUp)];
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

export interface StepOptions {
  /** real seconds since the last step */
  tickSec: number;
  speed?: number;
  /** the time of the step (ms); default now */
  now?: number;
  random?: () => number;
  /** a game left behind: started whatever its puck drop, whole periods at a time, no breaks, quiet */
  catchUp?: boolean;
  /** told apart from other steps at the same time (the request ids) */
  tag?: string;
}

/** One step of one demo game: how many commands were saved, and the game's status after it. */
export async function stepDemoGame(gameId: number, o: StepOptions): Promise<{ saved: number; status: string | null }> {
  const loaded = await loadSheet(db, gameId);
  if (!loaded) return { saved: 0, status: null };
  const { row, sheet } = loaded;
  const ctx = await loadContext(db, row, sheet);
  const now = o.now ?? Date.now();
  const commands = simulateStep(sheet, ctx.rules, ctx.roster, {
    now,
    random: o.random ?? Math.random,
    tickSec: o.tickSec,
    speed: o.speed ?? 1,
    // a game played out has no breaks (its times are not the saved ones)
    changedAt: o.catchUp ? 0 : row.updatedAt.getTime(),
    startsAt: row.startsAt ? row.startsAt.getTime() : null,
    force: o.catchUp,
    intermissionMs: o.catchUp ? 0 : undefined,
    // the signatures only matter at the end
    signers: (row.period ?? 0) >= ctx.rules.regulation ? await signers(row) : undefined,
  });
  let saved = 0;
  let status: string | null = row.status;
  for (const [i, command] of commands.entries()) {
    try {
      const out = await runCommand({ gameId, requestId: `sim-${gameId}-${now.toString(36)}${o.tag ? `-${o.tag}` : ''}-${i}`, command, viewer: null, now, quiet: o.catchUp });
      if (!out.repeat) saved++;
      status = out.sheet.game.status;
    } catch (err) {
      // the rest of this step depended on it: the next step starts again from the saved sheet
      console.error(`[simulator] game ${gameId}: ${command.type} refused: ${(err as Error).message}`);
      break;
    }
  }
  return { saved, status };
}

/**
 * A demo game left behind, played to its final now: whole periods at a time, through the same
 * commands. Its times run from its puck drop (or its last change), never past now. Only its final
 * is announced as a game event. Returns whether it is final.
 */
export async function playOutDemoGame(gameId: number, o: { now?: number; random?: () => number } = {}): Promise<boolean> {
  const [g] = await db.select({ startsAt: games.startsAt, updatedAt: games.updatedAt, status: games.status }).from(games).where(eq(games.id, gameId)).limit(1);
  if (!g) return false;
  const end = o.now ?? Date.now();
  let at = Math.min(end, Math.max(g.startsAt?.getTime() ?? 0, g.updatedAt.getTime()));
  let idle = 0;
  for (let i = 0; i < 120; i++) {
    const { saved, status } = await stepDemoGame(gameId, { tickSec: 30, speed: 60, now: at, random: o.random, catchUp: true, tag: `p${i}` });
    if (status === 'final') return true;
    if (status !== 'live' && status !== 'scheduled') return false;
    idle = saved ? 0 : idle + 1;
    if (idle >= 3) {
      console.error(`[simulator] game ${gameId}: could not be played out`);
      return false;
    }
    at = Math.min(end, at + 30_000);
  }
  return false;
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
        const list = await demoGames(started);
        for (const g of list.filter(x => !x.catchUp)) {
          await stepDemoGame(g.id, { tickSec, speed: g.speed }).catch(err => console.error(`[simulator] game ${g.id}:`, (err as Error).message));
        }
        for (const g of list.filter(x => x.catchUp).slice(0, CATCH_UP_PER_TICK)) {
          await playOutDemoGame(g.id).catch(err => console.error(`[simulator] game ${g.id}:`, (err as Error).message));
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

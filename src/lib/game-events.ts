// Things that happen in a game, for the modules that act on them: alerts to followers, recaps,
// discipline review, video matching. The scoring console (and the office, when it edits a game)
// reports each change after it is saved, with emitGameEvent; a job then hands it to every
// listener, so a slow listener never holds up the scorekeeper. Listeners register when their
// module loads (src/server/tasks/*, imported by src/server/jobs.ts).
import { defineJob, enqueue } from '@/lib/jobs';

export type GameEventKind =
  | 'start' // the game went live
  | 'goal'
  | 'penalty'
  | 'period_end'
  | 'final' // the game was made final (or made final again after a correction)
  | 'unfinal' // a final game was reopened
  | 'edit' // anything else the scorekeeper or office changed
  | 'scheduled' // created, or its date, time or place changed
  | 'postponed'
  | 'cancelled';

export interface GameEvent {
  kind: GameEventKind;
  gameId: number;
  leagueId: number;
  /** the game_events row, for a goal or a penalty */
  eventId?: number | null;
  /** who did it (users.id), when a person did */
  actorId?: number | null;
  /** when it happened (ISO) */
  at: string;
}

type Listener = (e: GameEvent) => Promise<void> | void;
const g = globalThis as unknown as { __hwGameListeners?: Map<string, Listener> };
const listeners: Map<string, Listener> = g.__hwGameListeners ?? (g.__hwGameListeners = new Map());

/** Run fn for every game event. The name keeps a module reloaded in development from adding itself twice. */
export function onGameEvent(name: string, fn: Listener): void {
  listeners.set(name, fn);
}

/** Report a change to a game, after the transaction that made it has committed. */
export async function emitGameEvent(e: Omit<GameEvent, 'at'> & { at?: string }): Promise<void> {
  await enqueue('game.event', { ...e, at: e.at || new Date().toISOString() });
}

defineJob<GameEvent>({
  name: 'game.event',
  // a listener that needs retries queues a job of its own
  retryLimit: 0,
  concurrency: 4,
  async run(e) {
    for (const [name, fn] of listeners) {
      try {
        await fn(e);
      } catch (err) {
        console.error(`[game.event] ${name} failed for game ${e.gameId} (${e.kind}):`, (err as Error).message);
      }
    }
  },
});

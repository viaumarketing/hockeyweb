// Writes made by a person in the league office run inside withActor(): one transaction that tells
// the database who is saving, so the audit triggers (drizzle/0002_audit.sql) record the change
// history with their name, role and the page they saved from.
import { sql } from 'drizzle-orm';
import { db, type Tx } from './index';

export interface Actor {
  userId: number;
  name: string;
  /** their role where the change is made: platform-admin, admin, scorekeeper, team... */
  role: string;
  leagueId?: number | null;
  /** where the change was made: "office: games/12", "console", "import", "api" */
  via?: string;
  ip?: string | null;
}

/** Run fn in one transaction, with the change history recording `actor` as the author. */
export async function withActor<T>(actor: Actor, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(async tx => {
    await tx.execute(sql`select
      set_config('hw.actor_id', ${String(actor.userId)}, true),
      set_config('hw.actor_name', ${actor.name || ''}, true),
      set_config('hw.actor_role', ${actor.role || ''}, true),
      set_config('hw.via', ${actor.via || ''}, true),
      set_config('hw.ip', ${actor.ip || ''}, true),
      set_config('hw.league_id', ${actor.leagueId ? String(actor.leagueId) : ''}, true)`);
    return fn(tx);
  });
}

/** A transaction with no author: changes the platform makes by itself are not in the history. */
export async function inTx<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(fn);
}

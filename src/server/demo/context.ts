// What the core demo hands each module's demo data (src/server/demo/modules/*).
import type { Tx } from '@/db';

export interface DemoContext {
  tx: Tx;
  /** the demo leagues, in order: gljhl, pswl, coastal-u15 */
  leagueIds: number[];
  users: {
    ownerId: number;
    /** admin of the first two leagues */
    leagueAdminId: number;
    /** scorekeeper of the first league */
    scorekeeperId: number;
    /** news editor of the first league */
    editorId: number;
    /** manager of the first league's first team */
    coachId: number;
    /** follows teams; has an All-Access subscription */
    fanId: number;
  };
  /** seeded random numbers in [0, 1) */
  random: () => number;
}

/** What a module's demo data needs when it has no demo accounts (a public demo league). */
export type DemoLeagueContext = Pick<DemoContext, 'tx' | 'leagueIds' | 'random'>;

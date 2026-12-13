// A small game for the scoring tests: two teams, their rosters, a league's penalties.
import { CommandSchema } from '@/lib/scoring/commands';
import { applyCommand } from '@/lib/scoring/reducer';
import { periodLengths } from '@/lib/scoring/time';
import type { ReduceContext, RosterPlayer, Sheet, SheetGame, SheetRules } from '@/lib/scoring/types';

export const H = 10;
export const A = 20;

export const rules: SheetRules = {
  regulation: 3,
  periodLengths: periodLengths(3, 20, 5, 20, 'regular'),
  shootout: true,
  classes: [
    { id: 1, name: 'Minor', minutes: 2, powerPlay: true, review: false, active: true },
    { id: 2, name: 'Double minor', minutes: 4, powerPlay: true, review: false, active: true },
    { id: 3, name: 'Major', minutes: 5, powerPlay: true, review: false, active: true },
    { id: 4, name: 'Misconduct', minutes: 10, powerPlay: false, review: false, active: true },
    { id: 5, name: 'Game misconduct', minutes: 20, powerPlay: false, review: true, active: true },
  ],
  types: [
    { name: 'Tripping', classId: 1, active: true },
    { name: 'Hooking', classId: 1, active: true },
    { name: 'Fighting', classId: 3, active: true },
    { name: 'Misconduct', classId: 4, active: true },
  ],
  stats: { inputs: ['shots', 'toiSeconds'], plusMinus: true },
  // a fighting major comes with a game misconduct; any major with a misconduct when it's checking from behind
  links: [
    { infraction: 'Fighting', classId: 3, addClassId: 5, addInfraction: null },
    { infraction: 'Checking from Behind', classId: null, addClassId: 4, addInfraction: 'Misconduct' },
  ],
};

const p = (playerId: number, teamId: number, number: string, position: string, extra: Partial<RosterPlayer> = {}): RosterPlayer => ({
  playerId, teamId, firstName: `First${playerId}`, lastName: `Last${playerId}`, number, position, status: 'active', letter: null, suspended: false, ...extra,
});

/** Home: 101-112 skaters (#1-#12), goalies 130 (#30) and 131 (#31), 140 injured, 141 suspended. Away: 201-212, goalie 230. */
export function roster(): RosterPlayer[] {
  const out: RosterPlayer[] = [];
  for (let i = 1; i <= 12; i++) out.push(p(100 + i, H, String(i), i <= 8 ? 'F' : 'D'));
  out.push(p(130, H, '30', 'G'), p(131, H, '31', 'G'));
  out.push(p(140, H, '40', 'F', { status: 'injured' }), p(141, H, '41', 'F', { suspended: true }));
  for (let i = 1; i <= 12; i++) out.push(p(200 + i, A, String(i), i <= 8 ? 'F' : 'D'));
  out.push(p(230, A, '30', 'G'));
  return out;
}

export function sheet(game: Partial<SheetGame> = {}): Sheet {
  return {
    game: {
      id: 1, leagueId: 1, seasonId: 1, gameType: 'regular', status: 'scheduled', period: 0, intermission: false, clockMode: 'run',
      clockRemainingMs: null, clockRunning: false, clockStartedAt: null, homeTeamId: H, awayTeamId: A, homeScore: 0, awayScore: 0,
      finalType: null, soWinnerTeamId: null, attendance: null, notes: null, officials: null, star1Id: null, star2Id: null, star3Id: null, officialAt: null,
      version: 0, ...game,
    },
    events: [], onIce: [], shots: [], lineup: [], pstats: [], shootout: [], signoffs: [],
  };
}

// temporary ids stay unique across contexts, as the console's do across its queue
let tmp = 0;

export function context(now = 1_000_000, over: Partial<ReduceContext> = {}): ReduceContext {
  return { rules, roster: roster(), defaultStarters: { [H]: 131, [A]: 230 }, now, newId: () => --tmp, ...over };
}

/** Run commands one after another (each checked by the command schema first). */
export function play(s: Sheet, cmds: unknown[], ctx: ReduceContext = context()): Sheet {
  let cur = s;
  for (const c of cmds) cur = applyCommand(cur, CommandSchema.parse(c), ctx).sheet;
  return cur;
}

/** A game started and in its first period. */
export function liveGame(ctx: ReduceContext = context()): Sheet {
  return play(sheet(), [{ type: 'game.start' }], ctx);
}

// Career milestones and big nights for the league site: every final game of the league, oldest
// first, run through the detector (hockey/milestones.ts) with running career totals. Only for
// leagues that say the site has every game (settings.historyComplete): otherwise a "first career
// goal" could be anything but. Game pages, recaps, player pages and the record book read it.
import 'server-only';
import { cached, scopes } from '@/lib/cache';
import { mmss, periodLabel } from '@/lib/hockey/format';
import { collapse, detect, milestoneLabel, type Milestone, type MilestoneGame, type MilestoneType, type TotalsMap } from '@/lib/hockey/milestones';
import { leaguePlayers, leagueTeams, seasonData, type GameDetail, type PlayerLite, type TeamRow } from '@/lib/hockey/queries';
import { listSeasons, type League } from '@/lib/leagues';

const TYPES: MilestoneType[] = ['regular', 'playoff'];

/** The league has every game on the site, so career milestones mean something. */
export const milestonesOn = (league: Pick<League, 'settings'>) => league.settings?.historyComplete === true;

interface GameRef { id: number; date: string; time: string | null; key: string }
const orderKey = (g: { id: number; date: string; time: string | null }) => `${g.date}|${g.time ?? ''}|${String(g.id).padStart(10, '0')}`;

interface Pass {
  /** every final game in the order played, with what the detector needs */
  timeline: Array<{ g: GameRef; input: MilestoneGame }>;
  byGame: Map<number, Milestone[]>;
  games: Map<number, GameRef>;
  tot: TotalsMap;
}

function pass(league: League, type: MilestoneType): Promise<Pass> {
  return cached(`site:milestones:${league.id}:${type}`, [scopes.results(league.id), scopes.league(league.id)], async () => {
    const [seasons, people] = await Promise.all([listSeasons(league.id), leaguePlayers(league.id)]);
    const timeline: Pass['timeline'] = [];
    for (const s of seasons) {
      const sd = await seasonData(league, s.id, type);
      for (const row of sd.games) {
        const an = sd.analyses.get(row.id);
        if (!an) continue;
        // the rows are whole games: the puck-drop time orders a day's games
        const g = { id: row.id, date: row.date, time: (row as { time?: string | null }).time ?? null };
        timeline.push({
          g: { ...g, key: orderKey(g) },
          input: {
            status: 'final',
            goals: an.goals.map(x => ({ id: x.id, teamId: x.teamId, period: x.period, elapsed: x.elapsed, playerId: x.playerId, assist1Id: x.assist1Id, assist2Id: x.assist2Id })),
            goalies: an.goalies,
            lineup: (sd.luBy.get(g.id) || []).map(l => ({ playerId: l.playerId, teamId: l.teamId })),
            penalties: (sd.evBy.get(g.id) || []).filter(e => e.type === 'penalty').map(e => ({ playerId: e.playerId, teamId: e.teamId })),
          },
        });
      }
    }
    timeline.sort((a, b) => (a.g.key < b.g.key ? -1 : a.g.key > b.g.key ? 1 : 0));
    const isGoalie = (pid: number) => people.get(pid)?.position === 'G';
    const tot: TotalsMap = new Map();
    const byGame = new Map<number, Milestone[]>();
    for (const x of timeline) {
      const list = detect(x.input, tot, type, () => true, isGoalie);
      if (list.length) byGame.set(x.g.id, list);
    }
    return { timeline, byGame, games: new Map(timeline.map(x => [x.g.id, x.g])), tot };
  });
}

export interface ShownMilestone extends Milestone {
  type: MilestoneType;
  label: string;
  gameId: number;
  date: string;
  player: PlayerLite;
  team: TeamRow | null;
  /** "2nd 12:34" (empty for the game itself) */
  time: string;
}

async function decorate(league: League, list: Milestone[], g: { id: number; date: string }, type: MilestoneType): Promise<ShownMilestone[]> {
  const [people, teams] = await Promise.all([leaguePlayers(league.id), leagueTeams(league.id)]);
  const reg = league.rules.periods.count;
  return list.flatMap(m => {
    const player = people.get(m.playerId);
    if (!player) return [];
    return [{
      ...m, type, label: milestoneLabel(m, type), gameId: g.id, date: g.date, player, team: teams.get(m.teamId) ?? null,
      time: m.period ? `${periodLabel(m.period, reg)} ${mmss(m.elapsed)}` : '',
    }];
  });
}

/** What a live game's detector input is, from its box score. */
function liveInput(d: GameDetail): MilestoneGame {
  return {
    status: d.game.status,
    goals: d.goals.map(x => ({ id: x.id, teamId: x.teamId, period: x.period, elapsed: x.elapsed, playerId: x.playerId, assist1Id: x.assist1Id, assist2Id: x.assist2Id })),
    goalies: d.goalies.map(r => ({ playerId: r.playerId, teamId: r.teamId, toi: r.toi, decision: r.decision, so: r.so })),
    lineup: Object.entries(d.lineups).flatMap(([tid, rows]) => rows.map(r => ({ playerId: r.id, teamId: Number(tid) }))),
    penalties: d.penalties.map(p => ({ playerId: p.playerId, teamId: p.teamId })),
  };
}

/**
 * A game's milestones in the order they happened, each big night once at its biggest. A live game
 * counts from the final games before it (its box score `d` is needed then). None for an exhibition,
 * a game not started, or a league without its whole history.
 */
export async function gameMilestones(league: League, d: GameDetail): Promise<ShownMilestone[]> {
  const g = d.game;
  const type = g.gameType as MilestoneType;
  if (!milestonesOn(league) || !TYPES.includes(type) || (g.status !== 'live' && g.status !== 'final')) return [];
  const p = await pass(league, type);
  let list = p.byGame.get(g.id);
  if (!list) {
    if (g.status === 'final' && p.games.has(g.id)) return [];
    const key = orderKey(g);
    const tot: TotalsMap = new Map();
    const people = await leaguePlayers(league.id);
    const isGoalie = (pid: number) => people.get(pid)?.position === 'G';
    for (const x of p.timeline) {
      if (x.g.key >= key) break;
      detect(x.input, tot, type, () => false, isGoalie);
    }
    list = detect(liveInput(d), tot, type, () => true, isGoalie);
  }
  return decorate(league, collapse(list), g, type);
}

/** The milestones of the final games, newest first: at most n, of one player when given. */
async function every(league: League, playerId: number | null, n: number): Promise<ShownMilestone[]> {
  if (!milestonesOn(league)) return [];
  const found: Array<{ g: GameRef; type: MilestoneType; list: Milestone[] }> = [];
  for (const type of TYPES) {
    const p = await pass(league, type);
    for (const [gid, list] of p.byGame) {
      const mine = playerId ? list.filter(m => m.playerId === playerId) : list;
      const g = p.games.get(gid);
      if (mine.length && g) found.push({ g, type, list: collapse(mine) });
    }
  }
  found.sort((a, b) => (a.g.key < b.g.key ? 1 : -1));
  const out: ShownMilestone[] = [];
  for (const x of found) {
    for (const m of (await decorate(league, x.list, x.g, x.type)).reverse()) {
      out.push(m);
      if (out.length >= n) return out;
    }
  }
  return out;
}

export const latestMilestones = (league: League, n = 8) => every(league, null, n);
export const playerMilestones = (league: League, playerId: number, n = 10) => every(league, playerId, n);

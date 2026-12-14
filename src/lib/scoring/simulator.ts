// The demo simulator's step: what a scorekeeper would do next in a demo game, as console commands.
// Starts the game at puck drop, runs the clock, records shots (with where they came from, missed
// and blocked ones too, when the league records shot locations), penalties and goals (power plays
// and empty nets included), pulls a goalie late in a close game, plays intermissions, overtime and
// shootouts, types in each player's numbers, then makes the game final with three stars and the
// signed game sheet. Pure and seeded (the random numbers are given), so it is tested like the
// reducer; the job (demo.ts) sends every command through the same code as the console, so live
// pages change exactly as in a real game.
import { demoCounts } from '@/lib/hockey/demo-counts';
import type { Command } from './commands';
import { linkedExtras, shootoutTally } from './reducer';
import { demoSpot } from './spots';
import { currentGoalie, lastRealGoalie, suggestStrength } from './strength';
import { periodLen, remainingMs } from './time';
import type { RosterPlayer, Sheet, SheetEvent, SheetRules, Strength } from './types';

export interface SimPerson {
  name: string;
  title?: string | null;
}

export interface SimOptions {
  /** the time of this step (ms) */
  now: number;
  /** seeded random numbers in [0, 1) */
  random: () => number;
  /** real seconds since the last step */
  tickSec: number;
  /** game seconds per real second: 1 plays in real time */
  speed?: number;
  /** when the game last changed (ms): an intermission lasts intermissionMs from then */
  changedAt: number;
  /** an intermission, shortened for the demo (real time; default 90 s) */
  intermissionMs?: number;
  /** puck drop (ms), for a game not started yet */
  startsAt?: number | null;
  /** start the game whatever its puck drop (a demo game left behind is played out at once) */
  force?: boolean;
  /** who signs the game sheet at the end; nobody signs without a referee */
  signers?: { away?: SimPerson | null; home?: SimPerson | null; referee?: SimPerson | null };
}

const INFRACTIONS = ['Tripping', 'Hooking', 'Slashing', 'Interference', 'Holding', 'Roughing', 'High-Sticking', 'Cross-Checking', 'Boarding', 'Delay of Game'];
/** how late a puck drop the simulator still starts (ms) */
export const START_WINDOW_MS = 150 * 60_000;

interface Skater {
  playerId: number;
  position: string;
}

export function simulateStep(sheet: Sheet, rules: SheetRules, roster: RosterPlayer[], o: SimOptions): Command[] {
  const g = sheet.game;
  const r = o.random;
  const speed = Math.max(1, Math.min(60, o.speed ?? 1));
  const pick = <T>(list: T[]): T => list[Math.floor(r() * list.length)];
  const weighted = <T>(list: T[], w: (x: T) => number): T => {
    const total = list.reduce((n, x) => n + w(x), 0);
    let left = r() * total;
    for (const x of list) {
      left -= w(x);
      if (left <= 0) return x;
    }
    return list[list.length - 1];
  };
  const pos = new Map(roster.map(p => [p.playerId, p.position]));
  const dressed = (teamId: number): Skater[] => {
    const rows = sheet.lineup.filter(l => l.teamId === teamId).map(l => ({ playerId: l.playerId, position: pos.get(l.playerId) ?? 'F' }));
    const list = rows.length ? rows : roster.filter(p => p.teamId === teamId && p.status === 'active' && !p.suspended);
    return list.map(p => ({ playerId: p.playerId, position: p.position }));
  };
  const skaters = (teamId: number) => dressed(teamId).filter(p => p.position !== 'G');
  const other = (teamId: number) => (teamId === g.homeTeamId ? g.awayTeamId : g.homeTeamId);
  const goals = (teamId: number, events: SheetEvent[] = sheet.events) => events.filter(e => e.type === 'goal' && e.teamId === teamId).length;

  // --- before puck drop ---
  if (g.status === 'scheduled') {
    const due = o.force || (o.startsAt != null && o.now >= o.startsAt && o.now - o.startsAt <= START_WINDOW_MS);
    return due ? [{ type: 'game.start', clockMode: 'run' }, { type: 'clock', action: 'start' }] : [];
  }
  if (g.status !== 'live') return [];
  if (g.clockMode === 'arena') return [{ type: 'meta', clockMode: 'run' }];
  if ((g.period || 0) < 1) return [{ type: 'clock', action: 'next-period' }];

  // the game is over: the result, three stars, a crowd and the signed game sheet
  const finish = (finalType: 'REG' | 'OT' | 'SO', events: SheetEvent[]): Command[] => {
    const out: Command[] = [];
    // what the scorekeeper types in before closing the sheet: the numbers the league keeps for each
    // player (shots were kept shot by shot)
    const inputs = rules.stats.inputs.filter(k => k !== 'shots');
    if (inputs.length) {
      const all = [g.awayTeamId, g.homeTeamId].flatMap(teamId => skaters(teamId).map(p => ({ ...p, teamId })));
      const gameSeconds = rules.periodLengths.slice(1, rules.regulation + 1).reduce((n, x) => n + x, 0);
      for (const [playerId, c] of demoCounts(all, r, { gameSeconds })) {
        out.push({ type: 'player.stats', playerId, ...Object.fromEntries(inputs.map(k => [k, c[k]])) } as Extract<Command, { type: 'player.stats' }>);
      }
    }
    let soWinner: number | null = null;
    if (finalType === 'SO') {
      const attempts: Sheet['shootout'] = [];
      for (let i = 0; i < 40 && !soWinner; i++) {
        for (const teamId of [g.awayTeamId, g.homeTeamId]) {
          const shooters = skaters(teamId);
          const shooter = shooters.length ? weighted(shooters, p => (p.position === 'D' ? 0.4 : 1)).playerId : null;
          const goalie = currentGoalie(sheet, other(teamId)) ?? lastRealGoalie(sheet, other(teamId));
          // a long shootout ends: the next shooter scores
          const scored = i >= 30 ? teamId === g.homeTeamId : r() < 0.33;
          attempts.push({ id: -(attempts.length + 1), teamId, round: i + 1, shooterId: shooter, goalieId: goalie ?? null, scored });
          out.push({ type: 'shootout.add', teamId, shooterId: shooter, goalieId: goalie ?? null, scored });
          soWinner = shootoutTally({ game: g, shootout: attempts }).winner;
          if (soWinner) break;
        }
      }
      out.push({ type: 'game.final', finalType: 'SO', soWinnerTeamId: soWinner });
    } else {
      out.push({ type: 'game.final', finalType });
    }

    // three stars: the game's scorers, and the winning goalie
    const homeGoals = goals(g.homeTeamId, events);
    const awayGoals = goals(g.awayTeamId, events);
    const winner = homeGoals > awayGoals ? g.homeTeamId : awayGoals > homeGoals ? g.awayTeamId : soWinner;
    const tally = new Map<number, { n: number; last: number }>();
    events.forEach((e, i) => {
      if (e.type !== 'goal' || !e.playerId) return;
      const t = tally.get(e.playerId) ?? { n: 0, last: 0 };
      tally.set(e.playerId, { n: t.n + 1, last: i });
    });
    const scorers = [...tally.entries()].sort((a, b) => b[1].n - a[1].n || b[1].last - a[1].last).map(([pid]) => pid);
    const goalie = winner ? currentGoalie(sheet, winner) ?? lastRealGoalie(sheet, winner) : null;
    const stars = [...new Set([...scorers.slice(0, 2), ...(goalie ? [goalie] : []), ...scorers.slice(2)])].slice(0, 3);
    out.push({
      type: 'meta', star1Id: stars[0] ?? null, star2Id: stars[1] ?? null, star3Id: stars[2] ?? null,
      attendance: 150 + Math.floor(r() * 850),
    });

    // the game sheet, signed at the bench: a coach of each team, then the referee
    const s = o.signers;
    if (s?.referee) {
      for (const side of ['away', 'home'] as const) {
        const p = s[side];
        if (p) out.push({ type: 'signoff', side, name: p.name, title: p.title ?? 'Head coach', signature: scribble(p.name, r) });
      }
      out.push({ type: 'signoff', side: 'referee', name: s.referee.name, title: s.referee.title ?? 'Referee', signature: scribble(s.referee.name, r) });
    }
    return out;
  };

  // --- between periods ---
  if (g.intermission) {
    if (o.now - o.changedAt < (o.intermissionMs ?? 90_000) / speed) return [];
    const tied = g.homeScore === g.awayScore;
    const out: Command[] = [];
    // an empty net is filled for the next period
    for (const teamId of [g.awayTeamId, g.homeTeamId]) {
      const back = lastRealGoalie(sheet, teamId);
      if (currentGoalie(sheet, teamId) === null && back) out.push({ type: 'goalie.set', teamId, period: g.period, elapsed: periodLen(rules, g.period), playerId: back });
    }
    if (g.period >= rules.regulation && !tied) return finish(g.period > rules.regulation ? 'OT' : 'REG', sheet.events);
    if (g.period > rules.regulation && g.gameType !== 'playoff') return finish(rules.shootout ? 'SO' : 'OT', sheet.events);
    return [...out, { type: 'clock', action: 'next-period' }, { type: 'clock', action: 'start' }];
  }

  // --- the clock ---
  const left = remainingMs(g, rules, o.now);
  if (!g.clockRunning) return [left > 0 ? { type: 'clock', action: 'start' } : { type: 'clock', action: 'end-period' }];
  if (left <= 0) return [{ type: 'clock', action: 'end-period' }];

  const out: Command[] = [];
  const step = o.tickSec * speed; // game seconds played since the last step
  let rem = left;
  if (speed > 1) {
    rem = Math.max(0, left - (step - o.tickSec) * 1000);
    out.push({ type: 'clock', action: 'set', remainingMs: Math.round(rem) });
  }
  const len = periodLen(rules, g.period);
  const elapsed = Math.max(0, Math.min(len, Math.floor(len - rem / 1000)));
  const pending: SheetEvent[] = [];
  const now = (): Pick<Sheet, 'events' | 'game'> => ({ game: g, events: [...sheet.events, ...pending] });
  const lateGame = g.period >= rules.regulation;

  // a goalie pulled for an extra attacker late in a close game, back once the score is tied
  for (const teamId of [g.awayTeamId, g.homeTeamId]) {
    const behind = goals(other(teamId)) - goals(teamId);
    const inNet = currentGoalie(sheet, teamId);
    if (inNet && g.period === rules.regulation && behind >= 1 && behind <= 2 && rem > 0 && rem <= 80_000 && r() < 0.6) {
      out.push({ type: 'goalie.set', teamId, period: g.period, elapsed, playerId: null });
      pending.push(fakeEvent('goalie', teamId, g.period, elapsed, null));
    } else if (inNet === null && behind <= 0) {
      const back = lastRealGoalie(sheet, teamId);
      if (back) {
        out.push({ type: 'goalie.set', teamId, period: g.period, elapsed, playerId: back });
        pending.push(fakeEvent('goalie', teamId, g.period, elapsed, back));
      }
    }
  }

  // the game time this step covers (no more than was left in the period), in slices of at most
  // 10 seconds: a fast demo covers minutes
  const covered = Math.max(1, Math.min(step, o.tickSec + left / 1000));
  const slices = Math.max(1, Math.ceil(covered / 10));
  const dt = covered / slices;
  const k = dt / 1200; // the part of a 20-minute period in a slice
  const from = elapsed - covered;
  for (let j = 0; j < slices; j++) {
    // a moment in the slice, so the times are not all on the ten seconds
    const at = Math.max(0, Math.min(elapsed, Math.floor(from + (j + r()) * dt)));
    for (const teamId of [g.homeTeamId, g.awayTeamId]) {
      const home = teamId === g.homeTeamId;
      const sk = skaters(teamId);
      if (!sk.length) continue;
      // a shot (forwards shoot more); where the league records where shots come from, its spot, and
      // now and then a shot that missed the net or was blocked
      if (r() < (28 / 3) * k * (home ? 1.06 : 0.96)) {
        const shooter = weighted(sk, p => (p.position === 'D' ? 0.55 : 1)).playerId;
        if (rules.shotMap) out.push(spotAdd(teamId, 'shot', at, shooter));
        else out.push({ type: 'shots.adjust', teamId, period: g.period, delta: 1, playerId: shooter });
      }
      if (rules.shotMap && r() < (28 / 3) * k * 0.65) {
        const kind = r() < 0.6 ? 'miss' : 'block';
        out.push(spotAdd(teamId, kind, at, weighted(sk, p => (p.position === 'D' ? (kind === 'block' ? 1.4 : 0.7) : 1)).playerId));
      }
      // a penalty: mostly minors from the league's own list
      if (r() < (4.5 / 3) * k) {
        const cmd = penalty(rules, teamId, g.period, at, pick(sk).playerId, r, pick);
        out.push(cmd);
        pending.push(fakeEvent('penalty', teamId, g.period, at, cmd.playerId ?? null, { infraction: cmd.infraction, pim: cmd.pim ?? 2, penaltyClassId: cmd.penaltyClassId ?? null }));
      }
      // a goal: likelier on a power play or into an empty net
      const guess = suggestStrength(now(), rules, teamId, g.period, at).strength;
      const theirs = suggestStrength(now(), rules, other(teamId), g.period, at).strength;
      const boost = guess === 'EN' ? 4 : guess === 'PP' ? 2.4 : guess === 'SH' ? 0.35 : theirs === 'EN' ? 1.5 : 1;
      if (r() < (2.8 / 3) * k * (home ? 1.08 : 0.94) * boost) {
        const goal = scoreGoal(teamId, guess, at);
        out.push(goal);
        pending.push(fakeEvent('goal', teamId, g.period, at, goal.playerId ?? null, { strength: guess }));
        // sudden death
        if (g.period > rules.regulation) {
          out.push(...finish('OT', [...sheet.events, ...pending]));
          return out;
        }
      }
    }
  }
  return out;

  function scoreGoal(teamId: number, strength: Strength, elapsed: number): Extract<Command, { type: 'goal.add' }> {
    const sk = skaters(teamId);
    const scorer = weighted(sk, p => (p.position === 'D' ? 1 : 2.6));
    const rest = sk.filter(p => p.playerId !== scorer.playerId);
    const a1 = rest.length && r() < 0.86 ? weighted(rest, p => (p.position === 'D' ? 1.4 : 2)) : null;
    const rest2 = rest.filter(p => !a1 || p.playerId !== a1.playerId);
    const a2 = a1 && rest2.length && r() < 0.68 ? weighted(rest2, p => (p.position === 'D' ? 1.5 : 1.7)) : null;
    const forCount = strength === 'SH' ? 4 : lateGame && currentGoalie(now(), teamId) === null ? 6 : 5;
    const againstCount = strength === 'PP' ? 4 : 5;
    return {
      type: 'goal.add', teamId, period: g.period, elapsed, strength,
      playerId: scorer.playerId, assist1Id: a1?.playerId ?? null, assist2Id: a2?.playerId ?? null,
      onIceFor: onIce(sk, [scorer.playerId, a1?.playerId, a2?.playerId], forCount),
      onIceAgainst: onIce(skaters(other(teamId)), [], againstCount),
      addShot: true, shooterShot: true,
      // where it was scored from (an empty net is scored from further out)
      ...(rules.shotMap ? { spot: demoSpot(strength === 'EN' ? 'shot' : 'goal', r) } : {}),
    };
  }

  // a shot's spot on the ice; the shooter only once the team's lineup is on the sheet (a spot's
  // shooter dresses)
  function spotAdd(teamId: number, kind: 'shot' | 'miss' | 'block', elapsed: number, shooter: number): Extract<Command, { type: 'spot.add' }> {
    const inLineup = sheet.lineup.some(l => l.teamId === teamId && l.playerId === shooter);
    return { type: 'spot.add', teamId, period: g.period, elapsed, ...demoSpot(kind, r), kind, playerId: inLineup ? shooter : null };
  }

  // skaters on the ice: the players in on the goal, two defencemen, then forwards
  function onIce(sk: Skater[], must: (number | null | undefined)[], n: number): number[] {
    const out = new Set(must.filter((x): x is number => !!x));
    const d = sk.filter(p => p.position === 'D');
    const f = sk.filter(p => p.position !== 'D');
    while (d.filter(p => out.has(p.playerId)).length < 2 && d.some(p => !out.has(p.playerId)) && out.size < n) out.add(pick(d.filter(p => !out.has(p.playerId))).playerId);
    while (out.size < n && f.some(p => !out.has(p.playerId))) out.add(pick(f.filter(p => !out.has(p.playerId))).playerId);
    while (out.size < n && sk.some(p => !out.has(p.playerId))) out.add(pick(sk.filter(p => !out.has(p.playerId))).playerId);
    return [...out].slice(0, 6);
  }
}

function penalty(
  rules: SheetRules, teamId: number, period: number, elapsed: number, playerId: number, r: () => number, pick: <T>(l: T[]) => T,
): Extract<Command, { type: 'penalty.add' }> {
  const classes = new Map(rules.classes.filter(c => c.active).map(c => [c.id, c]));
  const types = rules.types.filter(t => t.active && t.classId != null && classes.has(t.classId));
  const majors = types.filter(t => classes.get(t.classId!)!.minutes === 5);
  const minors = types.filter(t => classes.get(t.classId!)!.powerPlay && classes.get(t.classId!)!.minutes <= 2);
  const base = { type: 'penalty.add' as const, teamId, period, elapsed, playerId };
  // with the penalties the league connects to it (a fighting major's game misconduct), as a scorekeeper would keep them
  const more = (name: string, classId: number | null) => {
    const x = linkedExtras(rules, name, classId);
    return x.length ? { extras: x } : {};
  };
  if (majors.length && r() < 0.07) {
    const t = pick(majors);
    return { ...base, infraction: t.name, penaltyClassId: t.classId, pim: 5, ...more(t.name, t.classId) };
  }
  if (minors.length) {
    const t = pick(minors);
    return { ...base, infraction: t.name, penaltyClassId: t.classId, pim: classes.get(t.classId!)!.minutes, ...more(t.name, t.classId) };
  }
  return { ...base, infraction: pick(INFRACTIONS), pim: r() < 0.93 ? 2 : 5 };
}

// what this step adds, for the strength of a goal later in the same step
let fakeIds = 0;
function fakeEvent(type: SheetEvent['type'], teamId: number, period: number, elapsed: number, playerId: number | null, more: Partial<SheetEvent> = {}): SheetEvent {
  fakeIds = (fakeIds + 1) % 1_000_000;
  return {
    id: -1_000_000 - fakeIds, type, teamId, period, elapsed, playerId,
    assist1Id: null, assist2Id: null, strength: null, penaltyClassId: null, infraction: null, pim: null, servedById: null, linkedToId: null, note: null, ...more,
  };
}

/** A signature drawn by hand, more or less: a stroke through each letter of the name, then a flourish. */
export function scribble(name: string, random: () => number): string {
  const r = (a: number, b: number) => a + Math.floor(random() * (b - a + 1));
  const at = (v: number, max: number) => Math.max(0, Math.min(max, Math.round(v)));
  const letters = String(name || '').normalize('NFD').replace(/[^A-Za-z]/g, '').slice(0, 16) || 'X';
  let x = r(30, 60);
  const y = r(105, 125);
  const pts: [number, number][] = [[x, y]];
  for (const ch of letters) {
    const h = ch === ch.toUpperCase() ? r(55, 75) : r(22, 42);
    const w = r(16, 28);
    pts.push([x + w * 0.25, y - h], [x + w * 0.55, y - h * 0.45], [x + w * 0.4, y + r(2, 12)], [x + w, y - r(0, 10)]);
    x += w;
  }
  const line = (list: [number, number][]) => list.map(([a, b], i) => `${i ? 'L' : 'M'}${at(a, 600)} ${at(b, 200)}`).join('');
  return line(pts) + line([[r(30, 60), y + r(28, 38)], [Math.min(580, x + r(-20, 30)), y + r(18, 30)]]);
}

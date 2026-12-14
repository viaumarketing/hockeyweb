// The scoring rules: what each console command does to a game sheet, and what it may not do.
// Pure (no database, no clock of its own), so the console runs it to show a change the moment it
// is made, the server runs the very same code to save it (server.ts), and the tests run it freely.
import { TRACKED_INPUTS } from '@/lib/hockey/stat-catalog';
import { type Command, FINAL_OK, PREGAME_OK } from './commands';
import { dressedPlayers, limitBroken, limitRefusal } from './limits';
import { goalieAt } from './strength';
import { gameTime, MAX_PERIOD, ordinal, periodLabel, periodLen, remainingMs } from './time';
import {
  type ChangeKind, type Effect, type LineupRow, type PlayerStatRow, type ReduceContext, type RosterPlayer, type Sheet, type SheetEvent,
  type SheetRules, type ShotSpot, STRENGTHS, type Strength,
} from './types';

export const NO_SHOT_MAP = 'This league doesn’t record where shots come from. The league office can turn shot locations on under Rules, Player stats.';

export class CommandError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = 'CommandError';
    this.status = status;
  }
}

export interface ReduceResult {
  sheet: Sheet;
  effects: Effect[];
  change: ChangeKind;
  /** the id of the row the command made (an event, a shootout attempt or a shot's spot); negative until saved */
  createdId: number | null;
}

function fail(msg: string): never {
  throw new CommandError(msg);
}

// ---------------------------------------------------------------------------------------------
// Names, for messages and the console
// ---------------------------------------------------------------------------------------------

/** "#12 Gagné" (the number worn in this game when it is set). */
export function playerLabel(sheet: Pick<Sheet, 'lineup'>, roster: RosterPlayer[], playerId: number | null | undefined, long = false): string {
  if (!playerId) return '';
  const r = roster.find(x => x.playerId === playerId);
  const lu = sheet.lineup.find(x => x.playerId === playerId);
  const num = lu?.number ?? r?.number;
  const name = r ? (long ? `${r.firstName} ${r.lastName}` : r.lastName) : `Player ${playerId}`;
  return num ? `#${num} ${name}` : name;
}

/** A jersey number as typed: "#9" and " 9 " are 9; one to three digits ("00" is a number). */
export function cleanNumber(v: string | null | undefined): string | null {
  const s = String(v ?? '').trim().replace(/^#\s*/, '');
  if (!s) return null;
  if (!/^\d{1,3}$/.test(s)) fail('A jersey number is one to three digits');
  return s;
}

// ---------------------------------------------------------------------------------------------
// Shootouts and the end of the game
// ---------------------------------------------------------------------------------------------

export interface ShootoutTally {
  home: { goals: number; shots: number };
  away: { goals: number; shots: number };
  /** decided by the attempts so far */
  winner: number | null;
}

/** The shootout so far: best of `rounds`, then sudden death. */
export function shootoutTally(sheet: Pick<Sheet, 'game' | 'shootout'>, rounds = 3): ShootoutTally {
  const H = sheet.game.homeTeamId;
  const A = sheet.game.awayTeamId;
  const of = (tid: number) => {
    const list = sheet.shootout.filter(x => x.teamId === tid);
    return { goals: list.filter(x => x.scored).length, shots: list.length };
  };
  const h = of(H);
  const a = of(A);
  let winner: number | null = null;
  if (h.shots <= rounds && a.shots <= rounds) {
    if (h.goals > a.goals + (rounds - a.shots)) winner = H;
    else if (a.goals > h.goals + (rounds - h.shots)) winner = A;
  } else if (h.shots === a.shots && h.goals !== a.goals) {
    winner = h.goals > a.goals ? H : A;
  }
  return { home: h, away: a, winner };
}

/** How the game is likely to end now: in regulation, overtime or a shootout. */
export function suggestFinalType(sheet: Pick<Sheet, 'game' | 'events'>, rules: Pick<SheetRules, 'regulation' | 'shootout'>): 'REG' | 'OT' | 'SO' {
  const g = sheet.game;
  const h = sheet.events.filter(e => e.type === 'goal' && e.teamId === g.homeTeamId).length;
  const a = sheet.events.filter(e => e.type === 'goal' && e.teamId === g.awayTeamId).length;
  if ((g.period || 0) > rules.regulation) return h === a && rules.shootout ? 'SO' : 'OT';
  return 'REG';
}

// ---------------------------------------------------------------------------------------------
// The reducer
// ---------------------------------------------------------------------------------------------

export function applyCommand(input: Sheet, cmd: Command, ctx: ReduceContext): ReduceResult {
  const s: Sheet = structuredClone(input);
  // a copy a device kept from before shot locations has none
  const spots = (s.spots ??= []);
  const g = s.game;
  const H = g.homeTeamId;
  const A = g.awayTeamId;
  const { rules } = ctx;
  const effects: Effect[] = [];
  let change: ChangeKind = 'edit';
  let createdId: number | null = null;

  // ---- what the game's state allows ----
  if (g.status === 'cancelled') fail('This game was cancelled. The league office can put it back on the schedule.');
  if (g.status === 'final' && !FINAL_OK.includes(cmd.type)) fail('This game is final. Reopen it to change the game sheet.');
  if (g.status !== 'live' && g.status !== 'final' && !PREGAME_OK.includes(cmd.type)) fail('Start the game first.');

  // ---- helpers ----
  const team = (tid: number) => {
    if (tid !== H && tid !== A) fail('That team is not in this game');
    return tid;
  };
  const other = (tid: number) => (tid === H ? A : H);
  const name = (pid: number | null | undefined) => playerLabel(s, ctx.roster, pid);
  const rosterEntry = (tid: number, pid: number) => ctx.roster.find(r => r.teamId === tid && r.playerId === pid);
  const dressed = (tid: number, pid: number) => s.lineup.some(l => l.teamId === tid && l.playerId === pid);
  const onTeam = (tid: number, pid: number) => dressed(tid, pid) || !!rosterEntry(tid, pid);
  const needOnTeam = (tid: number, pid: number | null | undefined, what: string) => {
    if (pid && !onTeam(tid, pid)) fail(`${what} is not on that team`);
  };
  const len = (p: number) => periodLen(rules, p);
  const goalsOf = (tid: number) => s.events.filter(e => e.type === 'goal' && e.teamId === tid).length;
  const hasGoals = () => s.events.some(e => e.type === 'goal');

  const recomputeScore = () => {
    let h = goalsOf(H);
    let a = goalsOf(A);
    if (g.finalType === 'SO' && g.soWinnerTeamId) {
      if (g.soWinnerTeamId === H) h++;
      else if (g.soWinnerTeamId === A) a++;
    }
    g.homeScore = h;
    g.awayScore = a;
  };

  // the usual lineup: each team's active roster, without anyone serving a suspension
  const ensureLineups = () => {
    for (const tid of [H, A]) {
      if (s.lineup.some(l => l.teamId === tid)) continue;
      for (const r of ctx.roster) {
        if (r.teamId !== tid || r.status !== 'active' || r.suspended) continue;
        if (s.lineup.some(l => l.playerId === r.playerId)) continue; // never on both teams
        s.lineup.push({ teamId: tid, playerId: r.playerId, number: r.number, starter: false });
      }
    }
  };

  const starterFor = (tid: number): number | null => {
    const flagged = s.lineup.find(l => l.teamId === tid && l.starter);
    if (flagged) return flagged.playerId;
    const dflt = ctx.defaultStarters[tid];
    if (dflt && (dressed(tid, dflt) || !s.lineup.some(l => l.teamId === tid))) return dflt;
    const goalies = s.lineup
      .filter(l => l.teamId === tid && ctx.roster.find(r => r.playerId === l.playerId)?.position === 'G')
      .sort((x, y) => (Number.parseInt(x.number || '', 10) || 999) - (Number.parseInt(y.number || '', 10) || 999));
    return goalies[0]?.playerId ?? null;
  };

  const ensureStarters = () => {
    for (const tid of [H, A]) {
      if (s.events.some(e => e.type === 'goalie' && e.teamId === tid)) continue;
      const pid = starterFor(tid);
      if (!pid) continue;
      for (const l of s.lineup) if (l.teamId === tid) l.starter = l.playerId === pid;
      s.events.push(blankEvent(ctx.newId(), 'goalie', tid, 1, 0, { playerId: pid }));
    }
  };

  // an event made consistent and checked against the sheet
  const checkEvent = (e: SheetEvent, opts: { added: boolean }): SheetEvent => {
    team(e.teamId);
    if (!Number.isInteger(e.period) || e.period < 1 || e.period > MAX_PERIOD) fail('That period is not in this game');
    if (opts.added && g.status === 'live' && e.period > Math.max(1, g.period)) fail(`The game is in ${inPeriod(g.period, rules.regulation)}: it hasn't reached that period yet`);
    if (!Number.isInteger(e.elapsed) || e.elapsed < 0) fail('That time is not in the period');
    if (e.elapsed > len(e.period)) fail(`A period is ${Math.round(len(e.period) / 60)} minutes long`);
    const out: SheetEvent = { ...e, note: e.note ? String(e.note).trim().slice(0, 300) || null : null };
    if (e.type === 'goal') {
      if (!out.assist1Id && out.assist2Id) {
        out.assist1Id = out.assist2Id;
        out.assist2Id = null;
      }
      if (out.playerId && (out.playerId === out.assist1Id || out.playerId === out.assist2Id)) fail('The scorer cannot also get an assist');
      if (out.assist1Id && out.assist1Id === out.assist2Id) fail('The assists go to two different players');
      out.strength = out.strength && STRENGTHS.includes(out.strength) ? out.strength : 'EV';
      out.pim = null;
      out.infraction = null;
      out.penaltyClassId = null;
      out.servedById = null;
      out.linkedToId = null;
      needOnTeam(e.teamId, out.playerId, name(out.playerId) || 'The scorer');
      needOnTeam(e.teamId, out.assist1Id, name(out.assist1Id) || 'An assist');
      needOnTeam(e.teamId, out.assist2Id, name(out.assist2Id) || 'An assist');
    } else if (e.type === 'penalty') {
      Object.assign(out, resolvePenalty(rules, out));
      out.assist1Id = null;
      out.assist2Id = null;
      out.strength = null;
      if (out.servedById && out.servedById === out.playerId) out.servedById = null;
      needOnTeam(e.teamId, out.playerId, name(out.playerId) || 'That player');
      needOnTeam(e.teamId, out.servedById, name(out.servedById) || 'The player serving it');
    } else {
      out.assist1Id = null;
      out.assist2Id = null;
      out.strength = null;
      out.pim = null;
      out.infraction = null;
      out.penaltyClassId = null;
      out.servedById = null;
      out.linkedToId = null;
      if (e.type === 'timeout') out.playerId = null;
      needOnTeam(e.teamId, out.playerId, name(out.playerId) || 'That goalie');
    }
    return out;
  };

  // penalties that come with another (the league's connected penalties the scorekeeper kept ticked):
  // penalties of their own, to the same player at the same moment, linked to the one they came with
  const addLinked = (parent: SheetEvent, extras: { penaltyClassId: number; infraction: string }[] | undefined) => {
    for (const x of extras ?? []) {
      if (!rules.classes.some(c => c.id === x.penaltyClassId)) fail('That penalty length is no longer in the league’s rules. Reload the console.');
      s.events.push(checkEvent(blankEvent(ctx.newId(), 'penalty', parent.teamId, parent.period, parent.elapsed, {
        playerId: parent.playerId, infraction: x.infraction, penaltyClassId: x.penaltyClassId, linkedToId: parent.id,
      }), { added: true }));
    }
  };

  // skaters on the ice for a goal, for plus/minus: up to six a side, the scorer and assists included
  const setOnIce = (ev: SheetEvent, forIds?: number[], againstIds?: number[]) => {
    if (forIds === undefined && againstIds === undefined) return;
    const opp = other(ev.teamId);
    const fr = [...new Set(forIds ?? s.onIce.filter(o => o.eventId === ev.id && o.teamId === ev.teamId).map(o => o.playerId))];
    const ag = [...new Set(againstIds ?? s.onIce.filter(o => o.eventId === ev.id && o.teamId === opp).map(o => o.playerId))];
    if (fr.length) for (const pid of [ev.playerId, ev.assist1Id, ev.assist2Id]) if (pid && !fr.includes(pid)) fr.push(pid);
    if (fr.length > 6 || ag.length > 6) fail('At most six players are on the ice for a team');
    for (const pid of fr) needOnTeam(ev.teamId, pid, name(pid) || 'An on-ice player');
    for (const pid of ag) needOnTeam(opp, pid, name(pid) || 'An on-ice player');
    s.onIce = s.onIce.filter(o => o.eventId !== ev.id);
    for (const pid of fr) s.onIce.push({ eventId: ev.id, teamId: ev.teamId, playerId: pid });
    for (const pid of ag) s.onIce.push({ eventId: ev.id, teamId: opp, playerId: pid });
  };

  const bumpShots = (tid: number, period: number, delta: number) => {
    let r = s.shots.find(x => x.teamId === tid && x.period === period);
    if (!r) {
      r = { teamId: tid, period, shots: 0 };
      s.shots.push(r);
    }
    r.shots = Math.max(0, Math.min(200, r.shots + delta));
  };
  const bumpPlayerShots = (pid: number, tid: number, delta: number) => {
    let r = s.pstats.find(x => x.playerId === pid);
    if (!r) {
      r = blankStatRow(pid, tid);
      s.pstats.push(r);
    }
    r.teamId = tid;
    r.shots = Math.max(0, Math.min(60, (r.shots ?? 0) + delta));
  };

  const needPeriodPlayed = (p: number) => {
    if (g.status === 'live' && p > Math.max(1, g.period)) fail(`The game is in ${inPeriod(g.period, rules.regulation)}: it hasn't reached that period yet`);
  };

  // ---- roster limits on the players dressed (blocked only when the league says so) ----
  const block = rules.lineup?.limits.enforce === 'block' ? rules.lineup : null;
  // a team's lineup as the console shows it: saved, else the usual one
  const shownLineup = (tid: number): Pick<LineupRow, 'teamId' | 'playerId'>[] => {
    const saved = s.lineup.filter(l => l.teamId === tid);
    if (saved.length) return saved;
    return ctx.roster
      .filter(r => r.teamId === tid && r.status === 'active' && !r.suspended && !s.lineup.some(l => l.playerId === r.playerId))
      .map(r => ({ teamId: tid, playerId: r.playerId }));
  };
  const guardLimits = (tid: number, before: Pick<LineupRow, 'teamId' | 'playerId'>[]) => {
    if (!block) return;
    const broken = limitBroken(block, dressedPlayers(before, ctx.roster, tid), dressedPlayers(s.lineup, ctx.roster, tid));
    if (broken) fail(limitRefusal(broken));
  };
  // a goalie dressed on the way (made the starter, or put in net)
  const dressGoalie = (tid: number, pid: number) => {
    if (dressed(tid, pid)) return;
    ensureLineups();
    if (dressed(tid, pid)) return;
    const before = s.lineup.filter(l => l.teamId === tid);
    s.lineup.push({ teamId: tid, playerId: pid, number: rosterEntry(tid, pid)?.number ?? null, starter: false });
    guardLimits(tid, before);
  };
  const setStarter = (tid: number, pid: number | null) => {
    for (const l of s.lineup) if (l.teamId === tid) l.starter = !!pid && l.playerId === pid;
    if (g.status !== 'live') return;
    // the goalie in net at the opening face-off
    const first = s.events
      .filter(e => e.type === 'goalie' && e.teamId === tid)
      .sort((x, y) => x.period - y.period || x.elapsed - y.elapsed || Math.abs(x.id) - Math.abs(y.id))[0];
    if (first && first.period === 1 && first.elapsed === 0) first.playerId = pid;
    else if (pid) s.events.push(blankEvent(ctx.newId(), 'goalie', tid, 1, 0, { playerId: pid }));
    change = 'event';
  };

  // ---- where shots came from ----
  const tracksShots = rules.stats?.inputs.includes('shots') ?? false;
  const needSpot = (x: number, y: number) => {
    if (![x, y].every(v => Number.isInteger(v) && v >= 0 && v <= 1000)) fail('Tap a spot on the ice');
  };
  const dropSpots = (gone: (x: ShotSpot) => boolean) => {
    for (let i = spots.length - 1; i >= 0; i--) if (gone(spots[i])) spots.splice(i, 1);
  };
  // a goal's spot: placed, moved or taken off (null), and always in step with its goal
  const goalSpot = (ev: SheetEvent, at: { x: number; y: number } | null | undefined) => {
    if (at === null) dropSpots(x => x.eventId === ev.id);
    else if (at && rules.shotMap) {
      needSpot(at.x, at.y);
      const was = spots.find(x => x.eventId === ev.id);
      if (was) Object.assign(was, { x: at.x, y: at.y });
      else spots.push({ id: ctx.newId(), teamId: ev.teamId, playerId: null, eventId: ev.id, period: ev.period, elapsed: null, x: at.x, y: at.y, kind: 'goal' });
    }
    const mine = spots.find(x => x.eventId === ev.id);
    if (mine) Object.assign(mine, { teamId: ev.teamId, playerId: ev.playerId, period: ev.period, elapsed: ev.elapsed });
  };

  switch (cmd.type) {
    case 'game.start': {
      change = 'status';
      if (g.status === 'live') break; // another device started it first
      g.status = 'live';
      g.period = 1;
      g.intermission = false;
      g.clockMode = cmd.clockMode ?? g.clockMode;
      g.clockRemainingMs = len(1) * 1000;
      g.clockRunning = false;
      g.clockStartedAt = null;
      g.finalType = null;
      g.soWinnerTeamId = null;
      ensureLineups();
      ensureStarters();
      if (hasGoals()) recomputeScore();
      effects.push({ kind: 'start' });
      break;
    }

    case 'clock': {
      change = 'clock';
      const cur = remainingMs(g, rules, ctx.now);
      const lenMs = len(g.period || 1) * 1000;
      const given = cmd.remainingMs == null ? null : Math.max(0, Math.min(lenMs, Math.round(cmd.remainingMs)));
      switch (cmd.action) {
        case 'start': {
          if (g.clockMode === 'arena') fail('This game is timed on the arena clock. Switch to "Run the clock here" first.');
          if (g.intermission) fail('The period is over. Start the next period first.');
          const r = given ?? cur;
          if (r <= 0) fail('The clock is at 0:00. Set the time, or end the period.');
          g.clockRemainingMs = r;
          g.clockRunning = true;
          g.clockStartedAt = ctx.now;
          break;
        }
        case 'stop':
          g.clockRemainingMs = given ?? cur;
          g.clockRunning = false;
          g.clockStartedAt = null;
          break;
        case 'set':
          g.clockRemainingMs = given ?? 0;
          g.clockStartedAt = g.clockRunning ? ctx.now : null;
          break;
        case 'resume':
          g.intermission = false;
          g.clockRemainingMs = given ?? 0;
          g.clockRunning = false;
          g.clockStartedAt = null;
          break;
        case 'end-period':
          g.clockRemainingMs = 0;
          g.clockRunning = false;
          g.clockStartedAt = null;
          g.intermission = true;
          effects.push({ kind: 'period_end' });
          break;
        case 'next-period':
        case 'prev-period': {
          const p = cmd.action === 'next-period' ? (g.period || 0) + 1 : (g.period || 1) - 1;
          if (p < 1) fail('The game is in its first period');
          if (p > MAX_PERIOD) fail('That is as many overtimes as the console counts');
          if (cmd.action === 'next-period' && g.gameType !== 'playoff' && p > rules.regulation + 1) {
            fail(rules.shootout ? 'A tie after overtime goes to a shootout.' : 'There is one overtime period in this game.');
          }
          g.period = p;
          g.intermission = false;
          g.clockRemainingMs = len(p) * 1000;
          g.clockRunning = false;
          g.clockStartedAt = null;
          break;
        }
      }
      break;
    }

    case 'goal.add': {
      change = 'score';
      needPeriodPlayed(cmd.period);
      const ev = checkEvent(blankEvent(ctx.newId(), 'goal', cmd.teamId, cmd.period, cmd.elapsed, {
        playerId: cmd.playerId ?? null, assist1Id: cmd.assist1Id ?? null, assist2Id: cmd.assist2Id ?? null,
        strength: cmd.strength ?? 'EV', note: cmd.note ?? null,
      }), { added: true });
      s.events.push(ev);
      setOnIce(ev, cmd.onIceFor, cmd.onIceAgainst);
      if (cmd.addShot !== false) {
        bumpShots(ev.teamId, ev.period, 1);
        if (cmd.shooterShot && ev.playerId) bumpPlayerShots(ev.playerId, ev.teamId, 1);
      }
      // where it was scored from (a league without shot locations keeps the goal, not the spot)
      if (cmd.spot) goalSpot(ev, cmd.spot);
      recomputeScore();
      effects.push({ kind: 'goal', eventId: ev.id });
      createdId = ev.id;
      break;
    }

    case 'penalty.add': {
      change = 'event';
      needPeriodPlayed(cmd.period);
      const ev = checkEvent(blankEvent(ctx.newId(), 'penalty', cmd.teamId, cmd.period, cmd.elapsed, {
        playerId: cmd.playerId ?? null, infraction: cmd.infraction, penaltyClassId: cmd.penaltyClassId ?? null,
        pim: cmd.pim ?? null, servedById: cmd.servedById ?? null, note: cmd.note ?? null,
      }), { added: true });
      s.events.push(ev);
      addLinked(ev, cmd.extras);
      effects.push({ kind: 'penalty', eventId: ev.id });
      createdId = ev.id;
      break;
    }

    case 'goalie.set': {
      change = 'event';
      team(cmd.teamId);
      needPeriodPlayed(cmd.period);
      const pid = cmd.playerId ?? null;
      needOnTeam(cmd.teamId, pid, name(pid) || 'That goalie');
      const t = gameTime(rules, cmd.period, cmd.elapsed);
      const inNet = goalieAt(s, rules, cmd.teamId, t);
      if (pid && inNet === pid) fail(`${name(pid)} is already in net`);
      if (!pid && inNet === null) fail('The net is already empty');
      const ev = checkEvent(blankEvent(ctx.newId(), 'goalie', cmd.teamId, cmd.period, cmd.elapsed, { playerId: pid }), { added: true });
      if (pid) dressGoalie(cmd.teamId, pid);
      s.events.push(ev);
      effects.push({ kind: 'edit', eventId: ev.id });
      createdId = ev.id;
      break;
    }

    case 'timeout': {
      change = 'event';
      team(cmd.teamId);
      needPeriodPlayed(cmd.period);
      const ev = checkEvent(blankEvent(ctx.newId(), 'timeout', cmd.teamId, cmd.period, cmd.elapsed, {}), { added: true });
      s.events.push(ev);
      createdId = ev.id;
      break;
    }

    case 'event.update': {
      const i = s.events.findIndex(e => e.id === cmd.eventId);
      if (i < 0) fail('That event is no longer on the game sheet');
      const before = s.events[i];
      const p = cmd.patch;
      const merged: SheetEvent = { ...before };
      if (p.period !== undefined) merged.period = p.period;
      if (p.elapsed !== undefined) merged.elapsed = p.elapsed;
      if (p.teamId !== undefined) merged.teamId = p.teamId;
      if (p.playerId !== undefined) merged.playerId = p.playerId ?? null;
      if (p.assist1Id !== undefined) merged.assist1Id = p.assist1Id ?? null;
      if (p.assist2Id !== undefined) merged.assist2Id = p.assist2Id ?? null;
      if (p.strength !== undefined) merged.strength = (p.strength ?? null) as Strength | null;
      if (p.infraction !== undefined) merged.infraction = p.infraction;
      if (p.penaltyClassId !== undefined) merged.penaltyClassId = p.penaltyClassId ?? null;
      if (p.pim !== undefined) {
        merged.pim = p.pim ?? null;
        // new minutes without a length: the length is matched on the minutes
        if (p.penaltyClassId === undefined) merged.penaltyClassId = null;
      }
      if (p.servedById !== undefined) merged.servedById = p.servedById ?? null;
      if (p.note !== undefined) merged.note = p.note ?? null;
      needPeriodPlayed(merged.period);
      const ev = checkEvent(merged, { added: false });
      s.events[i] = ev;
      if (ev.type === 'goal') {
        // a goal moved to the other team: its on-ice players no longer fit
        if (ev.teamId !== before.teamId) s.onIce = s.onIce.filter(o => o.eventId !== ev.id);
        setOnIce(ev, cmd.onIceFor, cmd.onIceAgainst);
        goalSpot(ev, cmd.spot);
        recomputeScore();
        change = 'score';
      } else {
        change = 'event';
        if (ev.type === 'penalty') {
          // the penalties that came with it move with it
          s.events = s.events.map(c => (c.linkedToId !== ev.id
            || (c.teamId === ev.teamId && c.playerId === ev.playerId && c.period === ev.period && c.elapsed === ev.elapsed)
            ? c
            : checkEvent({ ...c, teamId: ev.teamId, playerId: ev.playerId, period: ev.period, elapsed: ev.elapsed }, { added: false })));
          addLinked(ev, cmd.extras);
        }
      }
      effects.push({ kind: 'edit', eventId: ev.id });
      break;
    }

    case 'event.delete': {
      const ev = s.events.find(e => e.id === cmd.eventId);
      if (!ev) fail('That event is no longer on the game sheet');
      // the penalties that came with it go with it
      const gone = new Set([cmd.eventId, ...s.events.filter(e => e.linkedToId === cmd.eventId).map(e => e.id)]);
      s.events = s.events.filter(e => !gone.has(e.id));
      s.onIce = s.onIce.filter(o => !gone.has(o.eventId));
      // a goal's spot goes with it
      dropSpots(x => x.eventId != null && gone.has(x.eventId));
      if (ev!.type === 'goal') {
        recomputeScore();
        change = 'score';
      } else {
        change = 'event';
      }
      effects.push({ kind: 'edit', eventId: cmd.eventId });
      break;
    }

    case 'shots.adjust': {
      change = 'shots';
      team(cmd.teamId);
      needPeriodPlayed(cmd.period);
      needOnTeam(cmd.teamId, cmd.playerId, name(cmd.playerId) || 'That player');
      bumpShots(cmd.teamId, cmd.period, cmd.delta);
      if (cmd.playerId) bumpPlayerShots(cmd.playerId, cmd.teamId, cmd.delta);
      break;
    }

    case 'shots.set': {
      change = 'shots';
      team(cmd.teamId);
      needPeriodPlayed(cmd.period);
      const r = s.shots.find(x => x.teamId === cmd.teamId && x.period === cmd.period);
      if (r) r.shots = cmd.shots;
      else s.shots.push({ teamId: cmd.teamId, period: cmd.period, shots: cmd.shots });
      break;
    }

    case 'spot.add': {
      change = 'shots';
      if (!rules.shotMap) fail(NO_SHOT_MAP);
      team(cmd.teamId);
      // a goal's spot comes with its goal
      if (!['shot', 'miss', 'block'].includes(cmd.kind)) fail('Choose what became of the shot: on goal, missed the net or blocked');
      needPeriodPlayed(cmd.period);
      if (cmd.period > MAX_PERIOD) fail('That period is not in this game');
      if (cmd.elapsed != null && cmd.elapsed > len(cmd.period)) fail(`A period is ${Math.round(len(cmd.period) / 60)} minutes long`);
      needSpot(cmd.x, cmd.y);
      const pid = cmd.playerId ?? null;
      if (pid && !dressed(cmd.teamId, pid)) fail(`${name(pid) || 'That player'} isn't dressed for that team`);
      const id = ctx.newId();
      spots.push({ id, teamId: cmd.teamId, playerId: pid, eventId: null, period: cmd.period, elapsed: cmd.elapsed ?? null, x: cmd.x, y: cmd.y, kind: cmd.kind });
      // a shot on goal counts like the shot button: the team's shots for the period, and the shooter's
      if (cmd.kind === 'shot') {
        bumpShots(cmd.teamId, cmd.period, 1);
        if (pid && tracksShots) bumpPlayerShots(pid, cmd.teamId, 1);
      }
      createdId = id;
      break;
    }

    case 'spot.delete': {
      change = 'shots';
      const at = spots.find(x => x.id === cmd.spotId);
      if (!at) fail('That shot is no longer on the game sheet');
      if (at!.kind === 'goal') fail('That spot belongs to a goal: change or delete the goal instead.');
      dropSpots(x => x.id === cmd.spotId);
      if (at!.kind === 'shot') {
        if (s.shots.some(x => x.teamId === at!.teamId && x.period === at!.period)) bumpShots(at!.teamId, at!.period, -1);
        const ps = at!.playerId ? s.pstats.find(x => x.playerId === at!.playerId) : null;
        if (ps && tracksShots && (ps.shots ?? 0) > 0) ps.shots = (ps.shots ?? 0) - 1;
      }
      break;
    }

    case 'lineup.set': {
      team(cmd.teamId);
      const opp = other(cmd.teamId);
      const before = shownLineup(cmd.teamId);
      const seen = new Set<number>();
      const rows = [];
      for (const x of cmd.players) {
        if (seen.has(x.playerId)) continue;
        seen.add(x.playerId);
        const r = rosterEntry(cmd.teamId, x.playerId);
        if (!r && !dressed(cmd.teamId, x.playerId)) fail(`${name(x.playerId) || 'A player'} is not on that team's roster`);
        if (dressed(opp, x.playerId)) fail(`${name(x.playerId)} is dressed for the other team`);
        if (r?.suspended && !dressed(cmd.teamId, x.playerId)) fail(`${name(x.playerId)} is serving a suspension in this game`);
        const was = s.lineup.find(l => l.teamId === cmd.teamId && l.playerId === x.playerId);
        rows.push({ teamId: cmd.teamId, playerId: x.playerId, number: cleanNumber(x.number), starter: !!was?.starter });
      }
      if (cmd.starterId && !rows.some(r => r.playerId === cmd.starterId)) fail('The starting goalie has to be in the lineup');
      s.lineup = s.lineup.filter(l => l.teamId !== cmd.teamId).concat(rows);
      guardLimits(cmd.teamId, before);
      if (cmd.starterId !== undefined) setStarter(cmd.teamId, cmd.starterId);
      break;
    }

    case 'lineup.add': {
      team(cmd.teamId);
      const r = rosterEntry(cmd.teamId, cmd.playerId);
      if (!r) fail(`${name(cmd.playerId) || 'That player'} is not on that team's roster`);
      if (dressed(other(cmd.teamId), cmd.playerId)) fail(`${name(cmd.playerId)} is dressed for the other team`);
      if (r!.suspended) fail(`${name(cmd.playerId)} is serving a suspension in this game`);
      ensureLineups(); // a team with no lineup yet gets its usual one first, not just this player
      const before = s.lineup.filter(l => l.teamId === cmd.teamId);
      const num = cmd.number === undefined ? r!.number : cleanNumber(cmd.number);
      const was = s.lineup.find(l => l.teamId === cmd.teamId && l.playerId === cmd.playerId);
      if (was) was.number = num;
      else s.lineup.push({ teamId: cmd.teamId, playerId: cmd.playerId, number: num, starter: false });
      guardLimits(cmd.teamId, before);
      break;
    }

    case 'lineup.starter': {
      team(cmd.teamId);
      const pid = cmd.playerId ?? null;
      needOnTeam(cmd.teamId, pid, name(pid) || 'That goalie');
      if (pid && dressed(other(cmd.teamId), pid)) fail(`${name(pid)} is dressed for the other team`);
      if (pid) dressGoalie(cmd.teamId, pid);
      setStarter(cmd.teamId, pid);
      break;
    }

    case 'player.stats': {
      const tid = s.lineup.find(l => l.playerId === cmd.playerId)?.teamId
        ?? ctx.roster.find(r => r.playerId === cmd.playerId && (r.teamId === H || r.teamId === A))?.teamId;
      if (!tid) fail('That player is not in this game');
      let r = s.pstats.find(x => x.playerId === cmd.playerId);
      if (!r) {
        r = blankStatRow(cmd.playerId, tid!);
        s.pstats.push(r);
      }
      for (const k of TRACKED_INPUTS) if (cmd[k] !== undefined) r[k] = cmd[k];
      if (TRACKED_INPUTS.every(k => r[k] == null)) s.pstats = s.pstats.filter(x => x.playerId !== cmd.playerId);
      break;
    }

    case 'shootout.add': {
      team(cmd.teamId);
      if (!rules.shootout) fail('This game has no shootout');
      if ((g.period || 0) <= rules.regulation) fail('The shootout comes after overtime');
      if (goalsOf(H) !== goalsOf(A)) fail('A shootout decides a tie, and the score is not tied');
      needOnTeam(cmd.teamId, cmd.shooterId, name(cmd.shooterId) || 'The shooter');
      needOnTeam(other(cmd.teamId), cmd.goalieId, name(cmd.goalieId) || 'The goalie');
      const round = s.shootout.filter(x => x.teamId === cmd.teamId).length + 1;
      if (round > 30) fail('That is a long shootout: check the attempts');
      const id = ctx.newId();
      s.shootout.push({ id, teamId: cmd.teamId, round, shooterId: cmd.shooterId ?? null, goalieId: cmd.goalieId ?? null, scored: cmd.scored });
      createdId = id;
      break;
    }

    case 'shootout.delete': {
      const at = s.shootout.find(x => x.id === cmd.attemptId);
      if (!at) fail('That attempt is no longer on the game sheet');
      s.shootout = s.shootout.filter(x => x.id !== cmd.attemptId);
      // the team's later attempts move up a round
      s.shootout.filter(x => x.teamId === at!.teamId).sort((x, y) => x.round - y.round).forEach((x, i) => { x.round = i + 1; });
      break;
    }

    case 'meta': {
      for (const k of ['star1Id', 'star2Id', 'star3Id'] as const) {
        const pid = cmd[k];
        if (pid === undefined) continue;
        if (pid && !onTeam(H, pid) && !onTeam(A, pid)) fail(`${name(pid) || 'A star'} is not on either team`);
        g[k] = pid ?? null;
      }
      const stars = [g.star1Id, g.star2Id, g.star3Id].filter(Boolean);
      if (new Set(stars).size !== stars.length) fail('Pick three different players for the three stars');
      if (cmd.attendance !== undefined) g.attendance = cmd.attendance ?? null;
      if (cmd.notes !== undefined) g.notes = cmd.notes ? cmd.notes : null;
      if (cmd.officials !== undefined) g.officials = cmd.officials ? cmd.officials : null;
      if (cmd.clockMode !== undefined && cmd.clockMode !== g.clockMode) {
        if (g.status === 'final') fail('This game is final. Reopen it to change the game sheet.');
        // switching to the arena clock: the running clock stops where it is
        if (cmd.clockMode === 'arena' && g.clockRunning) {
          g.clockRemainingMs = remainingMs(g, rules, ctx.now);
          g.clockRunning = false;
          g.clockStartedAt = null;
        }
        g.clockMode = cmd.clockMode;
        change = 'clock';
      }
      if (g.status === 'final') effects.push({ kind: 'edit' });
      break;
    }

    case 'game.final': {
      change = 'status';
      const tied = goalsOf(H) === goalsOf(A);
      const ft = cmd.finalType;
      let so: number | null = null;
      if (ft === 'SO') {
        if (!rules.shootout) fail(g.gameType === 'playoff' ? 'A playoff game has no shootout: keep playing overtime.' : 'This league has no shootout.');
        if (!tied) fail('A shootout decides a tie, and the score is not tied.');
        so = cmd.soWinnerTeamId ?? null;
        if (so !== H && so !== A) fail('Choose the team that won the shootout.');
        const tally = shootoutTally(s);
        if (tally.winner && tally.winner !== so) fail('The shootout attempts on the sheet have the other team winning.');
      } else {
        if (tied && g.gameType === 'playoff') fail('A playoff game needs a winner: keep playing overtime.');
        if (ft === 'OT' && (g.period || 0) <= rules.regulation && !s.events.some(e => e.type === 'goal' && e.period > rules.regulation)) {
          fail('This game had no overtime. Make it final in regulation.');
        }
      }
      g.status = 'final';
      g.finalType = ft;
      g.soWinnerTeamId = so;
      g.clockRunning = false;
      g.clockStartedAt = null;
      g.intermission = false;
      ensureLineups();
      if (hasGoals() || ft === 'SO') recomputeScore();
      effects.push({ kind: 'final' });
      break;
    }

    case 'game.reopen': {
      change = 'status';
      if (g.status !== 'final') fail('This game is not final.');
      g.status = 'live';
      g.finalType = null;
      g.soWinnerTeamId = null;
      g.clockRunning = false;
      g.clockStartedAt = null;
      // the signatures were for a result that no longer stands
      s.signoffs = [];
      g.officialAt = null;
      if (hasGoals()) recomputeScore();
      effects.push({ kind: 'unfinal' });
      break;
    }

    case 'signoff': {
      if (g.status !== 'final') fail('The game sheet is signed once the game is final.');
      s.signoffs = s.signoffs.filter(x => x.side !== cmd.side);
      s.signoffs.push({ side: cmd.side, name: cmd.name, title: cmd.title ?? null, signature: cmd.signature ?? null, signedAt: ctx.now });
      if (cmd.side === 'referee') g.officialAt = ctx.now;
      break;
    }

    case 'signoff.remove': {
      s.signoffs = s.signoffs.filter(x => x.side !== cmd.side);
      if (cmd.side === 'referee') g.officialAt = null;
      break;
    }

    case 'report.file': {
      // checked here so a report the server would refuse isn't queued; saved on the server only
      if (cmd.teamId) team(cmd.teamId);
      if (cmd.playerId) {
        const who = name(cmd.playerId) || 'That player';
        if (cmd.teamId) needOnTeam(cmd.teamId, cmd.playerId, who);
        else if (!onTeam(H, cmd.playerId) && !onTeam(A, cmd.playerId)) fail(`${who} is not on either team`);
      }
      return { sheet: input, effects: [], change: 'edit', createdId: null };
    }

    case 'roster.add':
      fail('Adding a player is saved on the server.');
      break;
  }

  g.version += 1;
  return { sheet: s, effects, change, createdId };
}

/** "the 2nd period", "overtime", "the 2nd overtime" (after "The game is in"). */
function inPeriod(p: number, regulation: number): string {
  if (p <= regulation) return `the ${periodLabel(Math.max(1, p), regulation)} period`;
  return p === regulation + 1 ? 'overtime' : `the ${ordinal(p - regulation)} overtime`;
}

export function blankEvent(id: number, type: SheetEvent['type'], teamId: number, period: number, elapsed: number, rest: Partial<SheetEvent>): SheetEvent {
  return {
    id, type, teamId, period, elapsed,
    playerId: null, assist1Id: null, assist2Id: null, strength: null, penaltyClassId: null, infraction: null, pim: null, servedById: null,
    linkedToId: null, note: null,
    ...rest,
  };
}

export interface PenaltyExtra {
  penaltyClassId: number;
  infraction: string;
}

/**
 * The penalties that come with an infraction called at a length, under the league's connected
 * penalties (Office → Rules → Penalties), each once: a fighting major's game misconduct.
 */
export function linkedExtras(rules: Pick<SheetRules, 'links'>, infraction: string, classId: number | null): PenaltyExtra[] {
  const called = infraction.trim();
  const name = called.toLowerCase();
  if (!name) return [];
  const out: PenaltyExtra[] = [];
  // a console saved by an older version has no links
  for (const l of rules.links ?? []) {
    if (l.infraction && l.infraction.toLowerCase() !== name) continue;
    if (l.classId && l.classId !== classId) continue;
    const x = { penaltyClassId: l.addClassId, infraction: l.addInfraction ?? called };
    const same = (o: PenaltyExtra) => o.penaltyClassId === x.penaltyClassId && o.infraction.toLowerCase() === x.infraction.toLowerCase();
    if (same({ penaltyClassId: classId ?? -1, infraction: called }) || out.some(same)) continue;
    out.push(x);
  }
  return out.slice(0, 4);
}

/** A player's numbers for one game before any are typed in. */
export function blankStatRow(playerId: number, teamId: number): PlayerStatRow {
  return { playerId, teamId, shots: null, toiSeconds: null, hits: null, blocks: null, faceoffsWon: null, faceoffsLost: null, takeaways: null, giveaways: null };
}

/** A penalty made consistent: its minutes follow its length (the league's penalty classes). */
export function resolvePenalty(rules: Pick<SheetRules, 'classes' | 'types'>, d: { infraction?: string | null; penaltyClassId?: number | null; pim?: number | null }) {
  let infraction = String(d.infraction || '').trim().slice(0, 80) || 'Penalty';
  const t = rules.types.find(x => x.name.toLowerCase() === infraction.toLowerCase());
  if (t) infraction = t.name;
  let c = d.penaltyClassId ? rules.classes.find(x => x.id === d.penaltyClassId) ?? null : null;
  if (!c && d.pim == null && t?.classId) c = rules.classes.find(x => x.id === t.classId) ?? null;
  if (c) return { pim: c.minutes, penaltyClassId: c.id, infraction };
  const pim = Math.max(0, Math.min(25, Number(d.pim) || 2));
  const m = rules.classes.find(x => x.minutes === pim && x.active) || rules.classes.find(x => x.minutes === pim);
  return { pim, penaltyClassId: m ? m.id : null, infraction };
}

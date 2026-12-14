// Every change the scoring console can make to a game, as a typed command. The console queues
// commands on the device (each with a request id) and sends them in order; the server checks each
// one against the game sheet and applies it in one transaction (server.ts), with the same reducer
// the console used to show it at once (reducer.ts).
import { z } from 'zod';

const id = z.number().int().positive().max(2_147_483_647);
/** an event or attempt id: negative while it only exists on the device */
const rowId = z.number().int().min(-2_147_483_647).max(2_147_483_647).refine(n => n !== 0, 'Unknown id');
const optPlayer = id.nullable().optional();
const period = z.number().int().min(1).max(12);
const elapsed = z.number().int().min(0).max(3600);
const ms = z.number().int().min(0).max(3_600_000);
const strength = z.enum(['EV', 'PP', 'SH', 'EN', 'PS']);
const note = z.string().trim().max(300).nullable().optional();
const onIce = z.array(id).max(6);
const number = z.string().trim().max(4).nullable();
/** a count typed in for one player in one game (hits, faceoffs won, ...) */
const tally = z.number().int().min(0).max(99).nullable().optional();
/** a point on the half of the ice the shooting team attacks (see ShotSpot in types.ts) */
const coord = z.number().int().min(0, 'Tap a spot on the ice').max(1000, 'Tap a spot on the ice');
const spot = z.object({ x: coord, y: coord });

export const CLOCK_ACTIONS = ['start', 'stop', 'set', 'resume', 'end-period', 'next-period', 'prev-period'] as const;
export type ClockAction = (typeof CLOCK_ACTIONS)[number];

const eventPatch = z.object({
  period: period.optional(),
  elapsed: elapsed.optional(),
  teamId: id.optional(),
  playerId: optPlayer,
  assist1Id: optPlayer,
  assist2Id: optPlayer,
  strength: strength.nullable().optional(),
  infraction: z.string().trim().max(80).optional(),
  penaltyClassId: id.nullable().optional(),
  pim: z.number().int().min(0).max(25).nullable().optional(),
  servedById: optPlayer,
  note,
});
export type EventPatch = z.infer<typeof eventPatch>;

/** penalties that come with this one: the league's connected penalties the scorekeeper kept ticked */
const extras = z.array(z.object({ penaltyClassId: id, infraction: z.string().trim().min(1).max(80) })).max(4).optional();

export const CommandSchema = z.discriminatedUnion('type', [
  /** puck drop: the game goes live, lineups and starting goalies are filled in */
  z.object({ type: z.literal('game.start'), clockMode: z.enum(['run', 'arena']).optional() }),
  /** remainingMs: where the device's clock was when the button was pressed */
  z.object({ type: z.literal('clock'), action: z.enum(CLOCK_ACTIONS), remainingMs: ms.optional() }),
  z.object({
    type: z.literal('goal.add'), teamId: id, period, elapsed,
    playerId: optPlayer, assist1Id: optPlayer, assist2Id: optPlayer, strength: strength.optional(),
    onIceFor: onIce.optional(), onIceAgainst: onIce.optional(),
    /** count the goal as a shot too (the usual case) */
    addShot: z.boolean().optional(),
    /** and as the scorer's shot, when this device keeps shooters' shots */
    shooterShot: z.boolean().optional(),
    note,
    /** where it was scored from, for a league that records shot locations */
    spot: spot.optional(),
  }),
  z.object({
    type: z.literal('penalty.add'), teamId: id, period, elapsed, playerId: optPlayer,
    infraction: z.string().trim().max(80), penaltyClassId: id.nullable().optional(),
    pim: z.number().int().min(0).max(25).nullable().optional(), servedById: optPlayer, note, extras,
  }),
  /** a goalie in, or the net left empty (playerId null) */
  z.object({ type: z.literal('goalie.set'), teamId: id, period, elapsed, playerId: optPlayer }),
  z.object({ type: z.literal('timeout'), teamId: id, period, elapsed }),
  z.object({
    type: z.literal('event.update'), eventId: rowId, patch: eventPatch,
    onIceFor: onIce.optional(), onIceAgainst: onIce.optional(), extras,
    /** a goal's spot moved, or taken off (null); left out: unchanged */
    spot: spot.nullable().optional(),
  }),
  z.object({ type: z.literal('event.delete'), eventId: rowId }),
  z.object({ type: z.literal('shots.adjust'), teamId: id, period, delta: z.number().int().min(-5).max(5), playerId: optPlayer }),
  z.object({ type: z.literal('shots.set'), teamId: id, period, shots: z.number().int().min(0).max(200) }),
  /**
   * A shot logged on the rink: where it came from, the shooter if known, and what became of it.
   * One on goal counts in the team's shots for the period (and the shooter's), like shots.adjust.
   * A goal's spot comes with the goal (goal.add, event.update), not this.
   */
  z.object({
    type: z.literal('spot.add'), teamId: id, period, elapsed: elapsed.nullable().optional(),
    x: coord, y: coord, kind: z.enum(['shot', 'miss', 'block']), playerId: optPlayer,
  }),
  z.object({ type: z.literal('spot.delete'), spotId: rowId }),
  /** who dresses for a team, with the numbers they wear */
  z.object({
    type: z.literal('lineup.set'), teamId: id,
    players: z.array(z.object({ playerId: id, number })).max(40),
    /** the starting goalie, one of the players (left out: unchanged) */
    starterId: id.nullable().optional(),
    /** the lineup a team sent from the office, by the time it was sent (ms): marked as used */
    submitted: z.number().int().positive().max(8_640_000_000_000_000).optional(),
  }),
  /** one more player dressed */
  z.object({ type: z.literal('lineup.add'), teamId: id, playerId: id, number: number.optional() }),
  z.object({ type: z.literal('lineup.starter'), teamId: id, playerId: optPlayer }),
  z.object({
    type: z.literal('player.stats'), playerId: id,
    shots: z.number().int().min(0).max(60).nullable().optional(),
    toiSeconds: z.number().int().min(0).max(14_400).nullable().optional(),
    hits: tally, blocks: tally, faceoffsWon: tally, faceoffsLost: tally, takeaways: tally, giveaways: tally,
  }),
  z.object({ type: z.literal('shootout.add'), teamId: id, shooterId: optPlayer, goalieId: optPlayer, scored: z.boolean() }),
  z.object({ type: z.literal('shootout.delete'), attemptId: rowId }),
  z.object({
    type: z.literal('meta'),
    star1Id: optPlayer, star2Id: optPlayer, star3Id: optPlayer,
    attendance: z.number().int().min(0).max(250_000).nullable().optional(),
    notes: z.string().trim().max(5000).nullable().optional(),
    /** a change on the night to the assigned crew, or the officials' names when none is assigned */
    officials: z.string().trim().max(200).nullable().optional(),
    clockMode: z.enum(['run', 'arena']).optional(),
  }),
  z.object({ type: z.literal('game.final'), finalType: z.enum(['REG', 'OT', 'SO']), soWinnerTeamId: id.nullable().optional() }),
  z.object({ type: z.literal('game.reopen') }),
  /** the game sheet signed: a coach of each team, then the referee (which makes the result official) */
  z.object({
    type: z.literal('signoff'), side: z.enum(['away', 'home', 'referee']),
    name: z.string().trim().min(1, 'Type the name of the person signing').max(80),
    title: z.string().trim().max(80).nullable().optional(),
    signature: z.string().max(20_000).regex(/^[MLQCZ0-9.,\s-]*$/, 'That signature could not be read').nullable().optional(),
  }),
  z.object({ type: z.literal('signoff.remove'), side: z.enum(['away', 'home', 'referee']) }),
  /**
   * An incident report for the league's discipline review, written by the referee or a linesman
   * at the console (the scorekeeper's tablet). Saved on the server (incident_reports), not on the
   * game sheet; it waits in the device's queue like any command, so it can be written offline.
   */
  z.object({
    type: z.literal('report.file'),
    kind: z.string().trim().min(1, 'Choose what happened').max(60),
    body: z.string().trim().min(1, 'Write what happened').max(5000),
    /** who it is about: a team, a player or a staff member of either team, or someone named */
    teamId: id.nullable().optional(),
    playerId: id.nullable().optional(),
    staffId: id.nullable().optional(),
    personName: z.string().trim().max(80).nullable().optional(),
    /** the penalty it is about */
    eventId: rowId.nullable().optional(),
    /** who wrote it: one of the game's officials, or a name */
    officialId: id.nullable().optional(),
    reporter: z.string().trim().max(120).nullable().optional(),
  }),
  /**
   * A player added to a team for this game (an affiliate call-up, or someone new to the league):
   * they go on the team's roster for the season and are dressed. Saved on the server only.
   */
  z.object({
    type: z.literal('roster.add'), teamId: id,
    playerId: id.nullable().optional(),
    firstName: z.string().trim().max(60).optional(),
    lastName: z.string().trim().max(60).optional(),
    position: z.enum(['C', 'LW', 'RW', 'F', 'D', 'G']).optional(),
    number: number.optional(),
    status: z.enum(['active', 'ap']).optional(),
    /** a new player named like someone already in the league is someone else */
    newPerson: z.boolean().optional(),
  }),
]);

export type Command = z.infer<typeof CommandSchema>;
export type CommandType = Command['type'];
export type CommandOf<T extends CommandType> = Extract<Command, { type: T }>;

/** Commands a final game still takes: they don't change the result. */
export const FINAL_OK: CommandType[] = ['game.reopen', 'meta', 'signoff', 'signoff.remove', 'report.file'];

/** Commands that only make sense before puck drop or during the game (not for a final one). */
export const PREGAME_OK: CommandType[] = ['game.start', 'lineup.set', 'lineup.add', 'lineup.starter', 'meta', 'roster.add'];

/** What a request to the console's API carries. */
export const RequestSchema = z.object({
  /** made by the device; a repeat of a request already saved is answered without saving it again */
  requestId: z.string().trim().min(6).max(64).regex(/^[A-Za-z0-9_-]+$/),
  command: CommandSchema,
});
export type ConsoleRequest = z.infer<typeof RequestSchema>;

/** The ids of saved rows a command refers to (to swap a device's temporary ids for real ones). */
export function referencedIds(c: Command): number[] {
  if (c.type === 'event.update' || c.type === 'event.delete') return [c.eventId];
  if (c.type === 'shootout.delete') return [c.attemptId];
  if (c.type === 'spot.delete') return [c.spotId];
  return [];
}

/** The same command with temporary ids swapped for the saved ones. */
export function withIds(c: Command, map: (id: number) => number | undefined): Command | null {
  if (c.type === 'event.update' || c.type === 'event.delete') {
    if (c.eventId > 0) return c;
    const real = map(c.eventId);
    return real ? { ...c, eventId: real } : null;
  }
  if (c.type === 'shootout.delete') {
    if (c.attemptId > 0) return c;
    const real = map(c.attemptId);
    return real ? { ...c, attemptId: real } : null;
  }
  if (c.type === 'spot.delete') {
    if (c.spotId > 0) return c;
    const real = map(c.spotId);
    return real ? { ...c, spotId: real } : null;
  }
  // a report is never lost for its penalty: one that never reached the server is left out
  if (c.type === 'report.file' && c.eventId != null && c.eventId < 0) return { ...c, eventId: map(c.eventId) ?? null };
  return c;
}

// The score bar for live streams (src/components/video/score-bar/logic.ts): positions, the clock,
// the power play and live updates.
import { describe, expect, it } from 'vitest';
import {
  applyTicker, clockLeftMs, clockShown, gameSecondsNow, newerState, powerPlayAt, powerPlayNow, ppClock,
  readFlag, readPosition, refetchOn, skewFrom, statusOf, withOptions, type ScoreBarState,
} from '@/components/video/score-bar/logic';

const LENGTHS = [0, 1200, 1200, 1200, 300, 300];
const team = (id: number, abbr: string) => ({ id, abbr, fullName: abbr, color: '#123456', text: '#ffffff', logo: null });

function state(over: Partial<ScoreBarState> = {}): ScoreBarState {
  return {
    id: 41, leagueId: 3, status: 'live', period: 2, intermission: false, clockMode: 'run',
    clockRemainingMs: 600_000, clockRunning: false, clockStartedAt: null, homeScore: 2, awayScore: 1,
    finalType: null, version: 7, regulation: 3, periodLengths: LENGTHS, start: '7:30 PM',
    home: team(10, 'HAW'), away: team(20, 'OWL'), shots: { home: 14, away: 9 }, pens: [], shootout: null,
    ...over,
  };
}

describe('the overlay address', () => {
  it('reads the position and the shots option, with top left as the default', () => {
    expect(readPosition('bottom-right')).toBe('bottom-right');
    expect(readPosition(['top', 'x'])).toBe('top');
    expect(readPosition('middle')).toBe('top-left');
    expect(readPosition(undefined)).toBe('top-left');
    expect(readFlag('1')).toBe(true);
    expect(readFlag('true')).toBe(true);
    expect(readFlag('0')).toBe(false);
    expect(readFlag(undefined)).toBe(false);
  });

  it('adds only the options that differ from the default', () => {
    const base = 'https://example.com/overlay/tjhl/41';
    expect(withOptions(base, { pos: 'top-left', shots: false })).toBe(base);
    expect(withOptions(base, { pos: 'bottom-left', shots: true })).toBe(`${base}?pos=bottom-left&shots=1`);
    expect(withOptions(base, { pos: 'top-left', shots: true })).toBe(`${base}?shots=1`);
  });
});

describe('the clock', () => {
  it('shows minutes and seconds, then tenths in the last minute, rounded up', () => {
    expect(clockShown(600_000)).toBe('10:00');
    expect(clockShown(754_200)).toBe('12:35');
    expect(clockShown(60_000)).toBe('1:00');
    expect(clockShown(59_990)).toBe('1:00');
    expect(clockShown(59_900)).toBe('0:59.9');
    expect(clockShown(4_210)).toBe('0:04.3');
    expect(clockShown(0)).toBe('0:00.0');
  });

  it('runs from when it started, on the server’s time', () => {
    const s = state({ clockRunning: true, clockStartedAt: 1_000_000, clockRemainingMs: 300_000 });
    expect(clockLeftMs(s, 1_000_000)).toBe(300_000);
    expect(clockLeftMs(s, 1_045_500)).toBe(254_500);
    expect(clockLeftMs(s, 2_000_000)).toBe(0);
    expect(clockLeftMs(state({ clockRemainingMs: 123_000 }), 9_999_999)).toBe(123_000);
  });

  it('has no clock on the arena clock, before the game or after it', () => {
    expect(clockLeftMs(state({ clockMode: 'arena' }), 0)).toBeNull();
    expect(clockLeftMs(state({ status: 'scheduled' }), 0)).toBeNull();
    expect(clockLeftMs(state({ status: 'final' }), 0)).toBeNull();
    expect(clockLeftMs(state({ intermission: true }), 0)).toBe(0);
  });

  it('counts game seconds from the opening face-off', () => {
    expect(gameSecondsNow(state({ period: 2, clockRemainingMs: 600_000 }), 0)).toBe(1800);
    expect(gameSecondsNow(state({ period: 1, clockRemainingMs: 1_200_000 }), 0)).toBe(0);
    expect(gameSecondsNow(state({ period: 4, clockRemainingMs: 60_000 }), 0)).toBe(3840);
    expect(gameSecondsNow(state({ period: 2, intermission: true }), 0)).toBe(2400);
    expect(gameSecondsNow(state({ clockMode: 'arena' }), 0)).toBeNull();
  });
});

describe('the status end of the bar', () => {
  it('reads like a broadcast', () => {
    expect(statusOf(state(), 0)).toEqual({ period: '2nd', clock: '10:00' });
    expect(statusOf(state({ period: 4 }), 0).period).toBe('OT');
    expect(statusOf(state({ period: 5 }), 0).period).toBe('2OT');
    expect(statusOf(state({ intermission: true, period: 1 }), 0)).toEqual({ period: 'End 1st', clock: null });
    expect(statusOf(state({ clockMode: 'arena' }), 0)).toEqual({ period: '2nd', clock: null });
    expect(statusOf(state({ period: 4, shootout: { home: 1, away: 0 } }), 0)).toEqual({ period: 'Shootout', clock: null });
    expect(statusOf(state({ status: 'final', finalType: 'REG' }), 0).period).toBe('Final');
    expect(statusOf(state({ status: 'final', finalType: 'OT' }), 0).period).toBe('Final/OT');
    expect(statusOf(state({ status: 'scheduled' }), 0)).toEqual({ period: '7:30 PM', clock: null });
    expect(statusOf(state({ status: 'postponed' }), 0).period).toBe('Postponed');
  });
});

describe('power plays', () => {
  const minor = (teamId: number, start: number) => ({ teamId, start, end: start + 120 });

  it('belong to the team with more skaters, until the first penalty ends', () => {
    expect(powerPlayAt([minor(20, 100)], 150, 10, 20)).toEqual({ teamId: 10, skaters: '5 on 4', left: 70 });
    expect(powerPlayAt([minor(20, 100), minor(20, 130)], 150, 10, 20)).toEqual({ teamId: 10, skaters: '5 on 3', left: 70 });
    expect(powerPlayAt([minor(10, 100)], 150, 10, 20)).toEqual({ teamId: 20, skaters: '5 on 4', left: 70 });
  });

  it('is none at even strength, once the penalty is over, or 4 on 4', () => {
    expect(powerPlayAt([], 150, 10, 20)).toBeNull();
    expect(powerPlayAt([minor(20, 100)], 220, 10, 20)).toBeNull();
    expect(powerPlayAt([minor(20, 100)], 99, 10, 20)).toBeNull();
    expect(powerPlayAt([minor(20, 100), minor(10, 100)], 150, 10, 20)).toBeNull();
  });

  it('counts down only while the clock runs', () => {
    // a minor for the visitors 5 minutes into the 2nd period (game second 1500)
    const pens = [minor(20, 1500)];
    const stopped = state({ pens, period: 2, clockRemainingMs: 870_000 });
    expect(powerPlayNow(stopped, 0)).toEqual({ teamId: 10, skaters: '5 on 4', left: 90 });
    expect(powerPlayNow(stopped, 99_000_000)?.left).toBe(90);
    const running = { ...stopped, clockRunning: true, clockStartedAt: 1_000_000 };
    expect(powerPlayNow(running, 1_030_000)?.left).toBe(60);
    expect(powerPlayNow(running, 1_090_000)).toBeNull();
    expect(powerPlayNow({ ...stopped, clockMode: 'arena' }, 0)).toBeNull();
    expect(powerPlayNow({ ...stopped, status: 'final' }, 0)).toBeNull();
  });

  it('shows the time left in whole seconds, rounded up', () => {
    expect(ppClock(90)).toBe('1:30');
    expect(ppClock(89.2)).toBe('1:30');
    expect(ppClock(0.4)).toBe('0:01');
    expect(ppClock(0)).toBe('0:00');
  });
});

describe('live updates', () => {
  it('take the score and the clock from the message, unless it is older', () => {
    const s = state();
    const next = applyTicker(s, { id: 41, version: 8, homeScore: 3, clockRunning: true, clockStartedAt: 5000, change: 'score' });
    expect(next).toMatchObject({ homeScore: 3, awayScore: 1, clockRunning: true, clockStartedAt: 5000, version: 8 });
    expect(applyTicker(s, { id: 41, version: 6, homeScore: 9 })).toBe(s);
    expect(applyTicker(s, { id: 42, version: 9, homeScore: 9 })).toBe(s);
    expect(applyTicker(s, { id: 41, version: 8, clockStartedAt: null }).clockStartedAt).toBeNull();
    expect(applyTicker(s, { id: 41, version: 8, status: 'final', finalType: 'OT' })).toMatchObject({ status: 'final', finalType: 'OT' });
  });

  it('fetch the state again for anything but the clock and the video', () => {
    expect(refetchOn('clock')).toBe(false);
    expect(refetchOn('video')).toBe(false);
    expect(refetchOn('score')).toBe(true);
    expect(refetchOn('event')).toBe(true);
    expect(refetchOn('shots')).toBe(true);
    expect(refetchOn(undefined)).toBe(true);
  });

  it('keep a newer live update over an older answer', () => {
    const cur = state({ version: 9 });
    expect(newerState(cur, state({ version: 8 }))).toBe(cur);
    const fresh = state({ version: 10 });
    expect(newerState(cur, fresh)).toBe(fresh);
    expect(newerState(cur, null)).toBeNull();
    const other = state({ id: 50, version: 1 });
    expect(newerState(cur, other)).toBe(other);
  });

  it('set the clock against the server’s from the middle of the request', () => {
    expect(skewFrom(1000, 1200, 6100)).toBe(5000);
    expect(skewFrom(1000, 1200, 1100)).toBe(0);
    expect(skewFrom(1200, 1000, 9999)).toBe(0);
  });
});

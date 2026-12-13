// Which game a recording shows, from when its broadcast began.
import { describe, expect, it } from 'vitest';
import { gameEnd, HOUR, MIN, pickGame, puckDrop, toCandidate, type MatchCandidate } from '@/lib/video/match';

const TZ = 'America/Toronto';
const at = (iso: string) => Date.parse(iso);
const game = (id: number, start: string, status = 'scheduled', minutes = 150): MatchCandidate => ({
  id, status, start: at(start), end: at(start) + minutes * MIN,
});

describe('pickGame', () => {
  const evening = [game(1, '2026-12-12T18:00:00Z', 'final'), game(2, '2026-12-12T21:30:00Z', 'final')];

  it('picks the game under way when the broadcast began', () => {
    expect(pickGame(evening, at('2026-12-12T19:10:00Z'))).toBe(1);
    expect(pickGame(evening, at('2026-12-12T22:00:00Z'))).toBe(2);
  });

  it('a broadcast started for the warm-up belongs to the game about to start', () => {
    expect(pickGame(evening, at('2026-12-12T21:05:00Z'))).toBe(2);
    expect(pickGame([game(3, '2026-12-13T00:00:00Z')], at('2026-12-12T21:30:00Z'))).toBe(3);
  });

  it('prefers the game under way over the next one', () => {
    const back2back = [game(1, '2026-12-12T18:00:00Z', 'live'), game(2, '2026-12-12T20:00:00Z')];
    expect(pickGame(back2back, at('2026-12-12T19:50:00Z'))).toBe(1);
  });

  it('a reconnect just after the horn still belongs to the game that ended', () => {
    expect(pickGame([game(1, '2026-12-12T18:00:00Z', 'final')], at('2026-12-12T21:10:00Z'))).toBe(1);
  });

  it('nothing when no game is near (a practice)', () => {
    expect(pickGame(evening, at('2026-12-12T08:00:00Z'))).toBeNull();
    expect(pickGame(evening, at('2026-12-13T06:00:00Z'))).toBeNull();
    expect(pickGame([], at('2026-12-12T19:00:00Z'))).toBeNull();
  });

  it('skips cancelled and postponed games', () => {
    const list = [game(1, '2026-12-12T18:00:00Z', 'cancelled'), game(2, '2026-12-12T21:30:00Z', 'postponed')];
    expect(pickGame(list, at('2026-12-12T18:30:00Z'))).toBeNull();
  });

  it('a broadcast still going belongs to the only live game, wherever the clock says', () => {
    const list = [game(1, '2026-12-12T15:00:00Z', 'final'), game(2, '2026-12-12T23:00:00Z', 'live')];
    expect(pickGame(list, at('2026-12-12T16:00:00Z'), true)).toBe(2);
    expect(pickGame(list, at('2026-12-12T16:00:00Z'), false)).toBe(1);
    // two live games (one never made final): back to the clock, the latest to start
    const two = [game(1, '2026-12-12T18:00:00Z', 'live'), game(2, '2026-12-12T20:00:00Z', 'live')];
    expect(pickGame(two, at('2026-12-12T20:10:00Z'), true)).toBe(2);
  });
});

describe('game times', () => {
  it('puck drop: the start time, else the date and time in the league’s zone, else 7 PM', () => {
    expect(puckDrop({ startsAt: new Date('2026-12-12T23:30:00Z'), date: '2026-12-12', time: '19:00' }, TZ)).toBe(at('2026-12-12T23:30:00Z'));
    expect(puckDrop({ startsAt: null, date: '2026-12-12', time: '19:30' }, TZ)).toBe(at('2026-12-13T00:30:00Z'));
    expect(puckDrop({ startsAt: null, date: '2026-07-12', time: '19:30:00' }, TZ)).toBe(at('2026-07-12T23:30:00Z'));
    expect(puckDrop({ startsAt: null, date: '2026-12-12', time: null }, TZ)).toBe(at('2026-12-13T00:00:00Z'));
  });

  it('end: when a final game was made final, kept between 30 minutes and 4½ hours after puck drop', () => {
    const base = { id: 1, date: '2026-12-12', time: '19:00', startsAt: new Date('2026-12-13T00:00:00Z') };
    const start = at('2026-12-13T00:00:00Z');
    expect(gameEnd({ ...base, status: 'final', officialAt: new Date(start + 2.5 * HOUR) }, TZ)).toBe(start + 2.5 * HOUR);
    expect(gameEnd({ ...base, status: 'final', officialAt: new Date(start + 10 * MIN) }, TZ)).toBe(start + 30 * MIN);
    expect(gameEnd({ ...base, status: 'final', officialAt: null, updatedAt: new Date(start + 3 * 24 * HOUR) }, TZ)).toBe(start + 4.5 * HOUR);
    expect(gameEnd({ ...base, status: 'scheduled' }, TZ)).toBe(start + 3.5 * HOUR);
    expect(toCandidate({ ...base, status: 'live' }, TZ)).toEqual({ id: 1, status: 'live', start, end: start + 3.5 * HOUR });
  });
});

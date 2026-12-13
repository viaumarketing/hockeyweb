import { describe, expect, it } from 'vitest';
import { computeSuspension, flaggedPenalty, gameNote, type ScheduleGame, type SuspensionRow } from '@/lib/people/suspensions';

const TZ = 'America/Toronto';

function row(over: Partial<SuspensionRow> = {}): SuspensionRow {
  return {
    id: 1, teamId: 1, playerId: 10, staffId: null, personType: 'player', personName: 'Alex Roy', personRole: null,
    gameId: 100, eventId: null, infraction: 'Match penalty', kind: 'games', games: 2, startDate: '2026-01-10',
    endDate: null, servedAdjust: 0, status: 'active', endedAt: null, endNote: null, public: true, seasonId: 1,
    notes: null, createdAt: new Date('2026-01-10T23:00:00Z'), ...over,
  };
}

const g = (id: number, date: string, status = 'scheduled'): ScheduleGame => ({
  id, date, time: '19:30', status, startsAt: new Date(`${date}T19:30:00-05:00`),
});

/** Team 1 played the incident game (100) on Jan 10; team 2 is the team a trade sends the player to. */
function schedule(final: number[] = [100, 101]) {
  const mark = (x: ScheduleGame) => ({ ...x, status: final.includes(x.id) || final.includes(-1) ? 'final' : x.status });
  return new Map<number, ScheduleGame[]>([
    [1, [g(99, '2026-01-08'), g(100, '2026-01-10'), g(101, '2026-01-12'), g(102, '2026-01-15'), g(103, '2026-01-20')].map(mark)],
    [2, [g(201, '2026-01-14'), g(202, '2026-01-18'), g(203, '2026-01-22')].map(mark)],
  ]);
}

describe('computeSuspension: a number of games', () => {
  it('covers the team’s next games, never the game it happened in', () => {
    const s = computeSuspension(row(), schedule(), [], '2026-01-13', TZ);
    expect(s.covered.map(x => x.id)).toEqual([101, 102]);
    expect(s.covered.map(x => x.nth)).toEqual([1, 2]);
    expect(s.served).toBe(1);
    expect(s.remaining).toBe(1);
    expect(s.state).toBe('active');
    expect(s.current).toBe(true);
    expect(s.progressText).toBe('1 of 2 served · 1 to go');
    expect(s.lengthText).toBe('2 games');
  });

  it('is served once enough of those games are final', () => {
    const s = computeSuspension(row(), schedule([100, 101, 102]), [], '2026-01-16', TZ);
    expect(s.state).toBe('served');
    expect(s.current).toBe(false);
    expect(s.progressText).toBe('Served (2 of 2)');
  });

  it('counts games served elsewhere first', () => {
    const s = computeSuspension(row({ games: 3, servedAdjust: 2 }), schedule(), [], '2026-01-13', TZ);
    expect(s.covered.map(x => [x.id, x.nth])).toEqual([[101, 3]]);
    expect(s.served).toBe(3);
    expect(s.state).toBe('served');
    expect(gameNote(s, 3)).toBe('Game 3 of 3');
  });

  it('starts soon when its first day is still to come', () => {
    const s = computeSuspension(row({ startDate: '2026-01-14', gameId: null }), schedule(), [], '2026-01-13', TZ);
    expect(s.state).toBe('upcoming');
    expect(s.current).toBe(true);
    expect(s.covered.map(x => x.id)).toEqual([102, 103]);
  });

  it('carries over when the schedule runs out of games', () => {
    const s = computeSuspension(row({ games: 5 }), schedule(), [], '2026-01-13', TZ);
    expect(s.covered.map(x => x.id)).toEqual([101, 102, 103]);
    expect(s.carriesOver).toBe(true);
    expect(computeSuspension(row(), schedule(), [], '2026-01-13', TZ).carriesOver).toBe(false);
  });

  it('follows the player to a new team after a trade', () => {
    const s = computeSuspension(row({ games: 3 }), schedule(), [{ teamId: 2, fromDate: '2026-01-13' }], '2026-01-13', TZ);
    expect(s.covered.map(x => [x.id, x.teamId])).toEqual([[101, 1], [201, 2], [202, 2]]);
    expect(s.servingTeamId).toBe(2);
    expect(s.moves).toEqual([{ teamId: 2, fromDate: '2026-01-13' }]);
  });

  it('a trade on its first day replaces the first team', () => {
    const s = computeSuspension(row(), schedule(), [{ teamId: 2, fromDate: '2026-01-10' }], '2026-01-13', TZ);
    expect(s.covered.map(x => x.id)).toEqual([201, 202]);
  });

  it('lifted: only the games that started before it was lifted count', () => {
    const s = computeSuspension(
      row({ games: 3, status: 'lifted', endedAt: new Date('2026-01-14T17:00:00Z') }), schedule(), [], '2026-01-16', TZ,
    );
    expect(s.covered.map(x => x.id)).toEqual([101]);
    expect(s.state).toBe('lifted');
    expect(s.current).toBe(false);
    expect(s.progressText).toBe('Lifted after 1 of 3');
  });

  it('rescinded: covers nothing', () => {
    const s = computeSuspension(row({ status: 'rescinded' }), schedule(), [], '2026-01-13', TZ);
    expect(s.covered).toEqual([]);
    expect(s.state).toBe('rescinded');
    expect(s.progressText).toBe('Rescinded');
  });
});

describe('computeSuspension: until a date, and indefinite', () => {
  it('a date suspension covers every game through its last day', () => {
    const s = computeSuspension(row({ kind: 'date', games: null, endDate: '2026-01-15' }), schedule(), [], '2026-01-13', TZ);
    expect(s.covered.map(x => x.id)).toEqual([101, 102]);
    expect(s.state).toBe('active');
    expect(s.remaining).toBeNull();
    expect(s.lengthText).toMatch(/^Through Jan 15/);
    expect(s.progressText).toBe('1 game missed so far');
    expect(computeSuspension(row({ kind: 'date', games: null, endDate: '2026-01-15' }), schedule(), [], '2026-01-16', TZ).state).toBe('served');
  });

  it('an indefinite one runs until the league lifts it', () => {
    const s = computeSuspension(row({ kind: 'indefinite', games: null }), schedule([-1]), [], '2026-01-25', TZ);
    expect(s.covered.map(x => x.id)).toEqual([101, 102, 103]);
    expect(s.state).toBe('active');
    expect(s.lengthText).toBe('Indefinite');
    expect(s.progressText).toBe('3 games missed so far · until the league lifts it');
  });

  it('names team staff with their role', () => {
    const s = computeSuspension(row({ personType: 'staff', playerId: null, staffId: 4, personName: 'Pat Moore', personRole: 'Assistant coach' }), schedule(), [], '2026-01-13', TZ);
    expect(s.who).toBe('Pat Moore (Assistant coach)');
  });
});

describe('flaggedPenalty', () => {
  it('flags match penalties and game misconducts whatever their length', () => {
    expect(flaggedPenalty({ infraction: 'Match Penalty', pim: 5 }, false, 20)).toBe(true);
    expect(flaggedPenalty({ infraction: 'Game Misconduct', pim: 10 }, false, 20)).toBe(true);
    expect(flaggedPenalty({ infraction: 'Gross misconduct', pim: 10 }, false, 0)).toBe(true);
  });
  it('flags long penalties and the ones marked for review', () => {
    expect(flaggedPenalty({ infraction: 'Misconduct', pim: 10 }, false, 20)).toBe(false);
    expect(flaggedPenalty({ infraction: 'Fighting', pim: 20 }, false, 20)).toBe(true);
    expect(flaggedPenalty({ infraction: 'Fighting', pim: 5 }, true, 20)).toBe(true);
    expect(flaggedPenalty({ infraction: 'Roughing', pim: 25 }, false, 0)).toBe(false);
  });
});

import { describe, expect, it } from 'vitest';
import { describe as describeChanges, settingsDetails, whereFrom, type Change, type Data, type Names } from '@/lib/people/history-text';

const rows: Record<string, Record<string, Data>> = {
  teams: { 1: { id: 1, city: 'Toronto', name: 'Blues', abbr: 'TOR' } },
  players: { 10: { id: 10, first_name: 'Alex', last_name: 'Roy' } },
  suspensions: { 5: { id: 5, person_name: 'Alex Roy' } },
  sponsors: { 1: { id: 1, name: 'Northshore Credit Union' }, 2: { id: 2, name: 'Blue Line Sports' } },
  leagues: { 1: { id: 1, name: 'Test League' } },
};
const N: Names = { base: '/office/test', tz: 'America/Toronto', periods: 3, get: (t, id) => rows[t]?.[String(id)] ?? null };

let nextId = 1;
function change(over: Partial<Change> & Pick<Change, 'table' | 'op' | 'txId' | 'at'>): Change {
  return {
    id: nextId++, userId: 7, actorName: 'Dana Whitfield', actorRole: 'admin', via: 'office: discipline', rowId: '1',
    gameId: null, playerId: null, teamId: null, seasonId: null, old: null, new: null, ...over,
  };
}

describe('change history in words', () => {
  const t1 = new Date('2026-01-10T15:00:00Z'), t2 = new Date('2026-01-11T15:00:00Z'), t3 = new Date('2026-01-12T15:00:00Z');
  const changes = [
    change({
      table: 'suspensions', op: 'insert', txId: 100, at: t1, rowId: '5',
      new: { id: 5, team_id: 1, player_id: 10, person_name: 'Alex Roy', kind: 'games', games: 2, infraction: 'Match penalty', start_date: '2026-01-10', served_adjust: 0 },
    }),
    change({ table: 'leagues', op: 'update', txId: 101, at: t2, via: 'office: rules', old: { settings: { reviewMinutes: 25 } }, new: { settings: {} } }),
    change({ table: 'sponsors', op: 'update', txId: 102, at: t3, via: 'office: sponsors', rowId: '1', old: { sort_order: 2 }, new: { sort_order: 1 } }),
    change({ table: 'sponsors', op: 'update', txId: 102, at: t3, via: 'office: sponsors', rowId: '2', old: { sort_order: 1 }, new: { sort_order: 2 } }),
  ];
  const saves = describeChanges(changes, N);

  it('groups each save, newest first', () => {
    expect(saves.map(s => s.lines.map(l => l.text))).toEqual([
      ['Changed the order of the sponsors'],
      ['Changed the league’s rules'],
      ['Suspended Alex Roy (TOR) for 2 games: Match penalty'],
    ]);
    expect(saves[2].who).toBe('Dana Whitfield');
  });

  it('says what a setting was and what it became', () => {
    expect(saves[1].lines[0].details).toContainEqual(expect.objectContaining({ label: 'Penalty minutes that need a review', from: '25', to: '20' }));
    expect(settingsDetails({ clinch: { show: false } }, {})).toContainEqual(expect.objectContaining({ from: 'off', to: 'on' }));
    expect(settingsDetails({ points: { win: 2 } }, { points: { win: 2 } })).toEqual([]);
  });

  it('links to the thing changed and leaves out empty details', () => {
    const line = saves[2].lines[0];
    expect(line.href).toBe('/office/test/discipline/suspensions/5');
    expect(line.details.map(d => d.label)).not.toContain('Games served elsewhere');
  });

  it('names where a change was made', () => {
    expect(whereFrom('office: discipline')).toBe('Discipline');
    expect(whereFrom('console')).toBe('the scorekeeping console');
  });
});

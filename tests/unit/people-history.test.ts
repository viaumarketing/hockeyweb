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

describe('change history of the round-3 features', () => {
  const more: Record<string, Record<string, Data>> = {
    ...rows,
    teams: { 1: rows.teams[1], 2: { id: 2, city: 'Ottawa', name: 'Owls', abbr: 'OTT' } },
    players: { 10: rows.players[10], 11: { id: 11, first_name: 'Sam', last_name: 'Lee' } },
    games: { 50: { id: 50, date: '2026-01-09', home_team_id: 1, away_team_id: 2, status: 'final' } },
    officials: { 3: { id: 3, first_name: 'Pat', last_name: 'Gagnon' } },
    photo_albums: { 8: { id: 8, title: 'Opening night' } },
    ballots: { 4: { id: 4, title: 'All-stars', groups: [{ id: 'f', label: 'Forwards', picks: 3 }] } },
    suspension_rules: { 2: { id: 2, name: 'Third fighting major' } },
    cameras: { 6: { id: 6, name: 'North Arena camera' } },
  };
  const M: Names = { ...N, get: (t, id) => more[t]?.[String(id)] ?? null };
  const at = new Date('2026-02-01T15:00:00Z');
  const one = (c: Partial<Change> & Pick<Change, 'table' | 'op'>, tx = 900 + nextId) => describeChanges([change({ txId: tx, at, ...c })], M)[0]?.lines ?? [];

  it('describes lineups sent by a team and used at the console', () => {
    const sent = one({ table: 'lineup_submissions', op: 'insert', via: 'office: lineups', rowId: '50:1', gameId: 50, teamId: 1, new: { game_id: 50, team_id: 1, players: [{ playerId: 10 }, { playerId: 11 }], submitted_at: '2026-01-09T22:00:00Z' } });
    expect(sent[0].text).toBe('Sent the Toronto Blues lineup for OTT at TOR, Fri, Jan 9');
    expect(sent[0].details).toContainEqual(expect.objectContaining({ label: 'Players', to: '2 players' }));
    const again = one({ table: 'lineup_submissions', op: 'update', via: 'office: lineups', rowId: '50:1', gameId: 50, teamId: 1, old: { players: [{ playerId: 10 }] }, new: { players: [{ playerId: 10 }, { playerId: 11 }] } });
    expect(again[0].text).toBe('Sent the Toronto Blues lineup again for OTT at TOR, Fri, Jan 9');
    expect(again[0].details).toContainEqual(expect.objectContaining({ label: 'Added', to: 'Sam Lee' }));
    const used = one({ table: 'lineup_submissions', op: 'update', via: 'console: game 50', rowId: '50:1', gameId: 50, teamId: 1, old: { applied_at: null }, new: { applied_at: '2026-01-09T23:00:00Z', applied_by: 7 } });
    expect(used[0].text).toBe('Put the Toronto Blues lineup on the game sheet of OTT at TOR, Fri, Jan 9');
  });

  it('names the official paid for a game from the row id', () => {
    const paid = one({ table: 'game_officials', op: 'update', via: 'office: officials/pay', rowId: '50:3', gameId: 50, old: { paid_at: null, fee: null }, new: { paid_at: '2026-01-20T15:00:00Z', fee: 4500 } });
    expect(paid[0].text).toBe('Marked Pat Gagnon paid for OTT at TOR, Fri, Jan 9');
    expect(paid[0].details).toContainEqual(expect.objectContaining({ label: 'Fee', to: '$45.00' }));
    expect(whereFrom('office: officials/pay')).toBe('Officials');
    expect(whereFrom('my officiating')).toBe('their officials’ page');
  });

  it('describes automatic suspensions confirmed by the office', () => {
    const rule = one({ table: 'suspension_rules', op: 'update', via: 'office: discipline/rules', rowId: '2', old: { active: true }, new: { active: false } });
    expect(rule[0].text).toBe('Turned off the automatic suspension rule “Third fighting major”');
    const ok = one({ table: 'suspensions', op: 'update', rowId: '5', old: { status: 'pending', public: false }, new: { status: 'active', public: true } });
    expect(ok[0].text).toBe('Confirmed Alex Roy’s automatic suspension');
  });

  it('puts the photos of one upload and the players of one group on one line', () => {
    const lines = describeChanges([
      change({ table: 'photos', op: 'insert', txId: 990, at, via: 'office: photos/8', rowId: '20', new: { id: 20, album_id: 8, caption: null } }),
      change({ table: 'photos', op: 'insert', txId: 990, at, via: 'office: photos/8', rowId: '21', new: { id: 21, album_id: 8, caption: 'Puck drop' } }),
      change({ table: 'ballot_candidates', op: 'insert', txId: 991, at, via: 'office: fan voting', rowId: '10', playerId: 10, new: { ballot_id: 4, group_id: 'f', player_id: 10 } }),
      change({ table: 'ballot_candidates', op: 'insert', txId: 991, at, via: 'office: fan voting', rowId: '11', playerId: 11, new: { ballot_id: 4, group_id: 'f', player_id: 11 } }),
    ], M).map(s => s.lines.map(l => l.text));
    expect(lines).toContainEqual(['Uploaded 2 photos to “Opening night”']);
    expect(lines).toContainEqual(['Listed Alex Roy and Sam Lee in Forwards on “All-stars”']);
    expect(whereFrom('office: fan voting')).toBe('Fan voting');
  });

  it('says which part of the rules changed', () => {
    const fees = one({ table: 'leagues', op: 'update', via: 'office: officials/pay', rowId: '1', old: { settings: {} }, new: { settings: { officiating: { fees: { referee: { regular: 5000 } } } } } });
    expect(fees[0].text).toBe('Changed the officials’ fees');
    expect(fees[0].details).toContainEqual(expect.objectContaining({ label: 'Referee fee, regular season', to: '$50.00' }));
    const fans = one({ table: 'leagues', op: 'update', via: 'office: fan voting', rowId: '1', old: { settings: {} }, new: { settings: { fanVote: { game: true, hours: 24 } } } });
    expect(fans[0].text).toBe('Turned the fans’ player of the game on (open 24 hours after each game)');
  });

  it('keeps personal details of a registration out of the history', () => {
    const lines = one({ table: 'registrations', op: 'update', via: 'office: registration/1/2', rowId: '2', old: { status: 'submitted', answers: { allergies: 'none' } }, new: { status: 'approved', answers: { allergies: 'peanuts' }, team_id: 1 } });
    expect(lines[0].text).toMatch(/^Approved the registration of /);
    expect(lines[0].details.map(d => d.label)).toEqual(['Placed on']);
  });

  it('says what sends a camera’s picture', () => {
    const lines = one({ table: 'cameras', op: 'update', via: 'office: video', rowId: '6', old: { source: null }, new: { source: 'spiideo' } });
    expect(lines[0].details).toContainEqual(expect.objectContaining({ label: 'What sends the picture', from: 'not said', to: 'a Spiideo camera' }));
    // other tables keep their source out of the history
    const media = one({ table: 'media_files', op: 'update', via: 'office: media', rowId: '6', old: { source: 'upload' }, new: { source: 'import' } });
    expect(media.flatMap(l => l.details).map(d => d.label)).not.toContain('Source');
  });
});

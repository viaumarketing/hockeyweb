// Which players may not play in a game: other modules (the game sheet, the scorekeeping console)
// ask suspendedPlayerIds before they list a lineup.
import { beforeAll, describe, expect, it } from 'vitest';
import { dbAvailable, truncateAll } from '../../helpers/db';

const ok = await dbAvailable();

describe.skipIf(!ok)('suspensions against the schedule', () => {
  let ids: (gameId: number) => Promise<Set<number>>;
  let invalidate: () => void;
  let query: (sql: string) => Promise<unknown>;

  beforeAll(async () => {
    await truncateAll();
    const { pool } = await import('@/db');
    const { suspendedPlayerIds } = await import('@/lib/people/discipline');
    const { invalidateLeague } = await import('@/lib/cache');
    query = sql => pool.query(sql);
    ids = gameId => suspendedPlayerIds(1, gameId);
    invalidate = () => invalidateLeague(1);
    await pool.query(`
      insert into leagues (id, slug, name, abbreviation) values (1, 'test-league', 'Test League', 'TL');
      insert into teams (id, league_id, slug, city, name, abbr) values (1, 1, 'aces', 'Alpha', 'Aces', 'AAA'), (2, 1, 'bears', 'Beta', 'Bears', 'BBB');
      insert into seasons (id, league_id, name) values (1, 1, 'This season');
      insert into players (id, league_id, first_name, last_name) values (1, 1, 'Alex', 'Roy'), (2, 1, 'Sam', 'Lee'), (3, 1, 'Pat', 'Moore');
      insert into games (id, league_id, season_id, date, time, home_team_id, away_team_id, status, game_type) values
        (10, 1, 1, current_date - 6, '19:30', 1, 2, 'final', 'regular'),
        (11, 1, 1, current_date - 3, '19:30', 2, 1, 'final', 'regular'),
        (12, 1, 1, current_date + 2, '19:30', 1, 2, 'postponed', 'regular'),
        (13, 1, 1, current_date + 3, '19:30', 1, 2, 'scheduled', 'exhibition'),
        (14, 1, 1, current_date + 4, '19:30', 2, 1, 'scheduled', 'regular'),
        (15, 1, 1, current_date + 8, '19:30', 1, 2, 'scheduled', 'regular');
      insert into suspensions (id, league_id, season_id, team_id, person_type, player_id, person_name, game_id, infraction, kind, games, start_date, status) values
        (1, 1, 1, 1, 'player', 1, 'Alex Roy', 10, 'Match penalty', 'games', 2, current_date - 6, 'active'),
        (2, 1, 1, 2, 'player', 2, 'Sam Lee', 10, 'Game misconduct', 'games', 1, current_date - 6, 'rescinded'),
        (3, 1, 1, 2, 'player', 3, 'Pat Moore', null, 'Abuse of officials', 'indefinite', null, current_date - 1, 'active');
    `);
  });

  it('skips the incident game, postponed games and exhibitions', async () => {
    expect([...await ids(10)]).toEqual([]);
    expect([...await ids(11)]).toEqual([1]); // game 1 of 2, served
    expect([...await ids(12)]).toEqual([]); // postponed
    expect([...await ids(13)]).toEqual([]); // exhibition
    expect([...await ids(14)].sort()).toEqual([1, 3]); // game 2 of 2; the indefinite one
    expect([...await ids(15)]).toEqual([3]);
  });

  it('follows changes once the league’s cache is cleared', async () => {
    await query('update suspensions set games = 3 where id = 1');
    await query(`update suspensions set status = 'lifted', ended_at = now() - interval '1 hour' where id = 3`);
    invalidate();
    expect([...await ids(15)]).toEqual([1]);
    expect([...await ids(14)]).toEqual([1]);
  });
});

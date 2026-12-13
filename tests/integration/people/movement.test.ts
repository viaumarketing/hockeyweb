// Trades and waivers against the database: approving a trade moves the players (roster entries,
// roster moves, the rights a team holds and the rest of a suspension), undoing it puts everything
// back, and the waivers job sends closed waivers to the league or releases the player.
import { beforeAll, describe, expect, it } from 'vitest';
import { dbAvailable, truncateAll } from '../../helpers/db';

const ok = await dbAvailable();
const abbr = (id: number) => ['', 'AAA', 'BBB', 'CCC'][id] ?? `T${id}`;

describe.skipIf(!ok)('trades and waivers', () => {
  let q: <R = Record<string, unknown>>(sql: string) => Promise<R[]>;
  let first: Awaited<ReturnType<typeof approve>>;

  beforeAll(async () => {
    await truncateAll();
    const { pool } = await import('@/db');
    q = async sql => (await pool.query(sql)).rows;
    await pool.query(`
      insert into leagues (id, slug, name, abbreviation) values (1, 'test-league', 'Test League', 'TL');
      insert into users (id, email, name) values (1, 'office@example.test', 'Office');
      insert into teams (id, league_id, slug, city, name, abbr) values (1, 1, 'aces', 'Alpha', 'Aces', 'AAA'), (2, 1, 'bears', 'Beta', 'Bears', 'BBB'), (3, 1, 'cats', 'Gamma', 'Cats', 'CCC');
      insert into seasons (id, league_id, name, is_current) values (1, 1, 'This season', true);
      insert into players (id, league_id, first_name, last_name, position) values
        (1, 1, 'Alex', 'Roy', 'C'), (2, 1, 'Sam', 'Lee', 'D'), (3, 1, 'Pat', 'Moore', 'LW'), (4, 1, 'Max', 'Hill', 'G');
      insert into roster_entries (id, league_id, season_id, team_id, player_id, number, status, letter) values
        (1, 1, 1, 1, 1, '9', 'active', 'C'), (2, 1, 1, 1, 3, '12', 'active', null), (3, 1, 1, 2, 2, '9', 'active', 'A'), (4, 1, 1, 2, 4, '30', 'active', null);
      insert into player_lists (id, league_id, name, slug, kind) values (1, 1, 'Protected list', 'protected', 'protected');
      insert into list_entries (id, league_id, list_id, team_id, player_id, first_name, last_name) values
        (1, 1, 1, 1, 1, null, null), (2, 1, 1, 2, null, 'Kim', 'Prospect');
      insert into suspensions (id, league_id, season_id, team_id, person_type, player_id, person_name, infraction, kind, games, start_date, status) values
        (1, 1, 1, 1, 'player', 1, 'Alex Roy', 'Match penalty', 'games', 3, current_date - 2, 'active');
      insert into trades (id, league_id, status, season_id) values (1, 1, 'league', 1);
      insert into trade_items (trade_id, from_team_id, to_team_id, kind, player_id, entry_id, description) values
        (1, 1, 2, 'player', 1, null, 'C Alex Roy'), (1, 2, 1, 'player', 2, null, 'D Sam Lee'), (1, 2, 1, 'list', null, 2, 'Rights to Kim Prospect (Protected list)');
      select setval(pg_get_serial_sequence('roster_entries', 'id'), 100);
    `);
  });

  const rosters = () => q<{ team_id: number; player_id: number; number: string | null; status: string; letter: string | null }>(
    'select team_id, player_id, number, status, letter from roster_entries order by player_id, team_id');
  const rights = () => q<{ id: number; team_id: number }>('select id, team_id from list_entries order by id');

  async function approve() {
    const { db } = await import('@/db');
    const { executeTrade, getTrade } = await import('@/lib/people/trades');
    const t = (await getTrade(1, 1))!;
    const serving = new Map([[1, { suspensionId: 1, teamId: 1 }]]);
    return { t, done: await db.transaction(tx => executeTrade(tx, 1, 1, t.items, '2026-12-01', 1, serving, abbr)) };
  }

  it('moves every player, right and suspension on approval', async () => {
    const before = await rosters();
    first = await approve();
    expect(await rosters()).toEqual([
      { team_id: 1, player_id: 1, number: '9', status: 'traded', letter: null },
      // Sam Lee still wore 9 for the Bears when Alex Roy got there
      { team_id: 2, player_id: 1, number: null, status: 'active', letter: null },
      { team_id: 1, player_id: 2, number: '9', status: 'active', letter: null },
      { team_id: 2, player_id: 2, number: '9', status: 'traded', letter: null },
      before[2], before[3],
    ].sort((a, b) => a.player_id - b.player_id || a.team_id - b.team_id));
    expect(await q('select team_id, player_id, kind, other_team_id, date::text from roster_moves order by player_id')).toEqual([
      { team_id: 2, player_id: 1, kind: 'moved', other_team_id: 1, date: '2026-12-01' },
      { team_id: 1, player_id: 2, kind: 'moved', other_team_id: 2, date: '2026-12-01' },
    ]);
    // the Aces' rights to Alex Roy went with him; the traded rights to Kim Prospect went to the Aces
    expect(await rights()).toEqual([{ id: 1, team_id: 2 }, { id: 2, team_id: 1 }]);
    expect(await q('select suspension_id, team_id, from_date::text from suspension_moves')).toEqual([{ suspension_id: 1, team_id: 2, from_date: '2026-12-01' }]);
    expect(first.done.moves).toHaveLength(2);
  });

  it('refuses to move a player the team no longer has', async () => {
    const { TradeError } = await import('@/lib/people/trades');
    await expect(approve()).rejects.toBeInstanceOf(TradeError);
    await expect(approve()).rejects.toThrow('AAA no longer has that player on its roster.');
  });

  it('undoes the trade while nothing has moved since', async () => {
    const { db } = await import('@/db');
    const { revertTrade, undoProblem } = await import('@/lib/people/trades');
    const { t, done } = first;
    expect(await undoProblem(db, t, done)).toBeNull();
    await db.transaction(tx => revertTrade(tx, done));
    expect(await rosters()).toEqual([
      { team_id: 1, player_id: 1, number: '9', status: 'active', letter: 'C' },
      { team_id: 2, player_id: 2, number: '9', status: 'active', letter: 'A' },
      { team_id: 1, player_id: 3, number: '12', status: 'active', letter: null },
      { team_id: 2, player_id: 4, number: '30', status: 'active', letter: null },
    ]);
    expect(await q('select id from roster_moves')).toEqual([]);
    expect(await rights()).toEqual([{ id: 1, team_id: 1 }, { id: 2, team_id: 2 }]);
    expect(await q('select * from suspension_moves')).toEqual([]);
  });

  it('won’t undo once a player in it has moved again', async () => {
    const { db } = await import('@/db');
    const { undoProblem } = await import('@/lib/people/trades');
    const { t, done } = await approve();
    expect(await undoProblem(db, t, done)).toBeNull();
    await q("update roster_entries set status = 'released' where team_id = 2 and player_id = 1");
    expect(await undoProblem(db, t, done)).toBe('A player in this trade has moved since. Undo that first, or fix the rosters by hand.');
    await q('delete from list_entries where id = 2');
    await q("update roster_entries set status = 'active' where team_id = 2 and player_id = 1");
    expect(await undoProblem(db, t, done)).toBe('Rights in this trade have been released since.');
  });

  it('closes waivers: to the league with claims, released without', async () => {
    const { settleWaivers } = await import('@/lib/people/waivers');
    await q(`
      insert into list_entries (id, league_id, list_id, team_id, first_name, last_name) values
        (10, 1, 1, 3, 'Ned', 'Nobody'), (11, 1, 1, 3, 'Cal', 'Claimed'), (12, 1, 1, 3, 'Fay', 'Future');
      insert into waivers (id, league_id, entry_id, list_id, team_id, first_name, last_name, placed_at, clears_at, status) values
        (1, 1, 10, 1, 3, 'Ned', 'Nobody', now() - interval '3 days', now() - interval '1 hour', 'on'),
        (2, 1, 11, 1, 3, 'Cal', 'Claimed', now() - interval '3 days', now() - interval '1 hour', 'on'),
        (3, 1, 12, 1, 3, 'Fay', 'Future', now() - interval '1 hour', now() + interval '2 days', 'on'),
        (4, 1, null, 1, 3, 'Gus', 'Gone', now() - interval '1 hour', now() + interval '2 days', 'on');
      insert into waiver_claims (waiver_id, team_id) values (2, 1), (2, 2), (4, 1);
    `);
    expect(await settleWaivers(1)).toEqual([1]);
    expect(await q('select id, status, note from waivers order by id')).toEqual([
      { id: 1, status: 'cleared', note: null },
      { id: 2, status: 'decide', note: null },
      { id: 3, status: 'on', note: null },
      { id: 4, status: 'cancelled', note: 'The player was no longer on the list' },
    ]);
    expect((await q<{ id: number }>('select id from list_entries where id >= 10 order by id')).map(r => r.id)).toEqual([11, 12]);
    expect(await q('select waiver_id, team_id, status from waiver_claims order by waiver_id, team_id')).toEqual([
      { waiver_id: 2, team_id: 1, status: 'pending' }, { waiver_id: 2, team_id: 2, status: 'pending' }, { waiver_id: 4, team_id: 1, status: 'closed' },
    ]);
    // nothing more to do
    expect(await settleWaivers(null)).toEqual([]);
  });
});

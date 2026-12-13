// Team managers in the league office: proposing and answering trades, claiming players off waivers,
// and keeping their own team's part of a player list, against a real database. Also the league's
// extras on lists: over the size limit, a spreadsheet import, a profile for an outside player, an
// affiliate call-up and moving an entry to another team.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { dbAvailable, truncateAll } from '../../helpers/db';

// audited() reads the request's address: there is no request in a test
vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));

const ok = await dbAvailable();
const abbr = (id: number) => ['', 'AAA', 'BBB', 'CCC'][id] ?? `T${id}`;
const full = (id: number) => ['', 'Alpha Aces', 'Beta Bears', 'Gamma Cats'][id] ?? `team ${id}`;

describe.skipIf(!ok)('team managers in the office', async () => {
  const { pool } = await import('@/db');
  const { getLeagueById } = await import('@/lib/leagues');
  const trades = await import('@/lib/people/trades');
  const waivers = await import('@/lib/people/waivers');
  const lists = await import('@/lib/people/lists');
  const edit = await import('@/lib/people/list-edit');
  type TeamsOffice = import('@/lib/people/context').TeamsOffice;
  const q = async <R = Record<string, unknown>>(sql: string) => (await pool.query(sql)).rows as R[];

  let admin: TeamsOffice;
  let aces: TeamsOffice;
  let bears: TeamsOffice;

  beforeAll(async () => {
    await truncateAll();
    await pool.query(`
      insert into leagues (id, slug, name, abbreviation, timezone) values (1, 'test-league', 'Test League', 'TL', 'UTC');
      insert into users (id, email, name) values (1, 'office@example.test', 'Office'), (2, 'aces@example.test', 'Aces GM'), (3, 'bears@example.test', 'Bears GM');
      insert into teams (id, league_id, slug, city, name, abbr) values (1, 1, 'aces', 'Alpha', 'Aces', 'AAA'), (2, 1, 'bears', 'Beta', 'Bears', 'BBB'), (3, 1, 'cats', 'Gamma', 'Cats', 'CCC');
      insert into seasons (id, league_id, name, is_current) values (1, 1, 'This season', true);
      insert into players (id, league_id, first_name, last_name, search_name, position) values
        (1, 1, 'Alex', 'Roy', 'alex roy', 'C'), (2, 1, 'Sam', 'Lee', 'sam lee', 'D'), (3, 1, 'Pat', 'Moore', 'pat moore', 'LW');
      insert into roster_entries (id, league_id, season_id, team_id, player_id, number, status) values
        (1, 1, 1, 1, 1, '9', 'active'), (2, 1, 1, 2, 2, '4', 'active');
      insert into player_lists (id, league_id, name, slug, kind, max_size, exclusive, team_editable, locked) values
        (1, 1, 'Protected list', 'protected', 'protected', 2, true, true, false),
        (2, 1, 'Affiliate list', 'affiliate', 'affiliate', null, false, false, false);
      insert into list_entries (id, league_id, list_id, team_id, player_id, first_name, last_name, birthdate) values
        (1, 1, 1, 2, null, 'Kim', 'Prospect', '2010-05-01');
      insert into waivers (id, league_id, entry_id, list_id, team_id, season_id, first_name, last_name, placed_at, clears_at, status) values
        (1, 1, 1, 1, 2, 1, 'Kim', 'Prospect', now(), now() + interval '2 days', 'on');
      select setval(pg_get_serial_sequence('players', 'id'), 100);
      select setval(pg_get_serial_sequence('roster_entries', 'id'), 100);
      select setval(pg_get_serial_sequence('list_entries', 'id'), 100);
      select setval(pg_get_serial_sequence('waivers', 'id'), 100);
    `);
    const league = (await getLeagueById(1))!;
    const viewer = (id: number, name: string) => ({ id, email: `${id}@example.test`, name, platformRole: null, emailVerified: true, twoStepOn: false, memberships: [], impersonatorId: null });
    admin = { league, viewer: viewer(1, 'Office'), base: '/office/test-league', isAdmin: true, teamIds: [] };
    aces = { league, viewer: viewer(2, 'Aces GM'), base: '/office/test-league', isAdmin: false, teamIds: [1] };
    bears = { league, viewer: viewer(3, 'Bears GM'), base: '/office/test-league', isAdmin: false, teamIds: [2] };
  });

  describe('trades', () => {
    const draft = {
      teamIds: [1, 2],
      items: [
        { kind: 'player' as const, fromTeamId: 1, toTeamId: 2, playerId: 1 },
        { kind: 'player' as const, fromTeamId: 2, toTeamId: 1, playerId: 2 },
      ],
      notes: null,
    };

    it('needs the manager’s own team in it', async () => {
      expect(await trades.proposeTrade(aces, draft, 2, abbr)).toHaveProperty('error');
      expect(await trades.proposeTrade(aces, draft, null, abbr)).toHaveProperty('error');
      expect(await trades.proposeTrade(aces, { ...draft, teamIds: [2, 3], items: [{ kind: 'other', fromTeamId: 2, toTeamId: 3, description: 'Cash' }] }, 1, abbr))
        .toEqual({ error: 'Your team has to be in the trade.' });
    });

    it('goes from the proposing team to the other team, then to the league', async () => {
      const r = await trades.proposeTrade(aces, draft, 1, abbr);
      expect(r).toHaveProperty('id');
      const id = (r as { id: number }).id;
      let t = (await trades.getTrade(1, id))!;
      expect(t).toMatchObject({ status: 'pending', proposedByTeamId: 1, createdBy: 2 });
      expect(t.teams.map(x => [x.teamId, x.status])).toEqual([[1, 'accepted'], [2, 'pending']]);
      expect(t.items.map(i => i.description)).toEqual(['C Alex Roy', 'D Sam Lee']);

      // the Aces can't answer for the Bears, nor answer twice; the Bears see it
      expect(await trades.answerTradeFor(aces, id, 2, true, full)).toEqual({ error: 'You can only answer for your own team.' });
      expect(await trades.answerTradeFor(aces, id, 1, true, full)).toEqual({ error: 'That team has answered already.' });
      expect(trades.seesTrade(bears, t)).toBe(true);
      expect(trades.seesTrade({ ...bears, teamIds: [3] }, t)).toBe(false);

      expect(await trades.answerTradeFor(bears, id, 2, true, full)).toMatchObject({ ok: expect.stringMatching(/waits for the league/) });
      t = (await trades.getTrade(1, id))!;
      expect(t.status).toBe('league');
      expect(t.teams.find(x => x.teamId === 2)).toMatchObject({ status: 'accepted' });

      // only the team that proposed it (or the league) withdraws it
      expect(await trades.withdrawTradeAs(bears, id)).toHaveProperty('error');
      expect(await trades.withdrawTradeAs(aces, id)).toEqual({ id, ok: 'Trade withdrawn.' });
      expect((await trades.getTrade(1, id))!.status).toBe('cancelled');
    });

    it('ends when the other team turns it down', async () => {
      const r = await trades.proposeTrade(bears, { ...draft, notes: 'For depth' }, 2, abbr) as { id: number };
      expect(await trades.answerTradeFor(aces, r.id, 1, false, full)).toMatchObject({ ok: expect.stringMatching(/turned it down/) });
      const t = (await trades.getTrade(1, r.id))!;
      expect(t).toMatchObject({ status: 'rejected', leagueNote: 'Turned down by the Alpha Aces', notes: 'For depth' });
    });

    it('refuses an item a team no longer holds', async () => {
      const r = await trades.proposeTrade(aces, { ...draft, items: [{ kind: 'player', fromTeamId: 1, toTeamId: 2, playerId: 3 }] }, 1, abbr);
      expect(r).toEqual({ error: 'AAA no longer has that player on its roster.' });
    });
  });

  describe('waivers', () => {
    it('lets a manager claim for their own team and take it back', async () => {
      expect(await waivers.claimOffWaivers(aces, 1, 3, null, full)).toEqual({ error: 'You can only claim for your own team.' });
      expect(await waivers.claimOffWaivers(bears, 1, 2, null, full)).toHaveProperty('error');
      const r = await waivers.claimOffWaivers(aces, 1, 1, 'We need a forward', full);
      expect(r).toMatchObject({ ok: expect.stringMatching(/^Claim made/) });
      expect(await waivers.claimOffWaivers(aces, 1, 1, null, full)).toEqual({ error: 'The Alpha Aces have claimed Kim Prospect already.' });
      const [c] = await q<{ id: number; status: string; created_by: number }>('select id, status, created_by from waiver_claims where waiver_id = 1');
      expect(c).toMatchObject({ status: 'pending', created_by: 2 });
      expect(await waivers.withdrawWaiverClaim(bears, 1, c.id)).toHaveProperty('error');
      expect(await waivers.withdrawWaiverClaim(aces, 1, c.id)).toEqual({ ok: 'Claim withdrawn.' });
      expect((await q('select status from waiver_claims where id = ' + c.id))[0]).toEqual({ status: 'withdrawn' });
    });
  });

  describe('lists', () => {
    it('lets a manager change their own part of a list the teams edit', async () => {
      const list = (await lists.getList(1, 1))!;
      expect(edit.canEditList(aces, list, 1)).toBe(true);
      expect(edit.canEditList(aces, list, 2)).toBe(false);
      expect(await edit.addListEntry(aces, list, 2, { playerId: 3 })).toEqual({ error: 'Only the league changes this list.' });
      expect(await edit.addListEntry(aces, list, 1, { playerId: 3 })).toEqual({ ok: 'Added to the Alpha Aces Protected list.' });
      // the same person on another team's exclusive list: the team isn't named to a manager
      expect(await edit.addListEntry(bears, list, 2, { playerId: 3 })).toEqual({ error: 'That player is on another team’s Protected list already.' });
      expect(await edit.addListEntry(aces, list, 1, { firstName: 'Lou', lastName: 'Near' })).toHaveProperty('ok');
      expect(await edit.addListEntry(aces, list, 1, { firstName: 'Max', lastName: 'Over' })).toEqual({ error: 'The Alpha Aces part of this list is full (2 players). Release someone first.' });
      // a manager can't go over the limit; the league can
      expect(await edit.addListEntry(aces, list, 1, { firstName: 'Max', lastName: 'Over' }, { force: true })).toHaveProperty('error');
      expect(await edit.addListEntry(admin, list, 1, { firstName: 'Max', lastName: 'Over' }, { force: true })).toHaveProperty('ok');

      const locked = { ...list, locked: true };
      expect(await edit.addListEntry(aces, locked, 1, { firstName: 'Ned', lastName: 'Late' })).toEqual({ error: 'The league has locked this list.' });

      const [max] = await q<{ id: number }>("select id from list_entries where last_name = 'Over'");
      expect(await edit.releaseListEntry(bears, max.id)).toHaveProperty('error');
      expect(await edit.releaseListEntry(aces, max.id)).toEqual({ ok: 'Max Over is released.' });
    });

    it('imports a spreadsheet, matching players of the league by name', async () => {
      const list = (await lists.getList(1, 2))!;
      // the affiliate list is the league's to keep
      expect(await edit.importEntries(aces, list, 1, 'first_name,last_name\nA,B')).toEqual({ error: 'Only the league changes this list.' });
      const r = await edit.importEntries(admin, list, 1, 'First name,Last name,Position,Birthdate,Hometown\nSam,Lee,D,,\nNew,Kid,RW,2011-02-03,Avon\nNew,Kid,RW,2011-02-03,Avon\n,Nobody,,,');
      expect(r).toEqual({ added: 2, problems: ['New Kid: That player is on this team’s list already.'] });
      const rows = await q<{ player_id: number | null; first_name: string | null; position: string | null; hometown: string | null }>(
        'select player_id, first_name, position, hometown from list_entries where list_id = 2 order by id');
      expect(rows).toEqual([
        { player_id: 2, first_name: null, position: null, hometown: null },
        { player_id: null, first_name: 'New', position: 'RW', hometown: 'Avon' },
      ]);
    });

    it('gives an outside player a profile, calls them up as AP, and moves an entry', async () => {
      const [kid] = await q<{ id: number }>("select id from list_entries where list_id = 2 and first_name = 'New'");
      // the Aces' manager may call up their own listed players, even on the league's list
      expect(await edit.callUpEntry(bears, kid.id, '18')).toHaveProperty('error');
      const up = await edit.callUpEntry(aces, kid.id, '18');
      expect(up).toMatchObject({ ok: 'New Kid is on the Alpha Aces roster as an affiliate player (AP).' });
      const pid = (up as { playerId: number }).playerId;
      expect((await q(`select first_name, last_name, search_name, position, birthdate::text as born, hometown from players where id = ${pid}`))[0])
        .toEqual({ first_name: 'New', last_name: 'Kid', search_name: 'new kid', position: 'RW', born: '2011-02-03', hometown: 'Avon' });
      expect((await q(`select team_id, number, status from roster_entries where player_id = ${pid}`))[0]).toEqual({ team_id: 1, number: '18', status: 'ap' });
      expect((await q(`select kind, team_id from roster_moves where player_id = ${pid}`))[0]).toEqual({ kind: 'ap', team_id: 1 });
      expect((await q(`select player_id from list_entries where id = ${kid.id}`))[0]).toEqual({ player_id: pid });
      expect(await edit.callUpEntry(aces, kid.id, null)).toMatchObject({ ok: 'New Kid is on the roster already.' });

      // a released player comes back as AP
      await q(`update roster_entries set status = 'released' where player_id = ${pid}`);
      expect(await edit.callUpEntry(admin, kid.id, null)).toHaveProperty('ok');
      expect((await q(`select status, number from roster_entries where player_id = ${pid}`))[0]).toEqual({ status: 'ap', number: '18' });

      // a profile for an outside player on the protected list
      const [lou] = await q<{ id: number }>("select id from list_entries where first_name = 'Lou'");
      expect(await edit.linkEntry(bears, lou.id)).toHaveProperty('error');
      const linked = await edit.linkEntry(aces, lou.id);
      expect(linked).toMatchObject({ ok: 'Lou Near has a player profile now.' });
      expect((await q(`select player_id from list_entries where id = ${lou.id}`))[0]).toEqual({ player_id: (linked as { playerId: number }).playerId });

      // the league moves an entry; a manager can't, nor can anyone move one on waivers
      expect(await edit.moveEntry(aces, lou.id, 3)).toHaveProperty('error');
      expect(await edit.moveEntry(admin, 1, 3)).toEqual({ error: 'Kim Prospect is on waivers: decide the claims, or cancel the waivers first.' });
      expect(await edit.moveEntry(admin, lou.id, 3)).toEqual({ ok: 'Lou Near moved to the Gamma Cats Protected list.' });
      expect((await q(`select team_id from list_entries where id = ${lou.id}`))[0]).toEqual({ team_id: 3 });
    });
  });
});

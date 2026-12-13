// What needs the office's attention: the counts on the office menu and the dashboard's items, for
// an admin and for a team manager, from one cached read per league.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbAvailable, truncateAll } from '../../helpers/db';

const ok = await dbAvailable();

describe.skipIf(!ok)('office attention', () => {
  beforeAll(async () => {
    await truncateAll();
    const { pool } = await import('@/db');
    await pool.query(`
      insert into leagues (id, slug, name, abbreviation) values (1, 'test-league', 'Test League', 'TL');
      insert into users (id, email, name) values (1, 'office@example.test', 'Office');
      insert into teams (id, league_id, slug, city, name, abbr) values (1, 1, 'aces', 'Alpha', 'Aces', 'AAA'), (2, 1, 'bears', 'Beta', 'Bears', 'BBB'), (3, 1, 'cats', 'Gamma', 'Cats', 'CCC');
      insert into seasons (id, league_id, name, is_current) values (1, 1, 'This season', true);
      insert into trades (id, league_id, status, season_id) values (1, 1, 'league', 1), (2, 1, 'pending', 1);
      insert into trade_teams (trade_id, team_id, status) values (1, 1, 'accepted'), (1, 2, 'accepted'), (2, 1, 'accepted'), (2, 3, 'pending');
      insert into waivers (id, league_id, team_id, first_name, last_name, placed_at, clears_at, status) values
        (1, 1, 1, 'Kim', 'Prospect', now(), now() + interval '2 days', 'on'),
        (2, 1, 2, 'Lou', 'Later', now() - interval '3 days', now() - interval '1 hour', 'decide');
      insert into waiver_claims (waiver_id, team_id, status) values (1, 2, 'pending'), (2, 1, 'pending');
      insert into games (id, league_id, season_id, date, home_team_id, away_team_id, status, official_at) values
        (1, 1, 1, current_date - 20, 1, 2, 'final', now()), (2, 1, 1, current_date - 10, 2, 3, 'final', null), (3, 1, 1, current_date - 2, 3, 1, 'final', null);
      insert into incident_reports (league_id, game_id, kind, body, reporter, status) values (1, 2, 'Fighting', 'A fight', 'Referee', 'open');
      insert into drafts (id, league_id, name, slug, status) values (1, 1, 'Entry draft', 'entry', 'live');
    `);
  });
  afterAll(async () => {
    const { pool } = await import('@/db');
    await pool.end();
  });

  it('counts what waits, for each kind of person', async () => {
    const { getCurrentSeason, getLeagueById } = await import('@/lib/leagues');
    const { attentionItems, officeAttention, officeBadges } = await import('@/lib/office/attention');
    const league = (await getLeagueById(1))!;
    const a = await officeAttention(league, await getCurrentSeason(1));
    expect(a).toMatchObject({
      tradesToApprove: 1, tradesToAnswer: { 3: 1 }, claimsToDecide: 1, claimable: { 3: 1 },
      openReports: 1, unsignedSheets: 1, liveDraft: { id: 1, name: 'Entry draft' }, nextRound: false, watching: 0,
    });
    const admin = { isAdmin: true, isScorekeeper: false, teamIds: [] };
    expect(officeBadges(a, admin)).toEqual({ movement: 2, discipline: 1, games: 1, drafts: 'Live' });
    // the Cats' manager: one trade to answer, one player they can still claim
    expect(officeBadges(a, { isAdmin: false, isScorekeeper: false, teamIds: [3] })).toEqual({ movement: 2, drafts: 'Live' });
    // the Bears claimed already
    expect(officeBadges(a, { isAdmin: false, isScorekeeper: false, teamIds: [2] })).toEqual({ drafts: 'Live' });
    expect(attentionItems(a, admin, '/office/test-league').map(i => i.key)).toEqual(['trades', 'claims', 'reports', 'unsigned', 'draft']);
    expect(attentionItems(a, { isAdmin: false, isScorekeeper: false, teamIds: [3] }, '/office/test-league').map(i => i.title))
      .toEqual(['1 trade waiting for your answer', '1 player on waivers', 'Entry draft is live']);
  });

  it('puts the counts on the office menu', async () => {
    const { officeNav } = await import('@/components/layout/officeNav');
    const groups = officeNav('test-league', { admin: true, editor: false, scorekeeper: false, team: false }, { badges: { movement: 2, playoffs: '!' } });
    const items = groups.flatMap(g => g.items);
    expect(items.find(i => i.href === '/office/test-league/movement')?.badge).toBe(2);
    expect(items.find(i => i.href === '/office/test-league/playoffs')?.badge).toBe('!');
    expect(items.find(i => i.href === '/office/test-league/fans')?.label).toBe('Fans & alerts');
    expect(items.find(i => i.href === '/office/test-league')?.badge).toBeUndefined();
  });
});

// Fan ballots: where a ballot stands, who may see its results, the office's groups, a fan's picks,
// when they may vote again, and how the results rank.
import { describe, expect, it } from 'vitest';
import type { BallotGroup } from '@/db/schema/types';
import {
  ballotState, ballotWhen, checkPicks, cleanGroups, cleanSlug, fitsGroup, groupText, mayVote, nextVoteAt, picksNeeded, rankResults,
  resultsPublic, shareText, type GroupInput,
} from '@/lib/site/ballots';

const NOW = Date.parse('2026-12-14T17:00:00Z'); // noon in Toronto
const at = (iso: string) => new Date(iso);
const b = (o: Partial<{ status: string; opensAt: Date | null; closesAt: Date | null; results: string; daily: boolean }>) => ({
  status: 'open', opensAt: null, closesAt: null, results: 'after', daily: false, ...o,
});

describe('where a ballot stands', () => {
  it('follows the status the office set, within the opening and closing times', () => {
    expect(ballotState(b({ status: 'draft' }), NOW)).toBe('draft');
    expect(ballotState(b({ status: 'open' }), NOW)).toBe('open');
    expect(ballotState(b({ status: 'open', opensAt: at('2026-12-15T00:00:00Z') }), NOW)).toBe('scheduled');
    expect(ballotState(b({ status: 'open', opensAt: at('2026-12-01T00:00:00Z'), closesAt: at('2026-12-20T00:00:00Z') }), NOW)).toBe('open');
    expect(ballotState(b({ status: 'open', closesAt: at('2026-12-14T16:59:59Z') }), NOW)).toBe('closed');
    expect(ballotState(b({ status: 'closed', closesAt: at('2027-01-01T00:00:00Z') }), NOW)).toBe('closed');
    expect(ballotState(b({ status: 'odd' }), NOW)).toBe('draft');
  });

  it('shows results to the public only when the ballot allows', () => {
    const closed = { status: 'closed' };
    expect(resultsPublic(b({ results: 'live' }), NOW)).toBe(true);
    expect(resultsPublic(b({ results: 'after' }), NOW)).toBe(false);
    expect(resultsPublic(b({ results: 'after', ...closed }), NOW)).toBe(true);
    expect(resultsPublic(b({ results: 'office', ...closed }), NOW)).toBe(false);
    expect(resultsPublic(b({ results: 'live', status: 'draft' }), NOW)).toBe(false);
    expect(resultsPublic(b({ results: 'live', opensAt: at('2026-12-20T00:00:00Z') }), NOW)).toBe(false);
  });

  it('says when it opens or closes', () => {
    const tz = 'America/Toronto';
    expect(ballotWhen(b({ closesAt: at('2026-12-19T04:59:00Z') }), tz, NOW)).toBe('Open until Fri, Dec 18, 2026, 11:59 PM');
    expect(ballotWhen(b({}), tz, NOW)).toBe('Open');
    expect(ballotWhen(b({ opensAt: at('2026-12-21T14:00:00Z') }), tz, NOW)).toBe('Opens Mon, Dec 21, 2026, 9:00 AM');
    expect(ballotWhen(b({ closesAt: at('2026-12-13T05:00:00Z') }), tz, NOW)).toBe('Closed Sun, Dec 13, 2026, 12:00 AM');
    expect(ballotWhen(b({ status: 'closed' }), tz, NOW)).toBe('Closed');
    expect(ballotWhen(b({ status: 'draft' }), tz, NOW)).toBe('Draft: only the office sees it');
  });

  it('takes an address of lowercase letters, digits and single dashes', () => {
    expect(cleanSlug(' All-Stars-2026 ')).toBe('all-stars-2026');
    expect(cleanSlug('all--stars')).toBeNull();
    expect(cleanSlug('-stars')).toBeNull();
    expect(cleanSlug('stars!')).toBeNull();
    expect(cleanSlug('')).toBeNull();
    expect(cleanSlug('a'.repeat(61))).toBeNull();
  });
});

const row = (o: Partial<GroupInput>): GroupInput => ({ id: '', label: 'Forwards', picks: '3', positions: [], divisionId: null, ...o });
const divisions = new Set([7, 8]);

describe('the office’s groups', () => {
  it('makes ids from the labels, and keeps the ids of saved groups', () => {
    const r = cleanGroups([
      row({ label: '  Forwards ', positions: ['C', 'LW', 'RW', 'F'] }),
      row({ label: 'Defence', picks: '2', positions: ['D'] }),
      row({ id: 'goalie', label: 'Goaltender', picks: '1', positions: ['G'], divisionId: 7 }),
    ], { divisions });
    expect(r).toEqual({ groups: [
      { id: 'forwards', label: 'Forwards', picks: 3, positions: ['C', 'LW', 'RW', 'F'], divisionId: null },
      { id: 'defence', label: 'Defence', picks: 2, positions: ['D'], divisionId: null },
      { id: 'goalie', label: 'Goaltender', picks: 1, positions: ['G'], divisionId: 7 },
    ] });
  });

  it('keeps a new group clear of a saved group’s id, and treats every position as any', () => {
    const r = cleanGroups([row({ label: 'Forwards' }), row({ id: 'forwards', label: 'Top forwards', positions: [...['C', 'LW', 'RW', 'F', 'D', 'G']] })], { divisions });
    expect('groups' in r && r.groups.map(g => [g.id, g.positions])).toEqual([['forwards-2', undefined], ['forwards', undefined]]);
  });

  it('refuses groups it can’t use', () => {
    expect(cleanGroups([], { divisions })).toMatchObject({ error: expect.stringMatching(/^Add a group/) });
    expect(cleanGroups([row({ label: ' ' })], { divisions })).toMatchObject({ row: 0, field: 'label' });
    expect(cleanGroups([row({}), row({ label: 'forwards' })], { divisions })).toMatchObject({ row: 1, field: 'label', error: 'Two groups are called “forwards”: give each its own name.' });
    expect(cleanGroups([row({ picks: '0' })], { divisions })).toMatchObject({ field: 'picks', error: 'Forwards: fans pick from 1 to 20 players.' });
    expect(cleanGroups([row({ picks: '2.5' })], { divisions })).toMatchObject({ field: 'picks' });
    expect(cleanGroups([row({ divisionId: 99 })], { divisions })).toMatchObject({ field: 'division' });
    expect(cleanGroups(Array.from({ length: 13 }, (_, i) => row({ label: `G${i}` })), { divisions })).toMatchObject({ error: 'A ballot can have up to 12 groups.' });
  });

  it('lets fans’ groups be renamed once they voted, but not changed', () => {
    const locked: BallotGroup[] = [{ id: 'forwards', label: 'Forwards', picks: 3, positions: ['C', 'LW'], divisionId: null }];
    expect(cleanGroups([row({ id: 'forwards', label: 'Attackers', positions: ['LW', 'C'] })], { divisions, locked }))
      .toEqual({ groups: [{ id: 'forwards', label: 'Attackers', picks: 3, positions: ['C', 'LW'], divisionId: null }] });
    const no = { error: 'Fans have voted on this ballot already: you can rename its groups, but not add, remove or change them.' };
    expect(cleanGroups([row({ id: 'forwards', picks: '2', positions: ['C', 'LW'] })], { divisions, locked })).toEqual(no);
    expect(cleanGroups([row({ id: 'forwards', positions: ['C', 'LW'] }), row({ label: 'Defence' })], { divisions, locked })).toEqual(no);
    expect(cleanGroups([row({ id: 'forwards', positions: ['C'] })], { divisions, locked })).toEqual(no);
  });

  it('describes a group', () => {
    expect(groupText({ id: 'f', label: 'Forwards', picks: 3, positions: ['C', 'LW'] }, 'East')).toBe('pick 3 · Centre, Left Wing · East division');
    expect(groupText({ id: 'a', label: 'Anyone', picks: 1 })).toBe('pick 1 · any position');
  });
});

describe('a fan’s picks', () => {
  const groups: BallotGroup[] = [
    { id: 'f', label: 'Forwards', picks: 3, positions: ['C', 'LW', 'RW', 'F'] },
    { id: 'g', label: 'Goalie', picks: 1, positions: ['G'] },
  ];
  const choices = new Map([['f', new Set([1, 2, 3, 4])], ['g', new Set([9])]]);

  it('fits players to groups by position and division', () => {
    expect(fitsGroup(groups[0], { position: 'LW', divisionId: null })).toBe(true);
    expect(fitsGroup(groups[0], { position: 'D', divisionId: null })).toBe(false);
    expect(fitsGroup({ id: 'e', label: 'East', picks: 2, divisionId: 7 }, { position: 'D', divisionId: 8 })).toBe(false);
    expect(fitsGroup({ id: 'e', label: 'East', picks: 2, divisionId: 7 }, { position: 'D', divisionId: 7 })).toBe(true);
  });

  it('asks for the right number in every group, from the ballot’s players', () => {
    expect(checkPicks(groups, choices, { f: [1, 2, 3], g: [9], x: [5] })).toEqual({ picks: { f: [1, 2, 3], g: [9] } });
    expect(checkPicks(groups, choices, { f: [1, 2, 2, 3], g: [9] })).toEqual({ picks: { f: [1, 2, 3], g: [9] } });
    expect(checkPicks(groups, choices, { f: [1, 2], g: [9] })).toEqual({ error: 'Forwards: pick 3 players. You picked 2.', groupId: 'f' });
    expect(checkPicks(groups, choices, { f: [1, 2, 3] })).toEqual({ error: 'Goalie: pick 1 player. You haven’t picked anyone yet.', groupId: 'g' });
    expect(checkPicks(groups, choices, { f: [1, 2, 5], g: [9] })).toEqual({ error: 'Forwards: pick from the players on the ballot.', groupId: 'f' });
    expect(checkPicks(groups, choices, { f: [1, 2, 3, 4], g: [9] })).toMatchObject({ groupId: 'f' });
  });

  it('asks for all of a group’s players when it has fewer than its picks, and skips an empty group', () => {
    const few = new Map([['f', new Set([1, 2])], ['g', new Set<number>()]]);
    expect(picksNeeded(groups[0], 2)).toBe(2);
    expect(checkPicks(groups, few, { f: [2, 1] })).toEqual({ picks: { f: [2, 1] } });
    expect(checkPicks(groups, new Map(), {})).toEqual({ error: 'There’s nobody to vote for on this ballot yet.' });
  });
});

describe('voting again', () => {
  const tz = 'America/Toronto';

  it('lets a fan vote once a day on a daily ballot, else once', () => {
    expect(mayVote({ daily: true }, ['2026-12-13'], '2026-12-14')).toBe(true);
    expect(mayVote({ daily: true }, ['2026-12-14'], '2026-12-14')).toBe(false);
    expect(mayVote({ daily: false }, [], '2026-12-14')).toBe(true);
    expect(mayVote({ daily: false }, ['2026-12-01'], '2026-12-14')).toBe(false);
  });

  it('opens the next vote at the league’s midnight, unless the ballot closes first', () => {
    expect(nextVoteAt({ daily: true, closesAt: null }, tz, NOW)?.toISOString()).toBe('2026-12-15T05:00:00.000Z');
    // late in the evening in Toronto is already the next day in UTC
    expect(nextVoteAt({ daily: true, closesAt: null }, tz, Date.parse('2026-12-15T03:30:00Z'))?.toISOString()).toBe('2026-12-15T05:00:00.000Z');
    expect(nextVoteAt({ daily: true, closesAt: at('2026-12-15T04:59:00Z') }, tz, NOW)).toBeNull();
    expect(nextVoteAt({ daily: false, closesAt: null }, tz, NOW)).toBeNull();
  });
});

describe('results', () => {
  const groups: BallotGroup[] = [{ id: 'f', label: 'Forwards', picks: 2 }, { id: 'g', label: 'Goalie', picks: 1 }];

  it('ranks each group by votes, with ties sharing a rank, and the share of ballots', () => {
    const r = rankResults(groups, [
      { groupId: 'f', playerId: 3, votes: 4 }, { groupId: 'f', playerId: 1, votes: 6 }, { groupId: 'f', playerId: 2, votes: 4 },
      { groupId: 'f', playerId: 5, votes: 1 }, { groupId: 'g', playerId: 9, votes: 8 }, { groupId: 'x', playerId: 7, votes: 3 },
    ], 8);
    expect(r.get('f')).toEqual([
      { playerId: 1, votes: 6, share: 0.75, rank: 1 },
      { playerId: 2, votes: 4, share: 0.5, rank: 2 },
      { playerId: 3, votes: 4, share: 0.5, rank: 2 },
      { playerId: 5, votes: 1, share: 0.125, rank: 4 },
    ]);
    expect(r.get('g')).toEqual([{ playerId: 9, votes: 8, share: 1, rank: 1 }]);
    expect(r.has('x')).toBe(false);
  });

  it('breaks ties by the order it is given (names), and copes with no ballots', () => {
    const r = rankResults(groups, [{ groupId: 'f', playerId: 1, votes: 2 }, { groupId: 'f', playerId: 2, votes: 2 }], 0, (a, b) => b - a);
    expect(r.get('f')?.map(x => [x.playerId, x.share])).toEqual([[2, 0], [1, 0]]);
    expect(r.get('g')).toEqual([]);
  });

  it('writes shares as whole percentages', () => {
    expect(shareText(0.4166)).toBe('42%');
    expect(shareText(0.004)).toBe('<1%');
    expect(shareText(0)).toBe('0%');
    expect(shareText(1)).toBe('100%');
  });
});

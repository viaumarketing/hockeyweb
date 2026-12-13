// The draft's rules without the database: the order of picks (straight and snake), the order from
// the standings or a lottery, rebuilding picks (traded picks keep their owner), the pick clock with
// pauses, who is on the clock after picks, skips and undos, and reading a prospect sheet.
import { describe, expect, it } from 'vitest';
import {
  clockForNextPick, clockOnPause, clockOnStart, countdownText, lastUsedPick, lotteryOrder, matchPlayer, mayPick, nextPick, pickSequence,
  pickTimeText, picksAfter, pickUsed, planPicks, readOrder, reverseStandings, samePerson, secondsLeft, turnNote, type PickLike,
} from '@/lib/draft/logic';
import { readProspectSheet } from '@/lib/draft/sheet';
import { describe as describeChanges, type Change, type Data, type Names } from '@/lib/people/history-text';

describe('the order of picks', () => {
  it('is the same every round in a straight draft', () => {
    const s = pickSequence([3, 1, 2], 2, 'straight');
    expect(s.map(p => p.teamId)).toEqual([3, 1, 2, 3, 1, 2]);
    expect(s.map(p => p.overall)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(s[4]).toEqual({ round: 2, pick: 2, overall: 5, teamId: 1 });
  });

  it('reverses every second round in a snake draft', () => {
    const s = pickSequence([3, 1, 2], 3, 'snake');
    expect(s.map(p => p.teamId)).toEqual([3, 1, 2, 2, 1, 3, 3, 1, 2]);
    expect(s.filter(p => p.round === 2).map(p => p.pick)).toEqual([1, 2, 3]);
  });

  it('puts the last-place team first, and teams without a standing after', () => {
    // standings from first place down: 5, 6, 7; team 8 is new; team 9 isn't in the draft
    expect(reverseStandings([5, 9, 6, 7], [5, 6, 7, 8])).toEqual([7, 6, 5, 8]);
    expect(reverseStandings([], [1, 2])).toEqual([1, 2]);
  });

  it('draws a lottery that the same seed repeats', () => {
    const teams = [1, 2, 3, 4, 5, 6, 7, 8];
    const a = lotteryOrder(teams, 42);
    expect(lotteryOrder(teams, 42)).toEqual(a);
    expect([...a].sort((x, y) => x - y)).toEqual(teams);
    const draws = new Set([1, 2, 3, 4, 5, 6].map(seed => lotteryOrder(teams, seed).join(',')));
    expect(draws.size).toBeGreaterThan(1);
    expect(teams).toEqual([1, 2, 3, 4, 5, 6, 7, 8]); // not changed in place
  });

  it('reads the order a form sends: league teams only, each once', () => {
    expect(readOrder('12, 7,9,7,x,99', new Set([7, 9, 12]))).toEqual([12, 7, 9]);
    expect(readOrder('', new Set([1]))).toEqual([]);
  });
});

describe('rebuilding the picks', () => {
  it('keeps a pick that is still in the draft, with its id, at its new place', () => {
    // two teams, two rounds, straight: ids 1..4 for (r1 A) (r1 B) (r2 A) (r2 B)
    const existing = [
      { id: 1, round: 1, originalTeamId: 10 }, { id: 2, round: 1, originalTeamId: 20 },
      { id: 3, round: 2, originalTeamId: 10 }, { id: 4, round: 2, originalTeamId: 20 },
    ];
    // B now picks first, snake, and a third team joins
    const plan = planPicks(existing, [20, 10, 30], 2, 'snake');
    expect(plan.keep).toEqual([
      { id: 2, round: 1, pick: 1, overall: 1 }, { id: 1, round: 1, pick: 2, overall: 2 },
      { id: 3, round: 2, pick: 2, overall: 5 }, { id: 4, round: 2, pick: 3, overall: 6 },
    ]);
    expect(plan.add).toEqual([{ round: 1, pick: 3, overall: 3, teamId: 30 }, { round: 2, pick: 1, overall: 4, teamId: 30 }]);
    expect(plan.drop).toEqual([]);
  });

  it('drops the picks of a team taken out and of rounds no longer there', () => {
    const existing = [
      { id: 1, round: 1, originalTeamId: 10 }, { id: 2, round: 1, originalTeamId: 20 },
      { id: 3, round: 2, originalTeamId: 10 }, { id: 4, round: 2, originalTeamId: 20 },
    ];
    const plan = planPicks(existing, [10], 1, 'straight');
    expect(plan.keep).toEqual([{ id: 1, round: 1, pick: 1, overall: 1 }]);
    expect(plan.drop.map(k => k.id)).toEqual([2, 3, 4]);
  });
});

describe('the pick clock', () => {
  const t0 = Date.UTC(2026, 5, 1, 19, 0, 0);
  const live = { status: 'live', pickSeconds: 120, clockStartedAt: new Date(t0), pausedRemaining: null };

  it('counts down while live and stops at zero', () => {
    expect(secondsLeft(live, t0)).toBe(120);
    expect(secondsLeft(live, t0 + 30_500)).toBeCloseTo(89.5);
    expect(secondsLeft(live, t0 + 600_000)).toBe(0);
  });

  it('has no clock when picks are not timed, and a full clock before the draft runs', () => {
    expect(secondsLeft({ ...live, pickSeconds: null }, t0)).toBeNull();
    expect(secondsLeft({ ...live, status: 'setup', clockStartedAt: null }, t0 + 5000)).toBe(120);
  });

  it('keeps the seconds left through a pause', () => {
    const pause = clockOnPause(live, t0 + 45_000);
    expect(pause).toEqual({ pausedRemaining: 75 });
    const paused = { ...live, status: 'paused', ...pause };
    expect(secondsLeft(paused, t0 + 999_000)).toBe(75);
    const resumedAt = t0 + 300_000;
    const resumed = { ...paused, status: 'live', ...clockOnStart(paused, resumedAt) };
    expect(resumed.pausedRemaining).toBeNull();
    expect(secondsLeft(resumed, resumedAt)).toBe(75);
    expect(secondsLeft(resumed, resumedAt + 15_000)).toBe(60);
  });

  it('starts a fresh clock for the next pick only while live', () => {
    expect(clockForNextPick('live', t0)).toEqual({ clockStartedAt: new Date(t0), pausedRemaining: null });
    expect(clockForNextPick('paused', t0)).toEqual({ clockStartedAt: null, pausedRemaining: null });
    // a paused draft with no seconds kept resumes with the full time
    const paused = { ...live, status: 'paused', clockStartedAt: null, pausedRemaining: null };
    expect(secondsLeft({ ...paused, status: 'live', ...clockOnStart(paused, t0) }, t0)).toBe(120);
  });

  it('shows the time as a clock does', () => {
    expect(countdownText(90)).toBe('1:30');
    expect(countdownText(0.2)).toBe('0:01');
    expect(countdownText(-3)).toBe('0:00');
    expect(countdownText(605)).toBe('10:05');
    expect(pickTimeText(120)).toBe('2 minutes a pick');
    expect(pickTimeText(60)).toBe('1 minute a pick');
    expect(pickTimeText(45)).toBe('45 seconds a pick');
    expect(pickTimeText(90)).toBe('1:30 a pick');
    expect(pickTimeText(null)).toBe('No pick clock');
  });
});

describe('who is on the clock', () => {
  const board = (): PickLike[] => [1, 2, 3, 4, 5].map(n => ({ id: n * 10, overall: n, teamId: n % 2 ? 1 : 2, playerName: null, playerId: null, skipped: false }));

  it('moves on after a pick and after a skip, and back after an undo', () => {
    const picks = board();
    expect(nextPick(picks)?.overall).toBe(1);
    expect(lastUsedPick(picks)).toBeNull();
    picks[0].playerName = 'Sam Reid';
    picks[1].skipped = true;
    expect(nextPick(picks)?.overall).toBe(3);
    expect(lastUsedPick(picks)?.overall).toBe(2);
    expect(picksAfter(picks, nextPick(picks), 2).map(k => k.overall)).toEqual([4, 5]);
    // undo the skip: pick 2 is on the clock again
    picks[1].skipped = false;
    expect(nextPick(picks)?.overall).toBe(2);
    expect(lastUsedPick(picks)?.overall).toBe(1);
    for (const k of picks) k.playerId = 7;
    expect(nextPick(picks)).toBeNull();
    expect(picksAfter(picks, null)).toEqual([]);
    expect(pickUsed({ playerName: null, playerId: null, skipped: false })).toBe(false);
  });

  it('lets the league pick while live or paused, and a team only on its turn while live', () => {
    expect(mayPick('live', true, false)).toBe(true);
    expect(mayPick('paused', true, false)).toBe(true);
    expect(mayPick('setup', true, false)).toBe(false);
    expect(mayPick('live', false, true)).toBe(true);
    expect(mayPick('live', false, false)).toBe(false);
    expect(mayPick('paused', false, true)).toBe(false);
    expect(mayPick('complete', false, true)).toBe(false);
    expect(turnNote({ status: 'live', isAdmin: false, mine: true, onClock: true })).toMatch(/on the clock/);
    expect(turnNote({ status: 'live', isAdmin: false, mine: false, onClock: true })).toMatch(/Waiting/);
  });
});

describe('the same person', () => {
  it('matches by prospect, by player, or by name with birth dates that agree', () => {
    expect(samePerson({ prospectId: 3, name: 'A B' }, { prospectId: 3, name: 'C D' })).toBe(true);
    expect(samePerson({ playerId: 1, name: 'Sam Reid' }, { playerId: 2, name: 'Sam Reid' })).toBe(false);
    expect(samePerson({ name: 'Marc-André Gagné' }, { name: 'marc andre gagne', birthdate: '2010-01-02' })).toBe(true);
    expect(samePerson({ name: 'Sam Reid', birthdate: '2010-01-01' }, { name: 'Sam Reid', birthdate: '2010-05-05' })).toBe(false);
    expect(samePerson({ name: '' }, { name: '' })).toBe(false);
  });

  it('finds the one player profile a prospect is', () => {
    const a = { id: 1, birthdate: '2010-01-01' };
    const b = { id: 2, birthdate: null };
    const c = { id: 3, birthdate: '2011-02-02' };
    expect(matchPlayer('2010-01-01', [a, b, c])).toBe(a);
    expect(matchPlayer('2012-12-12', [a, b, c])).toBe(b);
    expect(matchPlayer(null, [a, c])).toBeNull();
    expect(matchPlayer(null, [c])).toBe(c);
    expect(matchPlayer('2010-01-01', [])).toBeNull();
  });
});

describe('a prospect sheet', () => {
  it('reads the usual headings, ranks and notes', () => {
    const r = readProspectSheet([
      'Rank,Name,Pos,Shoots,DOB,Hometown,Current team,Notes',
      '1,"Reid, Sam",C,L,2010-03-04,Kingston,Kingston Jr. Frontenacs,Fast skater',
      '2,Alex Moreau,D,R,,Ottawa,,',
      'x,Solo,G,,,,,',
    ].join('\n'));
    if ('error' in r) throw new Error(r.error);
    expect(r.ignored).toEqual([]);
    expect(r.rows[0].prospect).toMatchObject({
      firstName: 'Sam', lastName: 'Reid', position: 'C', shoots: 'L', birthdate: '2010-03-04', hometown: 'Kingston',
      currentTeam: 'Kingston Jr. Frontenacs', rank: 1, notes: 'Fast skater',
    });
    expect(r.rows[1].prospect).toMatchObject({ firstName: 'Alex', lastName: 'Moreau', position: 'D', rank: 2, currentTeam: null });
    expect(r.rows[2].prospect).toBeNull();
    expect(r.rows[2].problems.join(' ')).toMatch(/rank "x"/);
    expect(r.rows[2].line).toBe(4);
  });

  it('says what is missing when there is no name column', () => {
    const r = readProspectSheet('Rank,Team\n1,Kingston');
    expect('error' in r && r.error).toMatch(/No column for the names/);
    expect('error' in readProspectSheet('')).toBe(true);
  });
});

describe('draft picks in the change history', () => {
  const rows: Record<string, Record<string, Data>> = {
    teams: { 1: { id: 1, city: 'Avon', name: 'Club', abbr: 'AVO' } },
    drafts: { 3: { id: 3, name: 'Bantam Draft' } },
    draft_picks: { 9: { id: 9, draft_id: 3, team_id: 1, round: 1, pick: 2 } },
  };
  const N: Names = { base: '/office/test', tz: 'UTC', periods: 3, get: (t, id) => rows[t]?.[String(id)] ?? null };
  const change = (txId: number, old: Data, now: Data): Change => ({
    id: txId, userId: 7, actorName: 'League Office', actorRole: 'admin', via: 'office: drafts/3', rowId: '9', gameId: null, playerId: null, teamId: null,
    seasonId: null, table: 'draft_picks', op: 'update', txId, at: new Date(Date.UTC(2026, 5, 1, 19, txId)), old, new: now,
  });

  it('says who was picked, and which pick was undone', () => {
    const saves = describeChanges([
      change(1, { player_name: null, player_id: null }, { player_name: 'Sam Reid', player_id: 4 }),
      change(2, { player_name: 'Sam Reid', player_id: 4 }, { player_name: null, player_id: null }),
      change(3, { skipped: false }, { skipped: true }),
    ], N);
    const text = saves.flatMap(s => s.lines.map(l => l.text));
    expect(text).toEqual(expect.arrayContaining([
      expect.stringMatching(/^AVO picked Sam Reid in the draft .*Bantam Draft.* \(round 1, pick 2\)$/),
      expect.stringMatching(/^Undid AVO’s pick of Sam Reid in the draft/),
      expect.stringMatching(/^Skipped AVO’s pick/),
    ]));
    expect(saves[0].lines[0].href).toBe('/office/test/drafts');
  });
});

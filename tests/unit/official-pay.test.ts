// Officials' pay and availability rules: the league's fees, what a game pays, which games pay, the
// report and its dates, the payroll CSV rows, the days an official can't work, and crews that
// leave out officials who are away.
import { describe, expect, it } from 'vitest';
import { roleName, sameDayGames, suggestCrews, type CrewGame } from '@/lib/office/crews';
import { awayDays, awayLookup, awayPeriod, awayWords, checkAway, covers, overlaps, sortAway } from '@/lib/people/official-availability';
import {
  amountCell, leagueFee, officiatingSettings, payCsv, payFor, payRange, payReport, payState, rangeLabel, rangeQuery, readFees,
  resolveOfficiating, rolesInUse, unpaidLines, type Officiating, type PayRow,
} from '@/lib/people/official-pay';

const FEES: Officiating = {
  currency: 'cad',
  fees: {
    referee: { regular: 7500, playoff: 10000, exhibition: null },
    linesman: { regular: 5000, playoff: null, exhibition: 2500 },
  },
};

const row = (p: Partial<PayRow> & Pick<PayRow, 'gameId' | 'officialId'>): PayRow => ({
  role: 'referee', date: '2026-12-05', time: '19:00', gameType: 'regular', status: 'final', autoCancelled: false,
  fee: null, expenses: null, paidAt: null, ...p,
});

describe('league fees', () => {
  it('reads the settings, keeping only sound amounts and role names', () => {
    expect(resolveOfficiating(undefined)).toEqual({ currency: 'cad', fees: {} });
    expect(resolveOfficiating({}, 'usd').currency).toBe('usd');
    expect(resolveOfficiating({}, 'xyz').currency).toBe('cad');
    const o = resolveOfficiating({
      officiating: {
        currency: 'USD',
        fees: { referee: { regular: 7500, playoff: -5, exhibition: 12.5 }, 'Head Ref': { regular: 100 }, standby: { regular: 2000000 } },
      },
    });
    expect(o.currency).toBe('usd');
    expect(o.fees.referee).toEqual({ regular: 7500, playoff: null, exhibition: null });
    expect(o.fees['Head Ref']).toBeUndefined();
    expect(o.fees.standby).toEqual({ regular: null, playoff: null, exhibition: null });
  });

  it('stores only the fees that are set', () => {
    const o: Officiating = { currency: 'cad', fees: { ...FEES.fees, supervisor: { regular: null, playoff: null, exhibition: null } } };
    expect(officiatingSettings(o)).toEqual({
      currency: 'cad',
      fees: { referee: { regular: 7500, playoff: 10000 }, linesman: { regular: 5000, exhibition: 2500 } },
    });
  });

  it('lists referee and linesman first, then the other roles in use', () => {
    expect(rolesInUse()).toEqual(['referee', 'linesman']);
    expect(rolesInUse(['supervisor', 'referee'], [null, 'standby', 'Head Ref', 'supervisor'])).toEqual(['referee', 'linesman', 'standby', 'supervisor']);
  });

  it('reads the fees typed on the Pay tab', () => {
    const ok = readFees({ currency: 'CAD', fee_referee_regular: '$75', fee_referee_playoff: '100.00', fee_linesman_regular: ' 62.50 ', fee_linesman_playoff: '' }, ['referee', 'linesman']);
    expect(ok).toEqual({
      ok: true,
      value: { currency: 'cad', fees: { referee: { regular: 7500, playoff: 10000, exhibition: null }, linesman: { regular: 6250, playoff: null, exhibition: null } } },
    });
    expect(readFees({ currency: 'yen' }, ['referee'])).toMatchObject({ ok: false, field: 'currency', error: 'Pick the currency the league pays in.' });
    expect(readFees({ currency: 'cad', fee_referee_playoff: 'lots' }, ['referee'])).toMatchObject({ ok: false, field: 'fee_referee_playoff' });
    expect(readFees({ currency: 'cad', fee_linesman_regular: '-5' }, ['referee', 'linesman'])).toMatchObject({ ok: false, field: 'fee_linesman_regular' });
    expect(readFees({ currency: 'cad', fee_referee_regular: '10000.01' }, ['referee'])).toMatchObject({ ok: false, error: 'A fee is at most 10,000 for one game.' });
  });

  it('finds the fee for a role and game type, a missing playoff or exhibition fee being the regular one', () => {
    expect(leagueFee(FEES, 'referee', 'regular')).toBe(7500);
    expect(leagueFee(FEES, 'referee', 'playoff')).toBe(10000);
    expect(leagueFee(FEES, 'referee', 'exhibition')).toBe(7500);
    expect(leagueFee(FEES, 'linesman', 'playoff')).toBe(5000);
    expect(leagueFee(FEES, 'linesman', 'exhibition')).toBe(2500);
    expect(leagueFee(FEES, 'linesman', 'tournament')).toBe(5000);
    expect(leagueFee(FEES, 'supervisor', 'regular')).toBeNull();
    expect(leagueFee({ currency: 'cad', fees: { referee: { regular: null, playoff: 9000, exhibition: null } } }, 'referee', 'regular')).toBeNull();
  });
});

describe('what a game pays', () => {
  it('takes the fee set on the crew first, then the league’s, plus expenses', () => {
    expect(payFor({ role: 'referee', gameType: 'playoff', fee: null, expenses: null }, FEES)).toEqual({ fee: 10000, expenses: 0, total: 10000, source: 'league' });
    expect(payFor({ role: 'referee', gameType: 'regular', fee: 9000, expenses: 1850 }, FEES)).toEqual({ fee: 9000, expenses: 1850, total: 10850, source: 'game' });
    expect(payFor({ role: 'referee', gameType: 'regular', fee: 0, expenses: null }, FEES)).toMatchObject({ fee: 0, source: 'game' });
    expect(payFor({ role: 'supervisor', gameType: 'regular', fee: null, expenses: 500 }, FEES)).toEqual({ fee: 0, expenses: 500, total: 500, source: 'none' });
  });

  it('pays played games only: not cancelled, postponed, or still to come', () => {
    const today = '2026-12-14';
    expect(payState({ status: 'final', date: '2026-12-01' }, today)).toBe('worked');
    expect(payState({ status: 'live', date: today }, today)).toBe('worked');
    expect(payState({ status: 'scheduled', date: '2026-12-13' }, today)).toBe('worked');
    expect(payState({ status: 'scheduled', date: today }, today)).toBe('coming');
    expect(payState({ status: 'scheduled', date: '2026-12-20' }, today)).toBe('coming');
    expect(payState({ status: 'cancelled', date: '2026-12-01' }, today)).toBe('off');
    expect(payState({ status: 'postponed', date: '2026-12-01' }, today)).toBe('off');
    expect(payState({ status: 'scheduled', date: '2026-12-01', autoCancelled: true }, today)).toBe('off');
  });
});

describe('pay report', () => {
  const paidAt = new Date('2026-12-10T15:00:00Z');
  const rows: PayRow[] = [
    row({ gameId: 3, officialId: 20, role: 'linesman', date: '2026-12-08', expenses: 1850 }),
    row({ gameId: 1, officialId: 10, date: '2026-12-02', paidAt, fee: 7500 }),
    row({ gameId: 2, officialId: 10, date: '2026-12-06', gameType: 'playoff' }),
    row({ gameId: 4, officialId: 10, date: '2026-12-07', status: 'cancelled' }),
    row({ gameId: 5, officialId: 10, date: '2026-12-20', status: 'scheduled' }),
    row({ gameId: 6, officialId: 30, role: 'supervisor', date: '2026-12-09' }),
  ];
  const report = payReport(rows, FEES, '2026-12-14');

  it('adds up each official’s games worked, fees, expenses, paid and unpaid', () => {
    expect(report.officials.map(p => p.officialId)).toEqual([20, 10, 30]);
    const ref = report.officials[1];
    expect(ref.lines.map(l => l.row.gameId)).toEqual([1, 2, 4, 5]);
    expect(ref).toMatchObject({ games: 2, fees: 17500, expenses: 0, total: 17500, paid: 7500, unpaid: 10000, paidGames: 1, unpaidGames: 1, coming: 1, noFee: 0 });
    expect(report.officials[0]).toMatchObject({ games: 1, fees: 5000, expenses: 1850, total: 6850, unpaid: 6850 });
    expect(report.officials[2]).toMatchObject({ games: 1, total: 0, noFee: 1 });
    expect(report.totals).toMatchObject({ games: 4, fees: 22500, expenses: 1850, total: 24350, paid: 7500, unpaid: 16850, coming: 1, noFee: 1 });
  });

  it('lists the games to mark paid: worked and not paid yet', () => {
    expect(unpaidLines(report).map(l => l.row.gameId)).toEqual([3, 2, 6]);
    expect(unpaidLines(report, 10).map(l => l.row.gameId)).toEqual([2]);
    expect(unpaidLines(report, 99)).toEqual([]);
  });

  it('writes the payroll rows, by official or by game', () => {
    const people = new Map([
      [10, { name: 'Novak, Sam', number: '12', email: 'sam@example.com' }],
      [20, { name: 'Bergeron, Alex', number: null, email: null }],
    ]);
    const byOfficial = payCsv(report, people, 'cad', 'officials', r => `G${r.gameId}`, d => d.toISOString().slice(0, 10));
    expect(byOfficial.headers).toEqual(['Official', 'Number', 'Email', 'Games', 'Fees (CAD)', 'Expenses (CAD)', 'Total (CAD)', 'Paid (CAD)', 'Unpaid (CAD)']);
    expect(byOfficial.rows).toEqual([
      ['Bergeron, Alex', '', '', '1', '50.00', '18.50', '68.50', '0.00', '68.50'],
      ['Novak, Sam', '12', 'sam@example.com', '2', '175.00', '0.00', '175.00', '75.00', '100.00'],
      ['Official 30', '', '', '1', '0.00', '0.00', '0.00', '0.00', '0.00'],
    ]);
    const byGame = payCsv(report, people, 'usd', 'games', r => `G${r.gameId}`, d => d.toISOString().slice(0, 10));
    expect(byGame.headers.at(-1)).toBe('Paid on');
    expect(byGame.rows.filter(r => r[0] === 'Novak, Sam')).toEqual([
      ['Novak, Sam', '12', '2026-12-02', 'G1', 'Regular season', 'Referee', '75.00', '0.00', '75.00', '2026-12-10'],
      ['Novak, Sam', '12', '2026-12-06', 'G2', 'Playoffs', 'Referee', '100.00', '0.00', '100.00', ''],
    ]);
    expect(byGame.rows).toHaveLength(4);
    expect(amountCell(1850)).toBe('18.50');
  });
});

describe('report dates', () => {
  const today = '2026-12-14';
  it('covers this month, last month, the last two weeks or the dates picked', () => {
    expect(payRange({}, today)).toEqual({ key: 'month', from: '2026-12-01', to: '2026-12-31' });
    expect(payRange({ range: 'nonsense' }, today).key).toBe('month');
    expect(payRange({ range: 'last-month' }, today)).toEqual({ key: 'last-month', from: '2026-11-01', to: '2026-11-30' });
    expect(payRange({ range: 'last-month' }, '2027-01-03')).toEqual({ key: 'last-month', from: '2026-12-01', to: '2026-12-31' });
    expect(payRange({ range: 'month' }, '2028-02-10')).toEqual({ key: 'month', from: '2028-02-01', to: '2028-02-29' });
    expect(payRange({ range: 'two-weeks' }, today)).toEqual({ key: 'two-weeks', from: '2026-12-01', to: today });
    expect(payRange({ range: 'custom', from: '2026-12-10', to: '2026-11-20' }, today)).toEqual({ key: 'custom', from: '2026-11-20', to: '2026-12-10' });
    expect(payRange({ range: 'custom', from: '2025-01-01', to: '2026-12-31' }, today)).toEqual({ key: 'custom', from: '2025-01-01', to: '2026-02-04' });
    expect(payRange({ range: 'custom', from: 'soon', to: '2026-12-31' }, today).key).toBe('month');
  });

  it('puts the dates in links and words', () => {
    expect(rangeQuery(payRange({ range: 'last-month' }, today))).toBe('range=last-month');
    expect(rangeQuery({ key: 'custom', from: '2026-11-20', to: '2026-12-10' })).toBe('range=custom&from=2026-11-20&to=2026-12-10');
    expect(rangeLabel('2026-12-01', '2026-12-31')).toBe('December 2026');
    expect(rangeLabel('2026-12-01', '2026-12-14')).toBe('Dec 1–14, 2026');
    expect(rangeLabel('2026-11-23', '2026-12-06')).toBe('Nov 23 – Dec 6, 2026');
    expect(rangeLabel('2026-12-15', '2027-01-04')).toBe('Dec 15, 2026 – Jan 4, 2027');
    expect(rangeLabel('2026-12-14', '2026-12-14')).toBe('Mon, Dec 14, 2026');
  });
});

describe('days an official can’t work', () => {
  const today = '2026-12-14';
  it('checks the days typed', () => {
    expect(checkAway({ startsOn: '2026-12-19', endsOn: '', note: '  Family   wedding ' }, today)).toEqual({ ok: true, value: { startsOn: '2026-12-19', endsOn: '2026-12-19', note: 'Family wedding' } });
    expect(checkAway({ startsOn: '2026-12-13', endsOn: '2026-12-20', note: '' }, today)).toEqual({ ok: true, value: { startsOn: '2026-12-13', endsOn: '2026-12-20', note: null } });
    expect(checkAway({ startsOn: '' }, today)).toMatchObject({ ok: false, field: 'startsOn' });
    expect(checkAway({ startsOn: '2026-12-19', endsOn: 'next week' }, today)).toMatchObject({ ok: false, field: 'endsOn' });
    expect(checkAway({ startsOn: '2026-12-19', endsOn: '2026-12-18' }, today)).toMatchObject({ ok: false, error: 'The last day comes before the first one.' });
    expect(checkAway({ startsOn: '2026-12-01', endsOn: '2026-12-13' }, today)).toMatchObject({ ok: false, field: 'endsOn', error: 'Those days are over. Pick days from today on.' });
    expect(checkAway({ startsOn: '2026-12-13' }, today)).toMatchObject({ ok: false, field: 'startsOn' });
    expect(checkAway({ startsOn: '2026-12-14', endsOn: '2027-12-15' }, today)).toMatchObject({ ok: false, error: 'Mark at most a year at a time.' });
    expect(checkAway({ startsOn: '2026-12-14', note: 'x'.repeat(201) }, today)).toMatchObject({ ok: false, field: 'note' });
  });

  it('knows who is away on a day', () => {
    const list = [
      { id: 1, officialId: 10, startsOn: '2026-12-19', endsOn: '2026-12-21', note: 'Trip' },
      { id: 2, officialId: 10, startsOn: '2027-01-02', endsOn: '2027-01-02', note: null },
      { id: 3, officialId: 20, startsOn: '2026-12-20', endsOn: '2026-12-20', note: null },
    ];
    const away = awayLookup(list);
    expect(away(10, '2026-12-18')).toBeNull();
    expect(away(10, '2026-12-21')?.id).toBe(1);
    expect(away(10, '2027-01-02')?.id).toBe(2);
    expect(away(20, '2026-12-19')).toBeNull();
    expect(away(30, '2026-12-20')).toBeNull();
    expect(covers(list[0], '2026-12-19')).toBe(true);
    expect(overlaps(list[0], '2026-12-21', '2026-12-25')).toBe(true);
    expect(overlaps(list[0], '2026-12-22', '2026-12-25')).toBe(false);
    expect(awayDays(list[0])).toBe(3);
  });

  it('lists away now, coming up and over, and words each period', () => {
    const list = [
      { id: 1, startsOn: '2026-12-20', endsOn: '2026-12-22' },
      { id: 2, startsOn: '2026-12-10', endsOn: '2026-12-16' },
      { id: 3, startsOn: '2026-12-01', endsOn: '2026-12-02' },
      { id: 4, startsOn: '2026-12-15', endsOn: '2026-12-15' },
      { id: 5, startsOn: '2026-12-14', endsOn: '2026-12-14' },
      { id: 6, startsOn: '2026-11-20', endsOn: '2026-11-21' },
    ];
    const s = sortAway(list, today);
    expect(s.now.map(b => b.id)).toEqual([5, 2]);
    expect(s.next.map(b => b.id)).toEqual([4, 1]);
    expect(s.past.map(b => b.id)).toEqual([3, 6]);
    expect(awayPeriod({ startsOn: '2026-12-19', endsOn: '2026-12-19' }, today)).toBe('Sat, Dec 19');
    expect(awayPeriod({ startsOn: '2026-12-19', endsOn: '2026-12-21' }, today)).toBe('Sat, Dec 19 – Mon, Dec 21');
    expect(awayPeriod({ startsOn: '2026-12-30', endsOn: '2027-01-02' }, today)).toBe('Wed, Dec 30, 2026 – Sat, Jan 2, 2027');
    expect(awayWords({ startsOn: '2026-12-14', endsOn: '2026-12-14' }, today)).toBe('Away today');
    expect(awayWords({ startsOn: '2026-12-10', endsOn: '2026-12-16' }, today)).toBe('Away until Wed, Dec 16');
    expect(awayWords({ startsOn: '2026-12-15', endsOn: '2026-12-15' }, today)).toBe('Away tomorrow');
    expect(awayWords({ startsOn: '2026-12-20', endsOn: '2026-12-22' }, today)).toBe('Away Sun, Dec 20 – Tue, Dec 22');
  });
});

describe('crews and days away', () => {
  const g = (id: number, date: string, time: string | null): CrewGame => ({ id, date, time, homeTeamId: 1, awayTeamId: 2 });

  it('names roles', () => {
    expect(roleName('referee')).toBe('Referee');
    expect(roleName('back_judge')).toBe('Back judge');
    expect(roleName('')).toBe('Official');
  });

  it('finds an official’s other games of the day', () => {
    const games = new Map([g(1, '2026-12-19', '19:00'), g(2, '2026-12-19', '13:00'), g(3, '2026-12-20', '13:00')].map(x => [x.id, x]));
    const assignments = [{ gameId: 1, officialId: 7 }, { gameId: 2, officialId: 7 }, { gameId: 3, officialId: 7 }, { gameId: 2, officialId: 8 }];
    expect(sameDayGames(7, games.get(1)!, games, assignments).map(x => x.id)).toEqual([2]);
    expect(sameDayGames(8, games.get(1)!, games, assignments).map(x => x.id)).toEqual([2]);
    expect(sameDayGames(7, games.get(3)!, games, assignments)).toEqual([]);
  });

  it('leaves out officials away that day, and prefers those without another game that day', () => {
    const games = [g(1, '2026-12-19', '13:00'), g(2, '2026-12-19', '19:00'), g(3, '2026-12-20', '19:00')];
    const officials = [1, 2, 3].map(id => ({ id, role: 'referee', active: true }));
    // official 1 is away on the 19th
    const crews = suggestCrews(games, officials, [], (id, date) => id === 1 && date === '2026-12-19');
    const refsOf = (gameId: number) => crews.filter(a => a.gameId === gameId).map(a => a.officialId).sort();
    expect(refsOf(1)).toEqual([2, 3]);
    // only 2 and 3 are free on the 19th: they work both games, six hours apart
    expect(refsOf(2)).toEqual([2, 3]);
    expect(refsOf(3)).toContain(1);

    // without anyone away, the second game of the day goes to someone not working that day first
    const two = suggestCrews([g(1, '2026-12-19', '13:00'), g(2, '2026-12-19', '19:00')], [1, 2, 3, 4].map(id => ({ id, role: 'referee', active: true })), []);
    const first = two.filter(a => a.gameId === 1).map(a => a.officialId);
    const second = two.filter(a => a.gameId === 2).map(a => a.officialId);
    expect(second.some(id => first.includes(id))).toBe(false);
  });
});

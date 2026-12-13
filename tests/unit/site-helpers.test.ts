import { describe, expect, it } from 'vitest';
import { normalizeFormat, planPlayoffs } from '@/lib/hockey/playoffs';
import { DEFAULT_SETTINGS } from '@/lib/hockey/settings';
import { computeStandings, type StandingsGame, type TeamInfo } from '@/lib/hockey/standings';
import { dayStrip, monthsOf, pickDay } from '@/lib/site/days';
import { facets, filterLeagues } from '@/lib/site/directory';
import { resultText, rssFeed, scheduleCsv, xmlEscape } from '@/lib/site/feeds';
import { buildCalendar, icsEscape, icsFold } from '@/lib/site/ics';
import { mapUrl } from '@/lib/site/links';
import { chasing, championOf, seriesStatus, type Series } from '@/lib/site/playoffs';
import { gameFormat, pointSystem } from '@/lib/site/rules';
import { splitsOf, type LogLike } from '@/lib/site/splits';
import { csvLine, sortRows, type StatColumn } from '@/lib/site/stat-columns';

describe('pickDay and the date strip', () => {
  const dates = ['2026-12-01', '2026-12-05', '2026-12-09'];
  it('shows today when it has games, else the latest earlier day, else the first later day', () => {
    expect(pickDay(dates, null, '2026-12-05')).toEqual({ date: '2026-12-05', prev: '2026-12-01', next: '2026-12-09' });
    expect(pickDay(dates, null, '2026-12-07').date).toBe('2026-12-05');
    expect(pickDay(dates, null, '2026-11-20').date).toBe('2026-12-01');
    expect(pickDay([], null, '2026-11-20')).toEqual({ date: '2026-11-20', prev: null, next: null });
  });
  it('takes a requested day, even one without games, and ignores a malformed one', () => {
    expect(pickDay(dates, '2026-12-03', '2026-12-05')).toEqual({ date: '2026-12-03', prev: '2026-12-01', next: '2026-12-05' });
    expect(pickDay(dates, 'yesterday', '2026-12-05').date).toBe('2026-12-05');
  });
  it('builds a week around the day and lists months', () => {
    const strip = dayStrip(dates, '2026-12-05', '2026-12-06');
    expect(strip).toHaveLength(7);
    expect(strip[3]).toEqual({ date: '2026-12-05', hasGames: true, isToday: false, selected: true });
    expect(strip[4].isToday).toBe(true);
    expect(monthsOf(['2027-01-02', '2026-12-01', '2026-12-30'])).toEqual(['2026-12', '2027-01']);
  });
});

describe('stats tables', () => {
  type R = { name: string; pts: number; gaa: number | null };
  const cols: StatColumn<R>[] = [
    { key: 'pts', label: 'PTS', title: 'Points', value: r => r.pts },
    { key: 'gaa', label: 'GAA', title: 'Goals against average', value: r => r.gaa, lowFirst: true },
  ];
  const rows: R[] = [{ name: 'A', pts: 3, gaa: 2.5 }, { name: 'B', pts: 7, gaa: null }, { name: 'C', pts: 3, gaa: 1.9 }];
  const byName = (a: R, b: R) => a.name.localeCompare(b.name);
  it('sorts by a column, ties by the tiebreak, and missing values last either way', () => {
    expect(sortRows(rows, cols, 'pts', 'desc', byName).map(r => r.name)).toEqual(['B', 'A', 'C']);
    expect(sortRows(rows, cols, 'gaa', 'asc', byName).map(r => r.name)).toEqual(['C', 'A', 'B']);
    expect(sortRows(rows, cols, 'gaa', 'desc', byName).map(r => r.name)).toEqual(['A', 'C', 'B']);
  });
  it('writes CSV lines safely: quotes, raw numbers and no formulas', () => {
    expect(csvLine(['Smith, J.', 'He said "hi"', 12, -3, null])).toBe('"Smith, J.","He said ""hi""",12,-3,');
    expect(csvLine(['=SUM(A1)', '-x', '@me'])).toBe("'=SUM(A1),'-x,'@me");
  });
});

describe('schedule CSV and RSS', () => {
  const game = {
    id: 9, date: '2026-12-07', time: '19:30:00', status: 'final', gameType: 'regular', gameNumber: '41', finalType: 'OT',
    homeScore: 3, awayScore: 4, home: { city: 'Stoneham', name: 'Granite' }, away: { city: 'Lakeport', name: 'Mariners' }, venueName: 'Memorial Arena',
  };
  it('lists games with results', () => {
    const csv = scheduleCsv([game, { ...game, id: 10, status: 'scheduled', time: null, finalType: null }], id => `https://x.test/games/${id}`);
    const lines = csv.trimEnd().split('\r\n');
    expect(lines[0]).toBe('Date,Time,Type,Game,Away,Away score,Home,Home score,Result,Venue,Link');
    expect(lines[1]).toBe('2026-12-07,19:30,Regular season,41,Lakeport Mariners,4,Stoneham Granite,3,Final/OT,Memorial Arena,https://x.test/games/9');
    expect(lines[2]).toBe('2026-12-07,TBA,Regular season,41,Lakeport Mariners,,Stoneham Granite,,,Memorial Arena,https://x.test/games/10');
  });
  it('words results, with REG as a plain final', () => {
    expect(resultText({ status: 'final', finalType: 'REG' })).toBe('Final');
    expect(resultText({ status: 'final', finalType: 'SO' })).toBe('Final/SO');
    expect(resultText({ status: 'postponed', finalType: null })).toBe('Postponed');
  });
  it('escapes XML and builds a feed', () => {
    expect(xmlEscape('<b>"Tom" & Jerry\'s</b>\u0007')).toBe('&lt;b&gt;&quot;Tom&quot; &amp; Jerry&apos;s&lt;/b&gt;');
    const xml = rssFeed({
      title: 'GLJHL News', link: 'https://x.test/news', description: 'News', self: 'https://x.test/api/v2/leagues/x/news.rss',
      items: [{ title: 'Win & more', link: 'https://x.test/news/a', summary: null, publishedAt: new Date('2026-12-07T12:00:00Z'), author: 'Staff', category: null, image: null }],
    });
    expect(xml).toContain('<title>Win &amp; more</title>');
    expect(xml).toContain('<pubDate>Mon, 07 Dec 2026 12:00:00 GMT</pubDate>');
    expect(xml).toContain('<dc:creator>Staff</dc:creator>');
    expect(xml).not.toContain('<description></description>');
  });
});

describe('calendar feed', () => {
  const g = {
    id: 5, date: '2026-12-12', time: '19:30', status: 'scheduled', gameType: 'regular', gameNumber: null, finalType: null, homeScore: 0, awayScore: 0,
    home: { city: 'Stoneham', name: 'Granite' }, away: { city: 'Lakeport', name: 'Mariners' }, venue: 'Arena; Rink 2', notes: null, streamUrl: null,
  };
  it('writes games in UTC with escaped text and folded lines', () => {
    const ics = buildCalendar({ name: 'GLJHL', games: [g, { ...g, id: 6, time: null }], tz: 'America/Toronto', gameUrl: id => `https://x.test/games/${id}`, host: 'x.test', now: Date.UTC(2026, 11, 1) });
    expect(ics.startsWith('BEGIN:VCALENDAR\r\n')).toBe(true);
    expect(ics).toContain('UID:game-5@x.test');
    expect(ics).toContain('DTSTART:20261213T003000Z');
    expect(ics).toContain('DTSTART;VALUE=DATE:20261212');
    expect(ics).toContain('SUMMARY:Lakeport Mariners at Stoneham Granite');
    expect(ics).toContain('LOCATION:Arena\\; Rink 2');
    expect(ics.split('\r\n').every(l => Buffer.byteLength(l) <= 75)).toBe(true);
  });
  it('escapes and folds', () => {
    expect(icsEscape('a,b;c\nd\\')).toBe('a\\,b\\;c\\nd\\\\');
    const folded = icsFold(`DESCRIPTION:${'é'.repeat(60)}`);
    expect(folded.split('\r\n').every(l => Buffer.byteLength(l) <= 75)).toBe(true);
    expect(folded.split('\r\n')[1].startsWith(' ')).toBe(true);
  });
});

describe('playoffs page helpers', () => {
  const team = (id: number, abbr: string) => ({ id, slug: abbr.toLowerCase(), city: abbr, name: 'Club', abbr, primaryColor: '#000', secondaryColor: '#fff', logoKey: null });
  const A = team(1, 'AAA');
  const B = team(2, 'BBB');
  const s = (wins: [number, number], winnerTeamId: number | null = null): Series => ({ high: A, low: B, wins: { 1: wins[0], 2: wins[1] }, games: [], winnerTeamId });
  it('says where a series stands', () => {
    expect(seriesStatus(s([0, 0]))).toBe('Not started');
    expect(seriesStatus(s([2, 2]))).toBe('Series tied 2-2');
    expect(seriesStatus(s([1, 3]))).toBe('BBB leads 3-1');
    expect(seriesStatus(s([4, 2], 1))).toBe('AAA wins 4-2');
    expect(seriesStatus({ ...s([0, 0]), low: null })).toBe('Bye');
  });
  it('finds the champion only when the final is won', () => {
    expect(championOf([{ series: [s([4, 1], 1), s([4, 0], 2)] }, { series: [s([3, 3])] }])).toBeNull();
    expect(championOf([{ series: [s([2, 4], 2)] }])?.abbr).toBe('BBB');
    expect(championOf([])).toBeNull();
  });

  it('measures the race to the nearest spot it can take', () => {
    const info = (id: number, div: number): TeamInfo => ({
      id, slug: `t${id}`, city: `T${id}`, name: 'Club', abbr: `T${id}`, primaryColor: '#000000', secondaryColor: '#ffffff', logoKey: null,
      active: true, divisionId: div, divisionName: div === 1 ? 'East' : 'West', conference: null, divisionSort: div,
    });
    const teams = [info(1, 1), info(2, 1), info(3, 1), info(4, 2), info(5, 2), info(6, 2)];
    const game = (h: number, a: number, hs: number, as: number): StandingsGame => ({ homeTeamId: h, awayTeamId: a, homeScore: hs, awayScore: as, finalType: 'REG' });
    // East: 1 (4 pts), 2 (2 pts), 3 (0 pts). West: 4 (4 pts), then 6 and 5 level on 2 points, 6 ahead on goal difference
    const sd = computeStandings(teams, [
      game(1, 2, 3, 1), game(1, 3, 2, 0), game(2, 3, 4, 1),
      game(4, 5, 2, 1), game(4, 6, 5, 2), game(5, 6, 3, 2), game(6, 5, 4, 1),
    ], new Map(), DEFAULT_SETTINGS);
    const plan = planPlayoffs(sd, normalizeFormat({ qualify: 'division', perGroup: 2, bracket: 'league' }));
    const race = chasing(plan);
    expect(race.map(c => c.team.id).sort()).toEqual([3, 5].sort());
    const t3 = race.find(c => c.team.id === 3)!;
    expect(t3).toMatchObject({ behind: 2, spot: '2nd in East', inHand: 0 });
    const t5 = race.find(c => c.team.id === 5)!;
    expect(t5.behind).toBe(0);
    expect(t5.spot).toBe('2nd in West');
    // closest first
    expect(race[0].team.id).toBe(5);
  });
});

describe('league directory', () => {
  const l = (name: string, level: string | null, region: string | null, tagline: string | null = null) => ({ name, shortName: null, abbreviation: name.slice(0, 3), level, region, country: 'Canada', tagline });
  const list = [l('Great Lakes Junior', 'Junior A', 'Ontario'), l('Québec Midget', 'U18 AAA', 'Québec'), l('Coastal U15', 'U15', 'Ontario', 'Hockey by the sea')];
  it('searches every word, ignoring accents and case, within the filters', () => {
    expect(filterLeagues(list, { q: 'quebec' }).map(x => x.name)).toEqual(['Québec Midget']);
    expect(filterLeagues(list, { q: 'ontario sea' }).map(x => x.name)).toEqual(['Coastal U15']);
    expect(filterLeagues(list, { region: 'Ontario' })).toHaveLength(2);
    expect(filterLeagues(list, { region: 'Ontario', level: 'U18 AAA' })).toHaveLength(0);
    expect(filterLeagues(list, { q: '  ' })).toHaveLength(3);
  });
  it('counts levels and regions, most common first', () => {
    expect(facets(list).regions).toEqual([['Ontario', 2], ['Québec', 1]]);
    expect(facets(list).levels.map(x => x[0])).toEqual(['Junior A', 'U15', 'U18 AAA']);
  });
});

describe('rules in words', () => {
  it('describes games and points', () => {
    expect(gameFormat(DEFAULT_SETTINGS.periods)).toEqual([
      'Games are three 20-minute periods.',
      'A game tied after regulation goes to 5 minutes of sudden-death overtime, then a shootout.',
      'In the playoffs, overtime is 20-minute periods until someone scores.',
    ]);
    expect(gameFormat({ count: 2, minutes: 25, otMinutes: 0, playoffOtMinutes: 0, shootout: false })).toEqual(['Games are two 25-minute periods.', 'A game tied after regulation ends in a tie.']);
    expect(pointSystem(DEFAULT_SETTINGS.points, DEFAULT_SETTINGS.periods).map(r => `${r.label}: ${r.value}`)).toEqual([
      'Win: 2 points', 'Overtime loss: 1 point', 'Shootout loss: 1 point', 'Regulation loss: 0 points',
    ]);
    expect(pointSystem({ win: 3, otl: 1, sol: 1, tie: 1 }, { count: 3, minutes: 15, otMinutes: 0, playoffOtMinutes: 10, shootout: false }).map(r => r.label)).toEqual(['Win', 'Tie', 'Regulation loss']);
  });
  it('links to a map search', () => {
    expect(mapUrl('Memorial Arena', null, 'Lakeport')).toBe('https://www.google.com/maps/search/?api=1&query=Memorial%20Arena%2C%20Lakeport');
  });
});

describe('player splits', () => {
  const opp = { id: 2, city: 'Lakeport', name: 'Mariners', abbr: 'LKP' };
  const row = (home: boolean, g: number, a: number): LogLike => ({ game: { date: '2026-12-01' }, home, opp, g, a, pim: 0, pm: 0, goalie: null });
  it('adds up home and away games', () => {
    const groups = splitsOf([row(true, 1, 1), row(false, 0, 2), row(true, 2, 0)], 3600);
    const ha = groups.find(x => x.title === 'Home and away')!;
    expect(ha.rows.map(r => [r.label, r.gp, r.g, r.a, r.pts])).toEqual([['Home', 2, 3, 1, 4], ['Away', 1, 0, 2, 2]]);
    expect(splitsOf([], 3600)).toEqual([]);
  });
});

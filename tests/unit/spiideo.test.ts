// Spiideo cameras: the SRT address taken apart for an SRT output, the output's name, when a game's
// broadcast goes live, the season schedule as a spreadsheet (and the days it covers), and what
// sends a camera's picture.
import { describe, expect, it } from 'vitest';
import { parseCsv } from '@/lib/office/csv';
import { CAMERA_SOURCES, SOURCE_LABEL, cameraSource, isCameraSource, sourceShort } from '@/lib/video/sources';
import {
  GO_LIVE_MINUTES, MAX_RANGE_DAYS, SCHEDULE_COLUMNS, broadcastGames, gameLink, goLiveAt, goLiveLocal, outputName, parseSrtUrl,
  scheduleCsv, scheduleRange, scheduleRows, type ScheduleGame, type ScheduleSetup,
} from '@/lib/video/spiideo';

const TZ = 'America/Toronto';

describe('parseSrtUrl', () => {
  it('takes apart the address the video service gives a camera', () => {
    // as cloudflare.ts ingestFrom writes it
    const q = new URLSearchParams({ streamid: 'f256e6ea9341d51eea64c9454659e576', passphrase: 'pass+word/1=' });
    expect(parseSrtUrl(`srt://live.cloudflare.com:778?${q}`)).toEqual({
      address: 'srt://live.cloudflare.com:778', host: 'live.cloudflare.com', port: 778,
      streamId: 'f256e6ea9341d51eea64c9454659e576', passphrase: 'pass+word/1=', options: {},
    });
  });

  it('reads the setting names in any case, keeps other settings, and values with # or spaces', () => {
    const s = parseSrtUrl('srt://ingest.example.net:9000/?StreamId=%23!%3A%3Ar%3Dlive%2Cm%3Dpublish&PASSPHRASE=a%20b&latency=200&mode=caller');
    expect(s).toMatchObject({ host: 'ingest.example.net', port: 9000, streamId: '#!::r=live,m=publish', passphrase: 'a b' });
    expect(s?.options).toEqual({ latency: '200', mode: 'caller' });
    // a raw # is part of the value, not the end of the address
    expect(parseSrtUrl('srt://h.example:1?streamid=#!::r=x')?.streamId).toBe('#!::r=x');
  });

  it('an address without settings, without a port, or with an IPv6 server', () => {
    expect(parseSrtUrl('srt://live.example.com:778')).toMatchObject({ port: 778, streamId: null, passphrase: null });
    expect(parseSrtUrl('srt://live.example.com')).toMatchObject({ address: 'srt://live.example.com', port: null });
    expect(parseSrtUrl('  srt://[2001:db8::1]:4200?streamid=x  ')).toMatchObject({ host: '[2001:db8::1]', port: 4200, streamId: 'x' });
    expect(parseSrtUrl('SRT://Live.Example.com:778')?.host).toBe('Live.Example.com');
  });

  it('empty settings count as missing; the first of a repeated one wins', () => {
    expect(parseSrtUrl('srt://h.example:1?streamid=&passphrase=')).toMatchObject({ streamId: null, passphrase: null });
    expect(parseSrtUrl('srt://h.example:1?streamid=a&streamid=b')?.streamId).toBe('a');
  });

  it('null for anything that isn’t an SRT address', () => {
    for (const bad of [null, undefined, '', 'rtmps://live.cloudflare.com:443/live/', 'srt://', 'srt://:778', 'srt://host:0', 'srt://host:70000',
      'srt://user@host:778', 'srt://host:77a', 'srt://ho st:778', 'https://srt.example.com']) {
      expect(parseSrtUrl(bad), String(bad)).toBeNull();
    }
  });
});

describe('the output and the broadcasts', () => {
  it('names the output after the platform and the rink', () => {
    expect(outputName('Sportnex', 'North Arena', 'Centre ice')).toBe('Sportnex – North Arena');
    expect(outputName('Sportnex', null, 'Centre ice')).toBe('Sportnex – Centre ice');
    expect(outputName('  ', '  North Arena ', 'x')).toBe('Sportnex – North Arena');
    expect(outputName('Hockey Live', '', '')).toBe('Hockey Live');
  });

  it('goes live 10 minutes before the start, in the league’s time', () => {
    expect(GO_LIVE_MINUTES).toBe(10);
    const g = { date: '2026-12-19', time: '19:00:00' };
    // 7 PM in Toronto in December is midnight UTC
    expect(new Date(goLiveAt(g, TZ)).toISOString()).toBe('2026-12-19T23:50:00.000Z');
    expect(goLiveLocal(g, TZ)).toEqual({ date: '2026-12-19', time: '18:50' });
    expect(goLiveLocal(g, TZ, 30)).toEqual({ date: '2026-12-19', time: '18:30' });
    // just after midnight: the broadcast goes live the evening before
    expect(goLiveLocal({ date: '2027-01-02', time: '00:05' }, TZ)).toEqual({ date: '2027-01-01', time: '23:55' });
    // across the change to summer time (Mar 14, 2027 in Toronto, 2 AM)
    expect(goLiveLocal({ date: '2027-03-14', time: '03:05' }, TZ)).toEqual({ date: '2027-03-14', time: '01:55' });
    // the game's own start, when it has one
    expect(goLiveLocal({ date: '2026-12-19', time: '19:00', startsAt: new Date('2026-12-20T01:30:00Z') }, TZ).time).toBe('20:20');
  });

  it('links to the game on the league site', () => {
    expect(gameLink('https://league.example.com', 42)).toBe('https://league.example.com/games/42');
    expect(gameLink('https://sportnex.app/nhl/', 42)).toBe('https://sportnex.app/nhl/games/42');
  });
});

describe('the season schedule', () => {
  const game = (id: number, o: Partial<ScheduleGame> = {}): ScheduleGame => ({
    id, date: '2026-12-19', time: '19:00:00', status: 'scheduled', gameNumber: String(id), home: 'North Bears', away: 'South Wolves', venue: 'North Arena', ...o,
  });
  const setup: ScheduleSetup = {
    timezone: TZ, output: 'Sportnex – North Arena', site: 'https://league.example.com',
    ingest: { rtmpsUrl: 'rtmps://live.cloudflare.com:443/live/', streamKey: 'key-123', srtUrl: 'srt://live.cloudflare.com:778?streamid=s1&passphrase=p1' },
  };

  it('keeps the games still to be played, in order, and leaves out cancelled and postponed ones', () => {
    const list = [
      game(5, { date: '2027-01-09' }), game(1, { time: '20:00' }), game(2, { time: '13:30' }), game(3, { status: 'cancelled' }),
      game(4, { status: 'postponed' }), game(6, { status: 'final' }), game(7, { status: 'live' }), game(8, { autoCancelled: true }),
      game(9, { time: null }),
    ];
    expect(broadcastGames(list).map(g => g.id)).toEqual([2, 1, 9, 5]);
  });

  it('writes one line per broadcast in the order of the columns', () => {
    expect(SCHEDULE_COLUMNS).toEqual([
      'Broadcast title', 'Date', 'Start time', 'Time zone', 'Go live (minutes before)', 'Home team', 'Away team', 'Venue',
      'Game number', 'Game page', 'Output name', 'RTMP server', 'Stream key', 'SRT address',
    ]);
    const [row] = scheduleRows([game(12)], setup);
    expect(row).toEqual([
      'South Wolves at North Bears', '2026-12-19', '19:00', TZ, '10', 'North Bears', 'South Wolves', 'North Arena', '12',
      'https://league.example.com/games/12', 'Sportnex – North Arena', 'rtmps://live.cloudflare.com:443/live/', 'key-123',
      'srt://live.cloudflare.com:778?streamid=s1&passphrase=p1',
    ]);
    expect(row).toHaveLength(SCHEDULE_COLUMNS.length);
  });

  it('leaves out what isn’t known: no time yet, no game number, a camera not connected', () => {
    const [row] = scheduleRows([game(3, { time: null, gameNumber: null })], { ...setup, ingest: null, goLiveMinutes: 15 });
    expect(row[2]).toBe('');
    expect(row[4]).toBe('15');
    expect(row[8]).toBe('');
    expect(row.slice(11)).toEqual(['', '', '']);
  });

  it('is a CSV file Excel opens as UTF-8, with the cells quoted where needed', () => {
    const csv = scheduleCsv([game(1, { home: 'Lac-Mégantic, Les Loups', venue: 'Aréna "Sud"' }), game(2, { status: 'cancelled' })], setup);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv.endsWith('\r\n')).toBe(true);
    const rows = parseCsv(csv);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual([...SCHEDULE_COLUMNS]);
    expect(rows[1][0]).toBe('South Wolves at Lac-Mégantic, Les Loups');
    expect(rows[1][5]).toBe('Lac-Mégantic, Les Loups');
    expect(rows[1][7]).toBe('Aréna "Sud"');
    expect(rows[1][10]).toBe('Sportnex – North Arena');
    // a header only when there is nothing to schedule
    expect(parseCsv(scheduleCsv([], setup))).toEqual([[...SCHEDULE_COLUMNS]]);
  });

  it('never lets a cell run as a formula in a spreadsheet', () => {
    const csv = scheduleCsv([game(1, { away: '=HYPERLINK("x")' })], setup);
    expect(parseCsv(csv)[1][0]).toBe('\'=HYPERLINK("x") at North Bears');
    expect(parseCsv(csv)[1][6]).toBe('\'=HYPERLINK("x")');
  });
});

describe('scheduleRange', () => {
  const today = '2026-12-14';

  it('runs from today to the end of the season unless days are chosen', () => {
    expect(scheduleRange({}, today, '2027-03-28')).toEqual({ from: today, to: '2027-03-28' });
    expect(scheduleRange({ from: '2027-01-01', to: '2027-01-31' }, today, '2027-03-28')).toEqual({ from: '2027-01-01', to: '2027-01-31' });
    expect(scheduleRange({ from: '2027-01-01' }, today, '2027-03-28')).toEqual({ from: '2027-01-01', to: '2027-03-28' });
  });

  it('six months on when the season’s end isn’t known or is past', () => {
    expect(scheduleRange({}, today, null)).toEqual({ from: today, to: '2027-06-14' });
    expect(scheduleRange({}, today, '2026-11-30')).toEqual({ from: today, to: '2027-06-14' });
  });

  it('never starts before today, never ends before it starts, and covers at most a season and a half', () => {
    expect(scheduleRange({ from: '2026-10-01', to: '2026-12-31' }, today, null)).toEqual({ from: today, to: '2026-12-31' });
    expect(scheduleRange({ from: '2027-02-01', to: '2027-01-01' }, today, null)).toEqual({ from: '2027-02-01', to: '2027-02-01' });
    expect(scheduleRange({ to: '2030-01-01' }, today, null).to).toBe('2028-06-14');
    expect(MAX_RANGE_DAYS).toBe(548);
  });

  it('ignores days that aren’t real', () => {
    for (const bad of ['2027-02-30', '2027-13-01', 'tomorrow', '2027-1-5', '', null, "2027-01-01' or 1=1"]) {
      expect(scheduleRange({ from: bad, to: bad }, today, '2027-03-28'), String(bad)).toEqual({ from: today, to: '2027-03-28' });
    }
  });
});

describe('what sends the picture', () => {
  it('knows the four kinds, with their words', () => {
    expect(CAMERA_SOURCES).toEqual(['spiideo', 'encoder', 'phone', 'other']);
    expect(SOURCE_LABEL.spiideo).toBe('A Spiideo camera');
    expect(SOURCE_LABEL.encoder).toBe('Streaming software or a hardware encoder');
    expect(sourceShort('spiideo')).toBe('Spiideo');
    expect(sourceShort('phone')).toBe('Phone');
  });

  it('anything else is “not said”', () => {
    expect(cameraSource('encoder')).toBe('encoder');
    for (const v of ['', null, undefined, 'SPIIDEO', 'obs', 3, ['spiideo']]) {
      expect(cameraSource(v)).toBeNull();
      expect(isCameraSource(v)).toBe(false);
    }
    expect(sourceShort(null)).toBeNull();
    expect(sourceShort('drone')).toBeNull();
  });
});

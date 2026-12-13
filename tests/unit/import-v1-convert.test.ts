// The V1 importer's conversions: times, passwords, settings and formats.
import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { verifyPassword } from '@/lib/auth/password';
import {
  alertPrefs, auditOp, bool, clockTime, convertPasswordHash, day, domainOf, email, int, leagueFromSettings, localTime, msTime,
  playoffFormat, purchaseStatus, social, utcTime, vapidFromV1,
} from '@/lib/import-v1/convert';
import { resolveSettings } from '@/lib/hockey/settings';

/** A password hash exactly as V1 (src/lib/auth.js) made it. */
function v1Hash(pw: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  return `scrypt$${salt}$${crypto.scryptSync(String(pw), salt, 64).toString('hex')}`;
}

describe('V1 times', () => {
  it('reads SQLite CURRENT_TIMESTAMP text as UTC', () => {
    expect(utcTime('2026-12-13 03:35:34')?.toISOString()).toBe('2026-12-13T03:35:34.000Z');
    expect(utcTime('2026-12-13T03:35:34.123Z')?.toISOString()).toBe('2026-12-13T03:35:34.123Z');
    expect(utcTime('2026-12-13 03:35:34+02:00')?.toISOString()).toBe('2026-12-13T01:35:34.000Z');
    expect(utcTime('2026-12-13')?.toISOString()).toBe('2026-12-13T00:00:00.000Z');
    expect(utcTime('')).toBeNull();
    expect(utcTime('yesterday')).toBeNull();
    expect(utcTime('2026-02-30 10:00:00')).toBeNull();
  });

  it('reads integer times as milliseconds (seconds when small)', () => {
    expect(msTime(1797132986309)?.toISOString()).toBe('2026-12-13T03:36:26.309Z');
    expect(msTime(1797132986)?.toISOString()).toBe('2026-12-13T03:36:26.000Z');
    expect(msTime('1797132986309')?.toISOString()).toBe('2026-12-13T03:36:26.309Z');
    expect(msTime(null)).toBeNull();
    expect(msTime(0)).toBeNull();
    expect(utcTime(1797132986309)?.toISOString()).toBe('2026-12-13T03:36:26.309Z');
  });

  it("reads the league's wall-clock times in its time zone, across daylight saving", () => {
    // news.published_at and drafts.draft_date are league-local
    expect(localTime('2026-12-11 22:30:00', 'America/Toronto')?.toISOString()).toBe('2026-12-12T03:30:00.000Z'); // EST
    expect(localTime('2026-07-01 19:30', 'America/Toronto')?.toISOString()).toBe('2026-07-01T23:30:00.000Z'); // EDT
    expect(localTime('2026-06-06 18:00', 'America/Vancouver')?.toISOString()).toBe('2026-06-07T01:00:00.000Z');
    expect(localTime('2026-06-06', 'America/Halifax')?.toISOString()).toBe('2026-06-06T03:00:00.000Z');
    expect(localTime(null, 'America/Toronto')).toBeNull();
  });

  it('keeps calendar days and clock times', () => {
    expect(day('2026-12-13')).toBe('2026-12-13');
    expect(day('2026-12-13 19:30:00')).toBe('2026-12-13');
    expect(day('13/12/2026')).toBeNull();
    expect(clockTime('19:30')).toBe('19:30');
    expect(clockTime('7:05')).toBe('07:05');
    expect(clockTime('19:30:00')).toBe('19:30');
    expect(clockTime('TBA')).toBeNull();
    expect(clockTime('25:00')).toBeNull();
  });

  it('reads numbers, flags and emails', () => {
    expect(int('12')).toBe(12);
    expect(int('')).toBeNull();
    expect(int('x')).toBeNull();
    expect(bool(1)).toBe(true);
    expect(bool(0)).toBe(false);
    expect(bool('0')).toBe(false);
    expect(bool(null, true)).toBe(true);
    expect(email('  Coach@Example.COM ')).toBe('coach@example.com');
    expect(email('not an email')).toBeNull();
  });
});

describe('V1 passwords', () => {
  it('carries a V1 hash over so the same password signs in on V2', async () => {
    const v2 = convertPasswordHash(v1Hash('team123-password'));
    expect(v2).toMatch(/^scrypt\$16384\$8\$1\$/);
    expect(await verifyPassword('team123-password', v2)).toBe(true);
    expect(await verifyPassword('team123-passwore', v2)).toBe(false);
  });

  it('gives up on hashes it does not know (the person resets their password)', () => {
    expect(convertPasswordHash('bcrypt$2b$10$abc')).toBeNull();
    expect(convertPasswordHash('scrypt$abc$123')).toBeNull();
    expect(convertPasswordHash('')).toBeNull();
    expect(convertPasswordHash(null)).toBeNull();
  });
});

describe('V1 settings', () => {
  it("keeps V1's own rules where V2's defaults differ, and only those", () => {
    const L = leagueFromSettings({ league_name: 'Timberline Junior Hockey League', league_short: 'TJHL', timezone: 'America/Toronto' });
    // V1 video was free by default, V2's is a package: the league stays free
    expect(L.settings.video?.access).toBe('free');
    expect(L.settings.points).toBeUndefined();
    expect(L.settings.tiebreakers).toBeUndefined();
    const r = resolveSettings(L.settings);
    expect(r.points).toEqual({ win: 2, otl: 1, sol: 1, tie: 1 });
    expect(r.video.gamePass).toEqual({ enabled: true, amount: 499, currency: 'cad' });
    expect(L.name).toBe('Timberline Junior Hockey League');
    expect(L.abbreviation).toBe('TJHL');
    expect(L.primaryColor).toBe('#0b2346');
  });

  it('maps every setting V2 knows', () => {
    const L = leagueFromSettings({
      league_name: 'Coastal League', league_short: '', timezone: 'America/Vancouver', primary_color: '#123456', accent_color: 'red',
      points_win: '3', points_otl: '1', points_sol: '0', points_tie: '1', tiebreakers: 'pts,w,h2h,nope,gf', clinch_marks: '0',
      period_minutes: '15', ot_minutes: '3', playoff_ot_minutes: '20', ap_game_limit: '10', review_pim: '10',
      video_access: 'paid', pass_game: '', pass_month: '999', pass_season: '4999', pass_currency: 'USD',
      recaps: 'off', recap_writer: 'claude', contact_email: 'Office@Coastal.test', contact_phone: '555-0100',
      facebook: 'www.facebook.com/coastal', twitter: 'https://x.com/coastal', instagram: 'javascript:alert(1)',
      site_url: 'https://www.coastalhockey.ca/', base_domain: 'coastalhockey.ca', waivers_on: '1', waiver_places: 'BC, AB',
      waiver_holidays: '2026-12-25 Christmas\nnot a date\n2027-01-01', history_complete: '1', totp_required: 'admin',
      schedule_matchups: '{"mode":"all"}', logo_url: '/uploads/logo.png',
    });
    const r = resolveSettings(L.settings);
    expect(r.points).toEqual({ win: 3, otl: 1, sol: 0, tie: 1 });
    expect(r.periods).toMatchObject({ minutes: 15, otMinutes: 3, playoffOtMinutes: 20 });
    expect(r.tiebreakers).toEqual(['pts', 'w', 'h2h', 'gf']);
    expect(L.warnings.join(' ')).toContain('nope');
    expect(r.clinch.show).toBe(false);
    expect(r.apGameLimit).toBe(10);
    expect(r.reviewMinutes).toBe(10);
    expect(r.video).toEqual({ access: 'package', gamePass: { enabled: false, amount: 799, currency: 'cad' } });
    expect(r.recaps).toEqual({ mode: 'off', writer: 'claude' });
    expect(L.passes).toEqual({ month: 999, season: 4999, currency: 'usd', sold: true });
    expect(L.abbreviation).toBe('CL');
    expect(L.timezone).toBe('America/Vancouver');
    expect(L.secondaryColor).toBe('#c8102e');
    expect(L.contactEmail).toBe('office@coastal.test');
    expect(L.social).toEqual({ facebook: 'https://www.facebook.com/coastal', x: 'https://x.com/coastal' });
    expect(L.domains).toEqual({ league: ['coastalhockey.ca'], baseDomain: 'coastalhockey.ca' });
    expect(L.logo).toBe('/uploads/logo.png');
    expect(L.settings.waivers).toMatchObject({ on: true, places: ['BC', 'AB'], holidays: [{ date: '2026-12-25', name: 'Christmas' }, { date: '2027-01-01', name: null }] });
    expect(L.settings).toMatchObject({ historyComplete: true, twoStepRequired: 'admin', scheduleMatchups: { mode: 'all' } });
    expect(L.settings).not.toHaveProperty('contactPhone');
    expect(L.contactPhone).toBe('555-0100');
  });

  it('falls back on a time zone V2 does not know', () => {
    const L = leagueFromSettings({ timezone: 'Mars/Olympus' });
    expect(L.timezone).toBe('America/Toronto');
    expect(L.warnings).toHaveLength(1);
  });

  it('uses the name given on the command line', () => {
    expect(leagueFromSettings({ league_name: 'Old' }, 'New Name').name).toBe('New Name');
  });
});

describe('V1 formats', () => {
  it("turns V1's playoff format (snake_case) into V2's", () => {
    const f = playoffFormat('{"qualify":"division","per_group":4,"total":8,"wildcards":2,"bracket":"division","winners_first":false,"reseed":true,"home":"2-2-1-1-1","rounds":[{"name":"Division Semifinals","best_of":5},{"name":"Final","best_of":7}],"scope":"x","size":8}');
    expect(f).toEqual({
      qualify: 'division', perGroup: 4, total: 8, wildcards: 2, bracket: 'division', winnersFirst: false, reseed: true, home: '2-2-1-1-1',
      rounds: [{ name: 'Division Semifinals', bestOf: 5 }, { name: 'Final', bestOf: 7 }],
    });
    expect(playoffFormat('not json')).toBeNull();
    expect(playoffFormat('')).toBeNull();
  });

  it("turns V1's alert choices into V2's", () => {
    expect(alertPrefs('{"push":{"start":true,"goal":false,"final":true},"email":{"gameday":false,"digest":true}}')).toEqual({
      gameStart: true, goals: false, finals: true, emailGameDay: false, dailyReport: true,
    });
    // emails about postponed and cancelled games, and the office's phone alerts
    expect(alertPrefs('{"push":{"office":false},"email":{"change":true,"office":false}}')).toEqual({ emailChanges: true, staffEmail: false, staffPush: false });
    expect(alertPrefs('{}')).toBeNull();
    expect(alertPrefs('nope')).toBeNull();
  });

  it('reads V1’s push keys in the form V2 keeps them', () => {
    const publicKey = `B${'a'.repeat(86)}`;
    const d = 'b'.repeat(43);
    expect(vapidFromV1(JSON.stringify({ publicKey, privateJwk: { kty: 'EC', crv: 'P-256', d, x: 'x', y: 'y' } }))).toEqual({ publicKey, privateKey: d });
    expect(vapidFromV1(JSON.stringify({ publicKey, privateKey: d }))).toEqual({ publicKey, privateKey: d });
    expect(vapidFromV1(JSON.stringify({ publicKey: 'short', privateJwk: { d } }))).toBeNull();
    expect(vapidFromV1('nope')).toBeNull();
    expect(vapidFromV1(null)).toBeNull();
  });

  it('keeps web addresses only in social links, and finds domain names', () => {
    expect(social({ facebook: 'facebook.com/x', youtube: 'https://youtube.com/@x' })).toEqual({ youtube: 'https://youtube.com/@x' });
    expect(domainOf('https://www.TJHL.ca/')).toBe('tjhl.ca');
    expect(domainOf('stallions.tjhl.ca')).toBe('stallions.tjhl.ca');
    expect(domainOf('localhost:3000')).toBeNull();
    expect(domainOf('tjhl.up.railway.app')).toBeNull();
    expect(domainOf('10.0.0.1')).toBeNull();
  });

  it('maps statuses and change kinds', () => {
    expect(purchaseStatus('ended')).toBe('expired');
    expect(purchaseStatus('active')).toBe('active');
    expect(purchaseStatus('refunded')).toBe('refunded');
    expect(auditOp('add')).toBe('insert');
    expect(auditOp('change')).toBe('update');
    expect(auditOp('delete')).toBe('delete');
  });
});

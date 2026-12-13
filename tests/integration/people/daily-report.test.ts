// The daily report against the database: what each person sees (the league's admins everything,
// a team's managers the league's news and their own team's), sent at the league's hour once a day
// to those who get it, and the office's fan numbers and alert settings.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbAvailable, truncateAll } from '../../helpers/db';

const ok = await dbAvailable();

/** A time zone where it is 10 in the morning now, so the report is due whenever the test runs. */
function zoneAtTen(now = new Date()): string {
  let east = (10 - now.getUTCHours() + 48) % 24;
  if (east > 14) east -= 24;
  return east >= 0 ? `Etc/GMT-${east}` : `Etc/GMT+${-east}`;
}

describe.skipIf(!ok)('daily report', () => {
  let q: <R = Record<string, unknown>>(sql: string, args?: unknown[]) => Promise<R[]>;
  const reports = async () => q<{ to_addr: string; subject: string; body_text: string }>(`select to_addr, subject, body_text from email_log where kind = 'report' order by id`);

  beforeAll(async () => {
    await truncateAll();
    const { pool } = await import('@/db');
    q = async (sql, args) => (await pool.query(sql, args)).rows;
    await q(`insert into leagues (id, slug, name, abbreviation, timezone) values (1, 'test-league', 'Test League', 'TL', $1)`, [zoneAtTen()]);
    await q(`
      insert into users (id, email, name, alert_prefs, email_verified_at) values
        (1, 'admin@example.test', 'Admin', '{}', now()), (2, 'aces@example.test', 'Aces GM', '{}', now()),
        (3, 'bears@example.test', 'Bears GM', '{"dailyReport": false}', now()), (4, 'keen@example.test', 'Keen Admin', '{"dailyReport": true}', now()),
        (5, 'fan@example.test', 'Fan', '{"emailFinals": true}', now()), (6, 'fan2@example.test', 'Fan 2', '{}', null);
      insert into teams (id, league_id, slug, city, name, abbr) values (1, 1, 'aces', 'Alpha', 'Aces', 'AAA'), (2, 1, 'bears', 'Beta', 'Bears', 'BBB');
      insert into league_members (league_id, user_id, role, team_id) values (1, 1, 'admin', null), (1, 4, 'admin', null), (1, 2, 'team', 1), (1, 3, 'team', 2);
      insert into seasons (id, league_id, name, is_current) values (1, 1, 'This season', true);
      insert into trades (id, league_id, status, season_id, decided_by, decided_at) values (1, 1, 'approved', 1, 1, now());
      insert into trade_teams (trade_id, team_id, status) values (1, 1, 'accepted'), (1, 2, 'accepted');
      insert into trade_items (trade_id, from_team_id, to_team_id, kind, description) values (1, 1, 2, 'other', 'Future considerations'), (1, 2, 1, 'other', 'A bag of pucks');
      insert into waivers (id, league_id, team_id, first_name, last_name, position, placed_at, clears_at, status) values
        (1, 1, 2, 'Kim', 'Prospect', 'D', now(), now() + interval '2 days', 'on');
      insert into suspensions (id, league_id, season_id, team_id, person_type, person_name, infraction, kind, games, start_date, status, public) values
        (1, 1, 1, 1, 'player', 'Alex Roy', 'Match penalty', 'games', 3, current_date, 'active', true),
        (2, 1, 1, 2, 'player', 'Sam Lee', 'Fighting', 'games', 1, current_date, 'active', false);
      insert into team_follows (user_id, team_id, league_id) values (5, 1, 1), (5, 2, 1), (6, 1, 1);
      insert into league_follows (user_id, league_id) values (6, 1);
    `);
  });
  afterAll(async () => {
    const { pool } = await import('@/db');
    await pool.end();
  });

  it('shows each person the league’s news and their own team’s', async () => {
    const { buildReport } = await import('@/lib/people/daily-report');
    const { getLeagueById } = await import('@/lib/leagues');
    const league = (await getLeagueById(1))!;
    const aces = await buildReport(league, { admin: false, teamIds: [1] });
    expect(aces.empty).toBe(false);
    expect(aces.sections!.map(s => s.title)).toEqual(['Trades', 'Waivers', 'Suspensions', 'Waiting for you']);
    expect(aces.sections![0].items).toEqual(['The Aces get A bag of pucks; the Bears get Future considerations.']);
    expect(aces.sections![1].items[0]).toMatch(/^New: Kim Prospect \(D\), from the Bears\. Claims close /);
    // the Bears' suspension isn't public: their managers and the league see it, not the Aces'
    expect(aces.sections![2].items).toEqual(['Alex Roy (Aces): 3 games, for Match penalty.']);
    expect(aces.sections![3].items).toEqual(['1 player on waivers you can still claim']);
    const admin = await buildReport(league, { admin: true, teamIds: [] });
    expect(admin.sections!.find(s => s.title === 'Suspensions')!.items).toHaveLength(2);
  });

  it('goes at the league’s hour, once, to those who get it', async () => {
    const { sendDailyReports } = await import('@/lib/people/daily-report');
    expect(await sendDailyReports()).toEqual({ sent: 1 });
    expect((await reports()).map(r => r.to_addr)).toEqual(['aces@example.test']);
    expect(await sendDailyReports()).toEqual({ sent: 0 });
    // admins who chose it, once the league lets them
    await q(`update leagues set settings = '{"digest": {"on": true, "hour": 7, "admins": true}}' where id = 1`);
    const { clearAllCaches } = await import('@/lib/cache');
    clearAllCaches();
    expect(await sendDailyReports()).toEqual({ sent: 1 });
    expect((await reports()).map(r => r.to_addr)).toEqual(['aces@example.test', 'keen@example.test']);
    // a league that turned it off, or a report hour not reached yet
    await q(`delete from alerts_sent`);
    await q(`update leagues set settings = '{"digest": {"on": false}}' where id = 1`);
    expect(await sendDailyReports()).toEqual({ sent: 0 });
    await q(`update leagues set settings = '{"digest": {"on": true, "hour": 12}}' where id = 1`);
    expect(await sendDailyReports()).toEqual({ sent: 0 });
    await q(`update leagues set settings = '{}' where id = 1`);
  });

  it('counts the fans without naming them, and saves the league’s alert settings', async () => {
    const { fanNumbers, recentAlerts, saveAlertSettings } = await import('@/lib/office/fans');
    const n = await fanNumbers(1);
    expect(n).toMatchObject({ followers: 2, verified: 1, newThisWeek: 2, withDevices: 0, withEmails: 1 });
    expect([...n.byTeam].sort()).toEqual([[1, 2], [2, 1]]);
    // one line per alert: the emails of one alert together
    await q(`insert into alerts_sent (key, league_id, kind, title, emails, devices, delivered, created_at) values
      ('final:9:u1', 1, 'email-final', 'Final: Aces 3, Bears 2', 1, 0, 0, now() - interval '1 hour'),
      ('final:9:u2', 1, 'email-final', 'Final: Aces 3, Bears 2', 1, 0, 0, now() - interval '1 hour'),
      ('push-final:9', 1, 'push-final', 'Final: Aces 3, Bears 2', 0, 3, 2, now())`);
    expect((await recentAlerts(1)).map(a => [a.kind, a.emails, a.devices, a.delivered])).toEqual([['push-final', 0, 3, 2], ['email-final', 2, 0, 0]]);
    const { db } = await import('@/db');
    await db.transaction(tx => saveAlertSettings(tx, 1, { on: false, gamedayHour: 9 }, { on: true, hour: 6, admins: false }));
    const [l] = await q<{ settings: Record<string, unknown> }>('select settings from leagues where id = 1');
    expect(l.settings).toMatchObject({ alerts: { on: false, gamedayHour: 9 }, digest: { on: true, hour: 6, admins: false } });
    const { fanAlertSettings, reportSettings } = await import('@/lib/accounts/alert-settings');
    expect(fanAlertSettings(l.settings)).toEqual({ on: false, gamedayHour: 9 });
    expect(reportSettings(l.settings)).toEqual({ on: true, hour: 6, admins: false });
  });
});

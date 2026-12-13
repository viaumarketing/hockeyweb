// Alerts on phones and computers (web push) against the database: the platform's keys are made
// once, only real push services and working keys are accepted, devices come and go, gone devices
// are removed, and fans get game alerts once each, only while they're true. web-push is replaced:
// nothing leaves the machine.
import { createECDH } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { dbAvailable, truncateAll } from '../../helpers/db';

const h = vi.hoisted(() => ({
  pushed: [] as { endpoint: string; body: string }[],
  fail: new Map<string, number>(),
}));
vi.mock('web-push', () => {
  class WebPushError extends Error {
    constructor(msg: string, public statusCode: number) {
      super(msg);
    }
  }
  return {
    WebPushError,
    generateVAPIDKeys: () => ({ publicKey: `B${'x'.repeat(86)}`, privateKey: 'y'.repeat(43) }),
    sendNotification: vi.fn(async (sub: { endpoint: string }, body: string) => {
      const code = h.fail.get(sub.endpoint);
      if (code) throw new WebPushError(`Received unexpected response code ${code}`, code);
      h.pushed.push({ endpoint: sub.endpoint, body });
      return { statusCode: 201, body: '', headers: {} };
    }),
  };
});

const ok = await dbAvailable();
const key = () => createECDH('prime256v1').generateKeys().toString('base64url');
const auth = () => Buffer.alloc(16, 7).toString('base64url');
const sub = (endpoint: string) => ({ endpoint, keys: { p256dh: key(), auth: auth() } });

describe.skipIf(!ok)('web push', () => {
  let q: <R = Record<string, unknown>>(sql: string, args?: unknown[]) => Promise<R[]>;
  let push: typeof import('@/lib/accounts/push');
  let games: typeof import('@/lib/accounts/game-push');
  let today: string;

  beforeAll(async () => {
    await truncateAll();
    const { pool } = await import('@/db');
    q = async (sql, args) => (await pool.query(sql, args)).rows;
    push = await import('@/lib/accounts/push');
    games = await import('@/lib/accounts/game-push');
    today = (await import('@/lib/dates')).todayIn('America/Toronto');
    await q(`
      insert into leagues (id, slug, name, abbreviation, timezone) values (1, 'test-league', 'Test League', 'TL', 'America/Toronto');
      insert into users (id, email, name, alert_prefs) values (1, 'fan@example.test', 'Fan', '{}'), (2, 'quiet@example.test', 'Quiet', '{"goals": false}'), (3, 'other@example.test', 'Other', '{}');
      insert into teams (id, league_id, slug, city, name, abbr) values (1, 1, 'aces', 'Alpha', 'Aces', 'AAA'), (2, 1, 'bears', 'Beta', 'Bears', 'BBB');
      insert into seasons (id, league_id, name, is_current) values (1, 1, 'This season', true);
      insert into team_follows (user_id, team_id, league_id) values (1, 1, 1), (2, 2, 1);
      insert into players (id, league_id, first_name, last_name, position) values (1, 1, 'Alex', 'Roy', 'C'), (2, 1, 'Sam', 'Lee', 'D');
    `);
  });
  beforeEach(() => {
    h.pushed.length = 0;
    h.fail.clear();
  });
  afterAll(async () => {
    const { pool } = await import('@/db');
    await pool.end();
  });

  it('makes the platform keys once', async () => {
    const a = await push.vapidKeys();
    expect(a.publicKey).toHaveLength(87);
    expect(await push.vapidPublicKey()).toBe(a.publicKey);
    expect(await q(`select key from secrets where key = 'push.vapid'`)).toHaveLength(1);
  });

  it('accepts real push services with working keys only', () => {
    expect(push.parseSubscription(sub('https://fcm.googleapis.com/fcm/send/abc'))).not.toBeNull();
    expect(push.parseSubscription(sub('https://web.push.apple.com/QABC'))).not.toBeNull();
    expect(push.parseSubscription(sub('https://updates.push.services.mozilla.com/wpush/v2/abc'))).not.toBeNull();
    expect(push.parseSubscription(sub('https://evil.example.com/fcm/send/abc'))).toBeNull();
    expect(push.parseSubscription(sub('http://fcm.googleapis.com/fcm/send/abc'))).toBeNull();
    expect(push.parseSubscription(sub('https://fcm.googleapis.com:8443/x'))).toBeNull();
    expect(push.parseSubscription({ endpoint: 'https://fcm.googleapis.com/x', keys: { p256dh: Buffer.alloc(65, 4).toString('base64url'), auth: auth() } })).toBeNull();
    expect(push.parseSubscription({ endpoint: 'https://fcm.googleapis.com/x', keys: { p256dh: key(), auth: 'short' } })).toBeNull();
    expect(push.deviceName('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36')).toBe('Chrome on Android');
    expect(push.deviceName('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1')).toBe('Safari on iPhone');
  });

  it('adds, renews and removes devices', async () => {
    await push.addDevice(1, push.parseSubscription(sub('https://fcm.googleapis.com/fcm/send/fan-1'))!, 'Mozilla/5.0 (Windows NT 10.0) Chrome/131.0');
    expect((await push.devicesOf(1)).map(d => [d.endpoint, d.device])).toEqual([['https://fcm.googleapis.com/fcm/send/fan-1', 'Chrome on Windows']]);
    // the browser renewed it: the old address vouches for the account
    expect(await push.renewDevice('https://fcm.googleapis.com/fcm/send/fan-1', push.parseSubscription(sub('https://fcm.googleapis.com/fcm/send/fan-2'))!)).toBe(true);
    expect(await push.renewDevice('https://fcm.googleapis.com/fcm/send/unknown', push.parseSubscription(sub('https://fcm.googleapis.com/fcm/send/x'))!)).toBe(false);
    expect((await push.devicesOf(1)).map(d => d.endpoint)).toEqual(['https://fcm.googleapis.com/fcm/send/fan-2']);
    // someone else can't remove it
    expect(await push.removeDevice(3, { endpoint: 'https://fcm.googleapis.com/fcm/send/fan-2' })).toBe(false);
    for (let i = 0; i < push.MAX_DEVICES + 2; i++) await push.addDevice(3, push.parseSubscription(sub(`https://fcm.googleapis.com/fcm/send/o-${i}`))!);
    expect(await push.devicesOf(3)).toHaveLength(push.MAX_DEVICES);
    await q('delete from push_subscriptions where user_id = 3');
  });

  it('removes a device the push service says is gone, and counts failures', async () => {
    await push.addDevice(3, push.parseSubscription(sub('https://fcm.googleapis.com/fcm/send/gone'))!);
    await push.addDevice(3, push.parseSubscription(sub('https://fcm.googleapis.com/fcm/send/flaky'))!);
    h.fail.set('https://fcm.googleapis.com/fcm/send/gone', 410);
    h.fail.set('https://fcm.googleapis.com/fcm/send/flaky', 500);
    expect(await push.pushTo([3], { title: 'Hi', body: 'There', url: '/' })).toEqual({ devices: 2, delivered: 0, failed: 2 });
    expect(await q(`select endpoint, fails from push_subscriptions where user_id = 3`)).toEqual([{ endpoint: 'https://fcm.googleapis.com/fcm/send/flaky', fails: 1 }]);
    h.fail.clear();
    expect(await push.pushToDevice(3, { endpoint: 'https://fcm.googleapis.com/fcm/send/flaky' }, { title: 'Test', body: 'x', url: '/' })).toMatchObject({ delivered: 1 });
    expect(await q(`select fails, last_ok_at is not null as ok from push_subscriptions where user_id = 3`)).toEqual([{ fails: 0, ok: true }]);
    await q('delete from push_subscriptions where user_id = 3');
  });

  it('sends a goal half a minute on only if it still stands, then the final once', async () => {
    await push.addDevice(2, push.parseSubscription(sub('https://fcm.googleapis.com/fcm/send/quiet'))!);
    await q(`insert into games (id, league_id, season_id, date, home_team_id, away_team_id, status) values (1, 1, 1, $1, 1, 2, 'live')`, [today]);
    await q(`insert into game_events (id, league_id, game_id, type, team_id, period, elapsed, player_id, assist1_id) values
      (1, 1, 1, 'goal', 1, 1, 300, 1, null), (2, 1, 1, 'goal', 2, 2, 60, 2, null), (3, 1, 1, 'goal', 1, 2, 500, 1, null)`);
    // the followers of both teams
    expect(await games.sendStartPush(1)).toEqual({ sent: 2 });
    expect(JSON.parse(h.pushed[0].body)).toMatchObject({ title: 'Game on: Bears at Aces' });
    // the Bears' follower turned goal alerts off
    expect((await games.sendGoalPush(1, 1)).sent).toBe(1);
    expect(JSON.parse(h.pushed.at(-1)!.body)).toMatchObject({ title: 'Goal Aces! Aces 1, Bears 0', body: 'A. Roy (unassisted) · 1st 5:00' });
    expect((await games.sendGoalPush(1, 1)).sent).toBe(0); // once
    expect((await games.sendGoalPush(1, 2)).sent).toBe(1);
    expect(JSON.parse(h.pushed.at(-1)!.body)).toMatchObject({ title: 'Goal Bears! Bears 1, Aces 1' }); // level: the visitors first
    expect(h.pushed.filter(p => p.endpoint.endsWith('/quiet'))).toHaveLength(1); // the start only
    // taken back before its half minute was up
    await q('delete from game_events where id = 3');
    expect((await games.sendGoalPush(1, 3)).sent).toBe(0);
    await q(`update games set status = 'final', home_score = 1, away_score = 1, final_type = 'REG' where id = 1`);
    expect((await games.sendFinalPush(1)).sent).toBe(2);
    expect(JSON.parse(h.pushed.at(-1)!.body).title).toMatch(/^Final: /);
    expect((await games.sendFinalPush(1)).sent).toBe(0);
    expect(await q(`select key, devices, delivered, emails from alerts_sent where key = 'push-final:1'`)).toEqual([{ key: 'push-final:1', devices: 2, delivered: 2, emails: 0 }]);
  });

  it('sends nothing for a league that turned its fans’ alerts off', async () => {
    await q(`update leagues set settings = '{"alerts": {"on": false}}' where id = 1`);
    await q(`insert into games (id, league_id, season_id, date, home_team_id, away_team_id, status) values (2, 1, 1, $1, 1, 2, 'postponed')`, [today]);
    expect(await games.sendChangePush(2, 'postponed')).toEqual({ sent: 0 });
    await q(`update leagues set settings = '{}' where id = 1`);
    expect(await games.sendChangePush(2, 'postponed')).toEqual({ sent: 2 });
  });
});

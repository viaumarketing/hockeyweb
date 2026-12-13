// League office alerts against the database: trades, waivers and suspensions are told once, to the
// right people, never to the person who made the change, and only to those who still want them
// (emails and phone alerts each on unless turned off). Penalties for the review list are told to
// the admins once, and only while they still need a look. web-push is replaced: nothing leaves.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { dbAvailable, truncateAll } from '../../helpers/db';

const h = vi.hoisted(() => ({ pushed: [] as { endpoint: string; body: string }[] }));
vi.mock('web-push', () => ({
  generateVAPIDKeys: () => ({ publicKey: `B${'A'.repeat(86)}`, privateKey: 'C'.repeat(43) }),
  sendNotification: vi.fn(async (sub: { endpoint: string }, body: string) => {
    h.pushed.push({ endpoint: sub.endpoint, body });
    return { statusCode: 201, body: '', headers: {} };
  }),
  WebPushError: class WebPushError extends Error {
    statusCode = 0;
  },
}));

const ok = await dbAvailable();

describe.skipIf(!ok)('league office alerts', () => {
  let q: <R = Record<string, unknown>>(sql: string, args?: unknown[]) => Promise<R[]>;
  let sweep: (now?: Date, league?: number | null) => Promise<number>;
  const mails = async () => q<{ to_addr: string; subject: string; kind: string }>('select to_addr, subject, kind from email_log order by id');
  const fresh = async () => {
    const all = await mails();
    await q('delete from email_log');
    return all;
  };

  beforeAll(async () => {
    await truncateAll();
    const { pool } = await import('@/db');
    q = async (sql, args) => (await pool.query(sql, args)).rows;
    sweep = (await import('@/lib/people/staff-alerts')).sweepOfficeAlerts;
    await pool.query(`
      insert into leagues (id, slug, name, abbreviation) values (1, 'test-league', 'Test League', 'TL');
      insert into users (id, email, name, alert_prefs) values
        (1, 'admin@example.test', 'Admin', '{}'), (2, 'aces@example.test', 'Aces GM', '{}'), (3, 'bears@example.test', 'Bears GM', '{}'),
        (4, 'cats@example.test', 'Cats GM', '{"staffEmail": false}'), (5, 'quiet@example.test', 'Quiet Admin', '{"staffEmail": false, "staffPush": false}');
      insert into teams (id, league_id, slug, city, name, abbr) values (1, 1, 'aces', 'Alpha', 'Aces', 'AAA'), (2, 1, 'bears', 'Beta', 'Bears', 'BBB'), (3, 1, 'cats', 'Gamma', 'Cats', 'CCC');
      insert into league_members (league_id, user_id, role, team_id) values (1, 1, 'admin', null), (1, 5, 'admin', null), (1, 2, 'team', 1), (1, 3, 'team', 2), (1, 4, 'team', 3);
      insert into seasons (id, league_id, name, is_current) values (1, 1, 'This season', true);
      insert into push_subscriptions (user_id, endpoint, p256dh, auth, device) values
        (4, 'https://fcm.googleapis.com/fcm/send/cats-phone', 'key', 'auth', 'Chrome on Android'),
        (5, 'https://fcm.googleapis.com/fcm/send/quiet-phone', 'key', 'auth', 'Chrome on Android');
    `);
  });
  afterAll(async () => {
    const { pool } = await import('@/db');
    await pool.end();
  });

  it('tells the other team about a trade proposal, then the league, then both teams', async () => {
    await q(`
      insert into trades (id, league_id, status, season_id, created_by, proposed_by_team_id) values (1, 1, 'pending', 1, 2, 1);
      insert into trade_teams (trade_id, team_id, status, decided_by, decided_at) values (1, 1, 'accepted', 2, now()), (1, 2, 'pending', null, null);
      insert into trade_items (trade_id, from_team_id, to_team_id, kind, description) values (1, 1, 2, 'other', 'Future considerations'), (1, 2, 1, 'other', 'A bag of pucks');
    `);
    expect(await sweep()).toBe(1);
    expect(await fresh()).toEqual([{ to_addr: 'bears@example.test', subject: 'Trade proposal: Aces and Bears', kind: 'office-trade' }]);
    expect(await sweep()).toBe(0); // once

    await q(`update trade_teams set status = 'accepted', decided_by = 3, decided_at = now() where trade_id = 1 and team_id = 2;
      update trades set status = 'league' where id = 1`);
    await sweep();
    expect(await fresh()).toEqual([{ to_addr: 'admin@example.test', subject: 'Trade to approve: Aces and Bears', kind: 'office-trade' }]);

    await q(`update trades set status = 'approved', decided_by = 1, decided_at = now(), effective_date = current_date where id = 1`);
    await sweep();
    const done = await fresh();
    expect(done.map(m => m.to_addr).sort()).toEqual(['aces@example.test', 'bears@example.test']);
    expect(done[0].subject).toBe('Trade approved: Aces and Bears');
  });

  it('tells a proposing team its trade was turned down', async () => {
    await q(`
      insert into trades (id, league_id, status, season_id, created_by, proposed_by_team_id, decided_at, league_note) values (2, 1, 'rejected', 1, 3, 2, now(), 'Turned down by the Gamma Cats');
      insert into trade_teams (trade_id, team_id, status, decided_by, decided_at) values (2, 2, 'accepted', 3, now()), (2, 3, 'rejected', 4, now());
    `);
    await sweep();
    expect(await fresh()).toEqual([{ to_addr: 'bears@example.test', subject: 'Trade turned down: Bears and Cats', kind: 'office-trade' }]);
  });

  it('tells the other teams about waivers, and the league when claims close', async () => {
    h.pushed.length = 0;
    await q(`
      insert into player_lists (id, league_id, name, slug, kind) values (1, 1, 'Protected list', 'protected', 'protected');
      insert into list_entries (id, league_id, list_id, team_id, player_id, first_name, last_name) values (1, 1, 1, 1, null, 'Kim', 'Prospect');
      insert into waivers (id, league_id, list_id, entry_id, team_id, first_name, last_name, position, placed_at, placed_by, clears_at, status)
        values (1, 1, 1, 1, 1, 'Kim', 'Prospect', 'D', now(), 2, now() + interval '2 days', 'on');
    `);
    await sweep();
    // the Cats' manager turned office emails off, but still gets the phone alert
    expect(await fresh()).toEqual([{ to_addr: 'bears@example.test', subject: 'On waivers: Kim Prospect (D)', kind: 'office-waiver' }]);
    expect(h.pushed.map(p => p.endpoint)).toEqual(['https://fcm.googleapis.com/fcm/send/cats-phone']);
    expect(JSON.parse(h.pushed[0].body)).toMatchObject({ title: 'On waivers: Kim Prospect (D)', url: expect.stringMatching(/\/office\/test-league\/movement\/waivers\/1$/) });

    await q(`insert into waiver_claims (waiver_id, team_id, status, created_by) values (1, 2, 'pending', 3);
      update waivers set clears_at = now() where id = 1`);
    const { settleWaivers } = await import('@/lib/people/waivers');
    expect(await settleWaivers(1)).toEqual([1]);
    await sweep();
    expect(await fresh()).toEqual([{ to_addr: 'admin@example.test', subject: 'Waiver claims to decide: Kim Prospect', kind: 'office-waiver' }]);

    await q(`update waiver_claims set status = 'approved', decided_by = 1, decided_at = now() where waiver_id = 1;
      update waivers set status = 'claimed', claim_id = (select id from waiver_claims where waiver_id = 1), ended_at = now(), ended_by = 1 where id = 1`);
    await sweep();
    expect((await fresh()).map(m => `${m.to_addr}: ${m.subject}`).sort()).toEqual([
      'aces@example.test: Kim Prospect was claimed',
      'bears@example.test: Waiver claim approved: Kim Prospect',
    ]);
  });

  it('tells the team about a suspension, and skips what happened before the league came over', async () => {
    await q(`insert into suspensions (id, league_id, season_id, team_id, person_type, person_name, infraction, kind, games, start_date, status, created_by)
      values (1, 1, 1, 2, 'player', 'Sam Lee', 'Match penalty', 'games', 3, current_date, 'active', 1),
             (2, 1, 1, 2, 'player', 'Old Case', 'Fighting', 'games', 1, current_date - 30, 'active', 1)`);
    await q(`update suspensions set created_at = (select created_at from leagues where id = 1) - interval '1 hour' where id = 2`);
    await sweep();
    expect(await fresh()).toEqual([{ to_addr: 'bears@example.test', subject: 'Sam Lee is suspended: 3 games', kind: 'office-suspension' }]);
  });

  it('tells the admins about a penalty to review once, while it still needs a look', async () => {
    const { reviewAlert } = await import('@/lib/people/staff-alerts');
    await q(`
      insert into players (id, league_id, first_name, last_name, position) values (1, 1, 'Alex', 'Roy', 'C');
      insert into games (id, league_id, season_id, date, home_team_id, away_team_id, status) values (1, 1, 1, current_date, 1, 2, 'live');
      insert into game_events (id, league_id, game_id, type, team_id, period, elapsed, player_id, infraction, pim) values
        (1, 1, 1, 'penalty', 1, 2, 300, 1, 'Game misconduct', 10),
        (2, 1, 1, 'penalty', 1, 2, 400, 1, 'Tripping', 2),
        (3, 1, 1, 'penalty', 1, 3, 100, 1, 'Match penalty', 5);
      insert into penalty_reviews (event_id, decided_by) values (3, 1);
    `);
    expect(await reviewAlert(1, 2)).toBe(false); // nothing to review
    expect(await reviewAlert(1, 3)).toBe(false); // decided already
    expect(await reviewAlert(1, 1)).toBe(true);
    expect(await reviewAlert(1, 1)).toBe(false); // once
    const sent = await fresh();
    expect(sent).toHaveLength(1); // the quiet admin turned office emails off
    expect(sent[0]).toMatchObject({ to_addr: 'admin@example.test', kind: 'office-review' });
    expect(sent[0].subject).toBe('Penalty to review: Alex Roy (AAA), Game misconduct');
  });

  it('lets a person turn office emails off from the email', async () => {
    const { readUnsubscribeToken, turnOffEmails, unsubscribeToken } = await import('@/lib/accounts/alerts');
    const link = await readUnsubscribeToken(await unsubscribeToken(3, 'office'));
    expect(link).toMatchObject({ userId: 3, kind: 'office', name: 'league office emails' });
    await turnOffEmails(3, 'office');
    const [u] = await q<{ alert_prefs: Record<string, boolean> }>('select alert_prefs from users where id = 3');
    expect(u.alert_prefs.staffEmail).toBe(false);
  });
});

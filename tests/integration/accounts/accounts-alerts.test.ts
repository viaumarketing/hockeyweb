// Alert emails for followed teams (final scores, game day, postponements): sent once per person,
// only when wanted and only around the game's day, with working unsubscribe links. Runs on the
// demo league data.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db, pool } from '@/db';
import { alertsSent } from '@/db/schema';
import {
  emailAlertsOn, pruneAlerts, readUnsubscribeToken, sendChangeEmails, sendFinalEmails, sendGameDayEmails, setEmailAlerts, turnOffEmails, unsubscribeToken,
} from '@/lib/accounts/alerts';
import { followTeam } from '@/lib/accounts/follows';
import { createAccount, updateProfile, userById, type UserRow } from '@/lib/accounts/users';
import { seedDemo } from '@/server/demo/seed';
import { dbAvailable, truncateAll } from '../../helpers/db';

const ready = await dbAvailable();
beforeAll(async () => {
  if (!ready) return;
  await truncateAll();
  await seedDemo();
}, 180_000);
afterAll(() => pool.end());

const DAY = 86_400_000;
let n = 0;
async function fan(opts: { verified?: boolean; tz?: string } = {}): Promise<UserRow> {
  const u = await createAccount({ email: `alerts${++n}@example.com`, name: `Fan ${n}`, password: 'a long test password', verified: opts.verified ?? true });
  if (!u) throw new Error('exists');
  await setEmailAlerts(u.id, { gameday: true, finals: true, changes: true });
  if (opts.tz) await updateProfile(u.id, { name: u.name, timezone: opts.tz });
  return u;
}
async function mails(to: string, kind: string): Promise<{ subject: string; body_text: string; body_html: string | null }[]> {
  const { rows } = await pool.query('select subject, body_text, body_html from email_log where to_addr = $1 and kind = $2 order by id', [to, kind]);
  return rows;
}
type G = { id: number; date: string; time: string | null; home_team_id: number; away_team_id: number };
async function game(where: string, args: unknown[] = []): Promise<G> {
  const { rows } = await pool.query<G>(`select id, date::text as date, time::text as time, home_team_id, away_team_id from games where ${where} limit 1`, args);
  if (!rows[0]) throw new Error(`no game: ${where}`);
  return rows[0];
}

describe.skipIf(!ready)('final-score emails', () => {
  it('go once to each follower who wants them, on the game day only', async () => {
    const g = await game("status = 'final' order by date desc, id desc");
    const evening = Date.parse(`${g.date}T23:30:00Z`); // afternoon or evening in North America
    const a = await fan();
    const b = await fan();
    const quiet = await fan();
    await setEmailAlerts(quiet.id, { finals: false });
    const unconfirmed = await fan({ verified: false });
    for (const u of [a, b, quiet, unconfirmed]) expect(await followTeam(u.id, g.home_team_id)).toBe(true);

    expect((await sendFinalEmails(g.id, evening + 4 * DAY)).sent).toBe(0); // days later: old news
    expect((await sendFinalEmails(g.id, evening)).sent).toBeGreaterThanOrEqual(2);
    expect((await sendFinalEmails(g.id, evening)).sent).toBe(0); // a retried job sends nothing twice
    const [sent] = await mails(a.email, 'alert-finals');
    expect(sent).toBeTruthy();
    // the final score as a picture, under the heading
    expect(sent.body_html ?? '').toContain(`/api/og/game/${g.id}`);
    expect(await mails(a.email, 'alert-finals')).toHaveLength(1);
    expect(await mails(b.email, 'alert-finals')).toHaveLength(1);
    expect(await mails(quiet.email, 'alert-finals')).toHaveLength(0);
    expect(await mails(unconfirmed.email, 'alert-finals')).toHaveLength(0);

    const [m] = await mails(a.email, 'alert-finals');
    expect(m.subject).toMatch(/^Final( \((OT|SO)\))?: .+ \d+, .+ \d+$/);
    expect(m.body_text).toContain(`/games/${g.id}`);

    // its unsubscribe link turns off final scores only
    const token = decodeURIComponent(/unsubscribe\/one-click\?token=(\S+)/.exec(m.body_text)![1]);
    const link = await readUnsubscribeToken(token);
    expect(link).toMatchObject({ userId: a.id, kind: 'finals', email: a.email });
    await turnOffEmails(a.id, 'finals');
    expect(emailAlertsOn((await userById(a.id))!.alertPrefs)).toEqual({ gameday: true, finals: false, changes: true });

    // the next final for the team skips that fan
    const g2 = await game("status = 'final' and (home_team_id = $1 or away_team_id = $1) and id <> $2 order by date desc", [g.home_team_id, g.id]);
    await sendFinalEmails(g2.id, Date.parse(`${g2.date}T23:30:00Z`));
    expect(await mails(a.email, 'alert-finals')).toHaveLength(1);
    expect(await mails(b.email, 'alert-finals')).toHaveLength(2);
  });
});

describe.skipIf(!ready)('unsubscribe links', () => {
  it('only work as issued', async () => {
    const u = await fan();
    const t = await unsubscribeToken(u.id, 'gameday');
    expect(await readUnsubscribeToken(t)).toMatchObject({ userId: u.id, kind: 'gameday' });
    const other = await fan();
    const forged = [
      t.slice(0, -1) + (t.endsWith('A') ? 'B' : 'A'), // signature changed
      t.replace('.gameday.', '.all.'), // a wider kind
      t.replace(`${u.id}.`, `${other.id}.`), // someone else
      '', 'nonsense', null,
    ];
    for (const f of forged) expect(await readUnsubscribeToken(f)).toBeNull();
    const all = await unsubscribeToken(u.id, 'all');
    expect((await readUnsubscribeToken(all))?.kind).toBe('all');
    await turnOffEmails(u.id, 'all');
    expect(emailAlertsOn((await userById(u.id))!.alertPrefs)).toEqual({ gameday: false, finals: false, changes: false });
  });
});

describe.skipIf(!ready)('game-day emails', () => {
  it('one a day, in the fan’s morning, about games still to come', async () => {
    const g = await game("status = 'scheduled' and auto_cancelled = false and time >= '12:00' and date > current_date order by date, time, id");
    const u = await fan({ tz: 'UTC' });
    const late = await fan({ tz: 'UTC' });
    await setEmailAlerts(late.id, { gameday: false });
    for (const x of [u, late]) await followTeam(x.id, g.away_team_id);

    await sendGameDayEmails(Date.parse(`${g.date}T06:30:00Z`)); // 6:30 for the fan: too early
    expect(await mails(u.email, 'alert-gameday')).toHaveLength(0);

    await sendGameDayEmails(Date.parse(`${g.date}T09:00:00Z`));
    await sendGameDayEmails(Date.parse(`${g.date}T09:15:00Z`));
    const got = await mails(u.email, 'alert-gameday');
    expect(got).toHaveLength(1);
    expect(got[0].subject).toMatch(/^Game day: /);
    expect(await mails(late.email, 'alert-gameday')).toHaveLength(0);

    // the day before (when the team doesn't play then), nothing
    const v = await fan({ tz: 'UTC' });
    await followTeam(v.id, g.home_team_id);
    const before = await pool.query('select 1 from games where date = $1::date - 1 and (home_team_id = $2 or away_team_id = $2)', [g.date, g.home_team_id]);
    await sendGameDayEmails(Date.parse(`${g.date}T09:00:00Z`) - DAY);
    if (!before.rows.length) expect(await mails(v.email, 'alert-gameday')).toHaveLength(0);
  });
});

describe.skipIf(!ready)('postponed and cancelled emails', () => {
  it('go once, for games in the next few days', async () => {
    const g = await game("status = 'scheduled' and auto_cancelled = false and date > current_date + 3 order by date, id");
    const u = await fan();
    await followTeam(u.id, g.home_team_id);
    await pool.query("update games set status = 'postponed' where id = $1", [g.id]);
    const morning = Date.parse(`${g.date}T15:00:00Z`) - DAY;
    expect((await sendChangeEmails(g.id, 'cancelled', morning)).sent).toBe(0); // not what happened
    expect((await sendChangeEmails(g.id, 'postponed', morning - 7 * DAY)).sent).toBe(0); // too far ahead
    expect((await sendChangeEmails(g.id, 'postponed', morning)).sent).toBeGreaterThanOrEqual(1);
    expect((await sendChangeEmails(g.id, 'postponed', morning)).sent).toBe(0);
    const got = await mails(u.email, 'alert-changes');
    expect(got).toHaveLength(1);
    expect(got[0].subject).toMatch(/^Postponed: /);
  });
});

describe.skipIf(!ready)('sent-alert records', () => {
  it('are pruned after 60 days (email ones only)', async () => {
    const old = new Date(Date.now() - 61 * DAY);
    await db.insert(alertsSent).values([
      { key: 'test:old-email', kind: 'email-final', createdAt: old },
      { key: 'test:old-other', kind: 'push-goal', createdAt: old },
      { key: 'test:new-email', kind: 'email-final' },
    ]);
    expect(await pruneAlerts()).toBe(1);
    const { rows } = await pool.query("select key from alerts_sent where key like 'test:%' order by key");
    expect(rows.map(r => r.key)).toEqual(['test:new-email', 'test:old-other']);
  });
});

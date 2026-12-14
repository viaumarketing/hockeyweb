// The office's Fans & alerts page: how many people follow the league and its teams (numbers only,
// never who), the alerts that went out lately, and saving the league's alert settings.
import 'server-only';
import { and, desc, eq, gte, sql } from 'drizzle-orm';
import { db, type Tx } from '@/db';
import { alertsSent, leagues } from '@/db/schema';
import { DEFAULT_FAN_ALERTS, DEFAULT_REPORT, type FanAlertSettings, type ReportSettings } from '@/lib/accounts/alert-settings';

export interface FanNumbers {
  /** people following the league or one of its teams */
  followers: number;
  /** of them, with a confirmed email address */
  verified: number;
  /** who started following in the last week */
  newThisWeek: number;
  /** of them, with alerts on for a phone or computer */
  withDevices: number;
  /** of them, with an alert email on */
  withEmails: number;
  /** followers of each team */
  byTeam: Map<number, number>;
  /** alerts sent in the last week (emails and phone alerts) */
  alertsThisWeek: number;
}

export async function fanNumbers(leagueId: number): Promise<FanNumbers> {
  const fans = sql`(select user_id, min(created_at) as since from (
      select user_id, created_at from team_follows where league_id = ${leagueId}
      union all select user_id, created_at from league_follows where league_id = ${leagueId}
    ) f group by user_id)`;
  const [totals, byTeam, sent] = await Promise.all([
    db.execute<{ followers: number; verified: number; fresh: number; devices: number; emails: number }>(sql`
      select count(*)::int as followers,
        count(*) filter (where u.email_verified_at is not null)::int as verified,
        count(*) filter (where f.since > now() - interval '7 days')::int as fresh,
        count(*) filter (where exists (select 1 from push_subscriptions p where p.user_id = u.id))::int as devices,
        count(*) filter (where u.email_verified_at is not null and (coalesce((u.alert_prefs->>'emailGameDay')::boolean, false)
          or coalesce((u.alert_prefs->>'emailFinals')::boolean, false) or coalesce((u.alert_prefs->>'emailChanges')::boolean, false)))::int as emails
      from ${fans} f join users u on u.id = f.user_id where u.disabled_at is null`),
    db.execute<{ team_id: number; n: number }>(sql`
      select tf.team_id, count(*)::int as n from team_follows tf join users u on u.id = tf.user_id
      where tf.league_id = ${leagueId} and u.disabled_at is null group by tf.team_id`),
    db.select({ n: sql<number>`coalesce(sum(greatest(${alertsSent.emails}, 0) + ${alertsSent.delivered}), 0)`.mapWith(Number) }).from(alertsSent)
      .where(and(eq(alertsSent.leagueId, leagueId), gte(alertsSent.createdAt, sql`now() - interval '7 days'`))),
  ]);
  const t = totals.rows[0];
  return {
    followers: t?.followers ?? 0, verified: t?.verified ?? 0, newThisWeek: t?.fresh ?? 0, withDevices: t?.devices ?? 0, withEmails: t?.emails ?? 0,
    byTeam: new Map(byTeam.rows.map(r => [Number(r.team_id), Number(r.n)])),
    alertsThisWeek: sent[0]?.n ?? 0,
  };
}

export interface SentAlert {
  at: Date;
  kind: string;
  title: string | null;
  gameId: number | null;
  /** emails sent */
  emails: number;
  /** devices tried, and reached */
  devices: number;
  delivered: number;
  failed: number;
}

/** The alerts of the last 30 days, newest first: one line per alert (the emails of one alert together). */
export async function recentAlerts(leagueId: number, limit = 50): Promise<SentAlert[]> {
  const rows = await db.select({
    at: sql<Date>`max(${alertsSent.createdAt})`.mapWith(v => new Date(v as string)),
    kind: alertsSent.kind, title: alertsSent.title, gameId: alertsSent.gameId,
    emails: sql<number>`sum(${alertsSent.emails})`.mapWith(Number),
    devices: sql<number>`sum(${alertsSent.devices})`.mapWith(Number),
    delivered: sql<number>`sum(${alertsSent.delivered})`.mapWith(Number),
    failed: sql<number>`sum(${alertsSent.failed})`.mapWith(Number),
  }).from(alertsSent)
    .where(and(eq(alertsSent.leagueId, leagueId), gte(alertsSent.createdAt, sql`now() - interval '30 days'`)))
    .groupBy(alertsSent.kind, alertsSent.title, alertsSent.gameId, sql`date_trunc('hour', ${alertsSent.createdAt})`)
    .orderBy(desc(sql`max(${alertsSent.createdAt})`)).limit(limit);
  return rows;
}

export const ALERT_KINDS: Record<string, string> = {
  'email-gameday': 'Game-day email',
  'email-final': 'Final score email',
  'email-change': 'Postponed or cancelled email',
  'push-start': 'Game start alert',
  'push-goal': 'Goal alert',
  'push-final': 'Final score alert',
  'push-change': 'Postponed or cancelled alert',
  'office-trade': 'Office: trade',
  'office-waiver': 'Office: waivers',
  'office-suspension': 'Office: suspension',
  'office-auto-suspension': 'Office: automatic suspension',
  'office-review': 'Office: penalty to review',
  'office-stars': 'Office: players of the week or month to approve',
  'office-draft': 'Office: on the clock in a draft',
  'office-registration': 'Office: new registration',
  'discipline-review': 'Office: penalty to review',
  report: 'Daily report',
  test: 'Test alert',
};

/** Save the league's alert settings (kept in settings.alerts and settings.digest). */
export async function saveAlertSettings(tx: Tx, leagueId: number, alerts: FanAlertSettings, digest: ReportSettings): Promise<void> {
  const patch = { alerts: { ...DEFAULT_FAN_ALERTS, ...alerts }, digest: { ...DEFAULT_REPORT, ...digest } };
  await tx.update(leagues).set({ settings: sql`coalesce(${leagues.settings}, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb` }).where(eq(leagues.id, leagueId));
}

// The store's numbers: recurring revenue, sales by month and by package, and the revenue share,
// which pays leagues for the platform's packages by the time their games were watched.
import 'server-only';
import { sql } from 'drizzle-orm';
import { db } from '@/db';
import { getGeneralSettings, getStoreSettings } from './settings';

const rows = async <T>(q: ReturnType<typeof sql>) => (await db.execute(q)).rows as T[];
const n = (v: unknown) => Number(v) || 0;

export interface MoneyByCurrency { currency: string; amount: number }

export interface DashboardNumbers {
  currency: string;
  mrr: number;
  otherMrr: MoneyByCurrency[];
  activeSubscriptions: number;
  trialing: number;
  pastDue: number;
  revenue30: number;
  revenuePrev30: number;
  newAccounts30: number;
  buyers: number;
  liveGames: number;
  leagues: { active: number; total: number };
  passesActive: number;
}

/** Monthly recurring revenue of a subscription: its amount spread over its months. */
const MRR_SQL = sql`case when pp.interval = 'year' then p.amount::numeric / (12 * greatest(pp.interval_count, 1))
  else p.amount::numeric / greatest(coalesce(pp.interval_count, 1), 1) end`;

export async function dashboardNumbers(): Promise<DashboardNumbers> {
  const { currency } = await getStoreSettings();
  const [mrr, subs, rev, misc] = await Promise.all([
    rows<{ currency: string; mrr: string }>(sql`
      select p.currency, round(sum(${MRR_SQL}))::bigint as mrr
      from purchases p left join package_prices pp on pp.id = p.price_id
      where p.kind = 'subscription' and p.status in ('active', 'past_due')
      group by p.currency`),
    rows<{ status: string; c: string }>(sql`
      select status, count(*) as c from purchases where kind = 'subscription' and status in ('active', 'trialing', 'past_due') group by status`),
    rows<{ cur: string; prev: string }>(sql`
      select
        coalesce(sum(case when occurred_at >= now() - interval '30 days' then (case when kind = 'refund' then -amount else amount end) end), 0) as cur,
        coalesce(sum(case when occurred_at < now() - interval '30 days' then (case when kind = 'refund' then -amount else amount end) end), 0) as prev
      from payments where currency = ${currency} and occurred_at >= now() - interval '60 days'`),
    rows<{ accounts: string; buyers: string; live: string; active: string; total: string; passes: string }>(sql`
      select
        (select count(*) from users where created_at >= now() - interval '30 days') as accounts,
        (select count(distinct user_id) from purchases where status in ('active', 'trialing', 'past_due', 'canceled')
          and (access_until is null or access_until > now())) as buyers,
        (select count(*) from games where status = 'live') as live,
        (select count(*) from leagues where status = 'active') as active,
        (select count(*) from leagues) as total,
        (select count(*) from purchases where kind in ('one_time', 'game_pass', 'comp') and status = 'active'
          and (access_until is null or access_until > now())) as passes`),
  ]);
  const status = (s: string) => n(subs.find(x => x.status === s)?.c);
  return {
    currency,
    mrr: n(mrr.find(m => m.currency === currency)?.mrr),
    otherMrr: mrr.filter(m => m.currency !== currency).map(m => ({ currency: m.currency, amount: n(m.mrr) })),
    activeSubscriptions: status('active') + status('past_due'),
    trialing: status('trialing'),
    pastDue: status('past_due'),
    revenue30: n(rev[0]?.cur),
    revenuePrev30: n(rev[0]?.prev),
    newAccounts30: n(misc[0]?.accounts),
    buyers: n(misc[0]?.buyers),
    liveGames: n(misc[0]?.live),
    leagues: { active: n(misc[0]?.active), total: n(misc[0]?.total) },
    passesActive: n(misc[0]?.passes),
  };
}

export interface MonthRow {
  /** YYYY-MM */
  month: string;
  charges: number;
  refunds: number;
  net: number;
  /** net by source: platform packages, leagues' own packages, game passes */
  platform: number;
  league: number;
  passes: number;
}

/** Money in and out by month (in the platform's time zone), oldest first, for the last `months`. */
export async function revenueByMonth(months = 12, opts: { leagueId?: number } = {}): Promise<{ currency: string; months: MonthRow[] }> {
  const [{ timezone }, { currency }] = await Promise.all([getGeneralSettings(), getStoreSettings()]);
  const league = opts.leagueId ? sql`and pay.league_id = ${opts.leagueId}` : sql``;
  const data = await rows<{ month: string; charges: string; refunds: string; platform: string; league: string; passes: string }>(sql`
    with m as (
      select to_char(gs, 'YYYY-MM') as month
      from generate_series(date_trunc('month', now() at time zone ${timezone}) - make_interval(months => ${months - 1}),
                           date_trunc('month', now() at time zone ${timezone}), interval '1 month') gs
    ), pay as (
      select to_char(date_trunc('month', pay.occurred_at at time zone ${timezone}), 'YYYY-MM') as month, pay.kind, pay.amount,
        case when p.kind = 'game_pass' then 'passes' when pay.league_id is not null then 'league' else 'platform' end as src
      from payments pay left join purchases p on p.id = pay.purchase_id
      where pay.currency = ${currency} ${league}
        and pay.occurred_at >= (date_trunc('month', now() at time zone ${timezone}) - make_interval(months => ${months - 1})) at time zone ${timezone}
    )
    select m.month,
      coalesce(sum(pay.amount) filter (where pay.kind = 'charge'), 0) as charges,
      coalesce(sum(pay.amount) filter (where pay.kind = 'refund'), 0) as refunds,
      coalesce(sum(case when pay.kind = 'refund' then -pay.amount else pay.amount end) filter (where pay.src = 'platform'), 0) as platform,
      coalesce(sum(case when pay.kind = 'refund' then -pay.amount else pay.amount end) filter (where pay.src = 'league'), 0) as league,
      coalesce(sum(case when pay.kind = 'refund' then -pay.amount else pay.amount end) filter (where pay.src = 'passes'), 0) as passes
    from m left join pay on pay.month = m.month
    group by m.month order by m.month`);
  return {
    currency,
    months: data.map(r => ({
      month: r.month, charges: n(r.charges), refunds: n(r.refunds), net: n(r.charges) - n(r.refunds),
      platform: n(r.platform), league: n(r.league), passes: n(r.passes),
    })),
  };
}

export interface PackageRevenue { packageId: number | null; name: string; sales: number; net: number; active: number }

/** Net money by package over the last `days` (game passes together, by league). */
export async function revenueByPackage(days = 90, opts: { leagueId?: number } = {}): Promise<PackageRevenue[]> {
  const { currency } = await getStoreSettings();
  const league = opts.leagueId ? sql`and pay.league_id = ${opts.leagueId}` : sql``;
  const data = await rows<{ package_id: number | null; name: string; sales: string; net: string; active: string }>(sql`
    select pk.id as package_id,
      coalesce(pk.name, case when p.kind = 'game_pass' then 'Game passes · ' || coalesce(l.short_name, l.name, 'league')
        when p.kind = 'registration' then 'Registrations · ' || coalesce(l.short_name, l.name, 'league') else 'Other' end) as name,
      count(distinct p.id) filter (where pay.kind = 'charge') as sales,
      sum(case when pay.kind = 'refund' then -pay.amount else pay.amount end) as net,
      (select count(*) from purchases ap where ap.package_id = pk.id and ap.status in ('active', 'trialing', 'past_due')
        and (ap.access_until is null or ap.access_until > now())) as active
    from payments pay
    left join purchases p on p.id = pay.purchase_id
    left join packages pk on pk.id = pay.package_id
    left join leagues l on l.id = pay.league_id
    where pay.currency = ${currency} and pay.occurred_at >= now() - make_interval(days => ${days}) ${league}
    group by 1, 2 order by net desc`);
  return data.map(r => ({ packageId: r.package_id, name: r.name, sales: n(r.sales), net: n(r.net), active: n(r.active) }));
}

export interface ShareRow {
  leagueId: number;
  name: string;
  slug: string;
  /** seconds of its games watched with the platform's packages */
  seconds: number;
  /** its part of the leagues' pool (0 to 1) */
  share: number;
  /** what the platform owes it for the month */
  payout: number;
  /** what the league sold itself (its own packages, game passes), refunds taken off */
  ownGross: number;
  /** the platform's fee on that */
  fee: number;
  ownNet: number;
}

export interface SharePackage { packageId: number; name: string; net: number; pool: number; seconds: number; byViews: boolean }

export interface ShareReport {
  month: string;
  currency: string;
  /** net revenue of the platform's packages that month */
  platformNet: number;
  sharePct: number;
  feePct: number;
  /** what goes to the leagues, all packages together */
  pool: number;
  totalSeconds: number;
  packages: SharePackage[];
  leagues: ShareRow[];
}

/**
 * The revenue share for a month (YYYY-MM, in the platform's time zone). For each of the platform's
 * packages, `leagueSharePct` of what it took in goes to the leagues it covers, split by how long
 * its buyers watched each league's games that month (evenly when nobody watched). What a league
 * sells itself is its own, less the platform's fee.
 */
export async function revenueShare(month: string): Promise<ShareReport> {
  const [{ timezone }, store] = await Promise.all([getGeneralSettings(), getStoreSettings()]);
  const m = /^\d{4}-\d{2}$/.test(month) ? month : new Date().toISOString().slice(0, 7);
  const start = sql`(${`${m}-01`}::date)::timestamp at time zone ${timezone}`;
  const end = sql`((${`${m}-01`}::date + interval '1 month')::timestamp) at time zone ${timezone}`;
  const [nets, views, cover, leagues] = await Promise.all([
    rows<{ package_id: number; name: string; scope: string; net: string }>(sql`
      select pay.package_id, pk.name, pk.scope, sum(case when pay.kind = 'refund' then -pay.amount else pay.amount end) as net
      from payments pay join packages pk on pk.id = pay.package_id
      where pay.currency = ${store.currency} and pay.league_id is null and pk.owner_league_id is null
        and pay.occurred_at >= ${start} and pay.occurred_at < ${end}
      group by 1, 2, 3`),
    rows<{ package_id: number; league_id: number; s: string }>(sql`
      select p.package_id, v.league_id, sum(v.seconds) as s
      from video_views v join purchases p on p.id = v.purchase_id join packages pk on pk.id = p.package_id
      where pk.owner_league_id is null and p.kind <> 'game_pass' and v.started_at >= ${start} and v.started_at < ${end}
      group by 1, 2`),
    rows<{ package_id: number; league_id: number }>(sql`select package_id, league_id from package_leagues`),
    rows<{ id: number; name: string; slug: string; status: string; gross: string; refunds: string }>(sql`
      select l.id, l.name, l.slug, l.status,
        coalesce((select sum(amount) from payments where league_id = l.id and kind = 'charge' and currency = ${store.currency}
          and occurred_at >= ${start} and occurred_at < ${end}), 0) as gross,
        coalesce((select sum(amount) from payments where league_id = l.id and kind = 'refund' and currency = ${store.currency}
          and occurred_at >= ${start} and occurred_at < ${end}), 0) as refunds
      from leagues l order by l.sort_order, l.name`),
  ]);
  const payout = new Map<number, number>();
  const seconds = new Map<number, number>();
  for (const v of views) seconds.set(v.league_id, (seconds.get(v.league_id) || 0) + n(v.s));
  const packages: SharePackage[] = nets.map(pk => {
    const net = n(pk.net);
    const pool = Math.round(Math.max(0, net) * store.leagueSharePct / 100);
    const watched = views.filter(v => v.package_id === pk.package_id);
    const total = watched.reduce((a, v) => a + n(v.s), 0);
    if (pool > 0) {
      if (total > 0) {
        for (const v of watched) payout.set(v.league_id, (payout.get(v.league_id) || 0) + pool * n(v.s) / total);
      } else {
        const ids = pk.scope === 'all' ? leagues.filter(l => l.status === 'active').map(l => l.id) : cover.filter(c => c.package_id === pk.package_id).map(c => c.league_id);
        for (const id of ids) payout.set(id, (payout.get(id) || 0) + pool / ids.length);
      }
    }
    return { packageId: pk.package_id, name: pk.name, net, pool, seconds: total, byViews: total > 0 };
  }).sort((a, b) => b.net - a.net);
  const pool = packages.reduce((a, p) => a + p.pool, 0);
  const totalSeconds = [...seconds.values()].reduce((a, s) => a + s, 0);
  return {
    month: m, currency: store.currency, platformNet: packages.reduce((a, p) => a + p.net, 0), sharePct: store.leagueSharePct,
    feePct: store.platformFeePct, pool, totalSeconds, packages,
    leagues: leagues.map(l => {
      const ownGross = n(l.gross) - n(l.refunds);
      const fee = Math.round(Math.max(0, ownGross) * store.platformFeePct / 100);
      const pay = Math.round(payout.get(l.id) || 0);
      return { leagueId: l.id, name: l.name, slug: l.slug, seconds: seconds.get(l.id) || 0, share: pool ? pay / pool : 0, payout: pay, ownGross, fee, ownNet: ownGross - fee };
    }),
  };
}

export interface WatchRow { gameId: number; date: string; label: string; seconds: number; viewers: number }
export interface TeamWatchRow { teamId: number; name: string; seconds: number; games: number }

/** Watch time of a league's games over the last `days`: the most watched games, and by team. */
export async function watchTime(leagueId: number, days = 90): Promise<{ total: number; viewers: number; games: WatchRow[]; teams: TeamWatchRow[] }> {
  const [tot] = await rows<{ s: string; v: string }>(sql`
    select coalesce(sum(seconds), 0) as s, count(distinct coalesce(user_id::text, id)) as v from video_views
    where league_id = ${leagueId} and started_at >= now() - make_interval(days => ${days})`);
  const games = await rows<{ game_id: number; date: string; home: string; away: string; s: string; v: string }>(sql`
    select v.game_id, g.date::text as date, h.abbr as home, a.abbr as away, sum(v.seconds) as s, count(distinct coalesce(v.user_id::text, v.id)) as v
    from video_views v join games g on g.id = v.game_id join teams h on h.id = g.home_team_id join teams a on a.id = g.away_team_id
    where v.league_id = ${leagueId} and v.started_at >= now() - make_interval(days => ${days})
    group by 1, 2, 3, 4 order by s desc limit 15`);
  const teams = await rows<{ team_id: number; name: string; s: string; g: string }>(sql`
    select t.id as team_id, t.city || ' ' || t.name as name, sum(v.seconds) as s, count(distinct v.game_id) as g
    from video_views v join games g on g.id = v.game_id join teams t on t.id in (g.home_team_id, g.away_team_id)
    where v.league_id = ${leagueId} and v.started_at >= now() - make_interval(days => ${days})
    group by 1, 2 order by s desc`);
  return {
    total: n(tot?.s),
    viewers: n(tot?.v),
    games: games.map(g => ({ gameId: g.game_id, date: g.date, label: `${g.away} at ${g.home}`, seconds: n(g.s), viewers: n(g.v) })),
    teams: teams.map(t => ({ teamId: t.team_id, name: t.name, seconds: n(t.s), games: n(t.g) })),
  };
}

/** "12 h 30 min" */
export function hoursLabel(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.round((seconds % 3600) / 60);
  if (!h) return `${m} min`;
  return m ? `${h.toLocaleString('en-CA')} h ${m} min` : `${h.toLocaleString('en-CA')} h`;
}

/** "Dec 2026" */
export function monthLabel(m: string, long = false): string {
  const [y, mo] = m.split('-').map(Number);
  const name = new Date(Date.UTC(y, mo - 1, 1)).toLocaleString('en-CA', { month: long ? 'long' : 'short', timeZone: 'UTC' });
  return `${name} ${y}`;
}

export interface LeagueStoreNumbers {
  currency: string;
  /** the league's own sales (its packages, its game passes), refunds taken off */
  sales30: number;
  salesPrev30: number;
  /** people watching with one of its own packages, passes or gifts */
  activeBuyers: number;
  passes30: number;
  gifts: number;
}

/** The numbers at the top of a league's store page. */
export async function leagueStoreNumbers(leagueId: number): Promise<LeagueStoreNumbers> {
  const { currency } = await getStoreSettings();
  const [r] = await rows<Record<string, string>>(sql`
    select
      (select coalesce(sum(case when kind = 'refund' then -amount else amount end), 0) from payments
        where league_id = ${leagueId} and currency = ${currency} and occurred_at >= now() - interval '30 days') as sales30,
      (select coalesce(sum(case when kind = 'refund' then -amount else amount end), 0) from payments
        where league_id = ${leagueId} and currency = ${currency} and occurred_at >= now() - interval '60 days' and occurred_at < now() - interval '30 days') as prev30,
      (select count(distinct p.user_id) from purchases p
        where (p.league_id = ${leagueId} or p.package_id in (select id from packages where owner_league_id = ${leagueId}))
          and p.kind <> 'registration'
          and p.status in ('active', 'trialing', 'past_due', 'canceled') and (p.access_until is null or p.access_until > now())) as buyers,
      (select count(*) from purchases where league_id = ${leagueId} and kind = 'game_pass' and status <> 'pending' and created_at >= now() - interval '30 days') as passes30,
      (select count(*) from purchases p where p.kind = 'comp' and p.status = 'active' and (p.access_until is null or p.access_until > now())
        and (p.league_id = ${leagueId} or p.package_id in (select id from packages where owner_league_id = ${leagueId}))) as gifts`);
  return { currency, sales30: n(r?.sales30), salesPrev30: n(r?.prev30), activeBuyers: n(r?.buyers), passes30: n(r?.passes30), gifts: n(r?.gifts) };
}

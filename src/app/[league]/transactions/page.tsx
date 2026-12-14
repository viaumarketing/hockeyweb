// The league's transactions: trades, signings, call-ups, releases and waivers, newest first, for a
// season, a team (?team=) and a month (?month=2026-11).
import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowLeftRight } from 'lucide-react';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { TradeSides } from '@/components/people/TradeCard';
import { AutoSelect } from '@/components/site/AutoSelect';
import { FilterForm, qs } from '@/components/site/Filters';
import { SeasonSelect } from '@/components/site/SeasonSelect';
import { Page } from '@/components/site/Section';
import { Badge, type Tone } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { localParts } from '@/lib/dates';
import { leagueTeams, type TeamRow } from '@/lib/hockey/queries';
import type { Translator } from '@/lib/i18n';
import { monthOf, siteDay, siteTime } from '@/lib/i18n/format';
import { siteT } from '@/lib/i18n/server';
import { href, listSeasons, pickSeason } from '@/lib/leagues';
import { moveText } from '@/lib/people/movement-text';
import { involves, seasonTransactions, type Transaction } from '@/lib/people/transactions';
import { whenText } from '@/lib/people/waiver-rule';
import { one, siteOr404 } from '@/lib/site/params';
import { findTeam } from '@/lib/site/teams';

export async function generateMetadata({ params }: PageProps<'/[league]/transactions'>): Promise<Metadata> {
  const site = await siteOr404((await params).league);
  const t = await siteT(site.league);
  return { title: t('Transactions'), description: t('Trades, signings, releases and waivers in the {league}.', { league: site.league.name }) };
}

const MOVE_TONE: Record<string, Tone> = { added: 'green', ap: 'blue', released: 'neutral', moved: 'purple' };
const MOVE_LABEL: Record<string, string> = { added: 'Signed', ap: 'Call-up', released: 'Released', moved: 'Moved' };

/** A roster move in words (moveText in src/lib/people/movement-text.ts), in the site's language. */
function moveWords(t: Translator, kind: string, otherTeam: string | null): string {
  if (t.locale === 'en') return moveText(kind, otherTeam);
  if (kind === 'ap') return t('Called up as an affiliate player');
  if (kind === 'moved') return otherTeam ? t('Moved from the {team}', { team: otherTeam }) : t('Moved from another team');
  return t(`${MOVE_LABEL[kind] ?? kind}|move`);
}

export default async function TransactionsPage({ params, searchParams }: PageProps<'/[league]/transactions'>) {
  const site = await siteOr404((await params).league);
  const sp = await searchParams;
  const { league } = site;
  const tr = await siteT(league);
  const l = tr.locale;
  const [seasons, season, teams, team] = await Promise.all([listSeasons(league.id), pickSeason(league.id, sp.season), leagueTeams(league.id), findTeam(league.id, site.teamId ? String(site.teamId) : one(sp.team))]);
  const all = season ? await seasonTransactions(league, season) : [];
  const forTeam = team ? all.filter(t => involves(t, team.id)) : all;
  const months = [...new Set(forTeam.map(t => t.date.slice(0, 7)))];
  const askedMonth = one(sp.month);
  const month = /^\d{4}-\d{2}$/.test(askedMonth) ? askedMonth : null;
  const list = month ? forTeam.filter(t => t.date.startsWith(month)) : forTeam;
  const seasonParam = season && !season.isCurrent ? season.id : null;
  const teamHref = (id: number) => { const t = teams.get(id); return t ? href(site, `/teams/${t.slug}`) : null; };
  const playerHref = (id: number) => href(site, `/players/${id}`);
  const name = (id: number | null | undefined) => { const t = id ? teams.get(id) : null; return t ? `${t.city} ${t.name}`.trim() : tr('a team since deleted'); };
  const closes = (at: Date) => {
    if (l === 'en') return whenText(at, league.timezone);
    const p = localParts(at, league.timezone);
    return tr('{date} at {time}', { date: siteDay(l, p.date), time: siteTime(l, p.time) });
  };

  const days = new Map<string, Transaction[]>();
  for (const t of list) days.set(t.date, [...(days.get(t.date) ?? []), t]);
  const counts = {
    trades: list.filter(t => t.type === 'trade').length,
    signings: list.filter(t => t.type === 'move' && (t.move.kind === 'added' || t.move.kind === 'ap')).length,
    releases: list.filter(t => t.type === 'move' && t.move.kind === 'released').length,
    waivers: list.filter(t => t.type === 'waiver').length,
  };

  const teamLine = (t: TeamRow | undefined) => t && (
    <Link href={href(site, `/teams/${t.slug}`)} className="flex w-full shrink-0 items-center gap-2 sm:w-52">
      <TeamLogo team={t} size={24} />
      <span className="text-sm font-semibold leading-tight text-slate-800 hover:underline">{t.city} {t.name}</span>
    </Link>
  );

  const row = (t: Transaction) => {
    if (t.type === 'trade') {
      return (
        <li key={t.key} className="px-4 py-4 sm:px-5">
          <p className="mb-2.5 flex items-center gap-2 text-sm font-semibold text-slate-900"><ArrowLeftRight className="size-4 text-brand" aria-hidden /> {tr('Trade')}</p>
          <TradeSides teamIds={t.trade.teams.map(x => x.teamId)} items={t.trade.items} teams={teams} teamHref={teamHref} t={tr} />
        </li>
      );
    }
    if (t.type === 'move') {
      const m = t.move;
      return (
        <li key={t.key} className="flex flex-wrap items-center gap-x-4 gap-y-1.5 px-4 py-3 sm:flex-nowrap sm:px-5">
          {teamLine(teams.get(m.teamId))}
          <div className="min-w-0 flex-1 text-sm">
            <Link href={playerHref(m.player.id)} className="font-medium text-slate-900 hover:text-brand hover:underline">{m.player.firstName} {m.player.lastName}</Link>
            {m.player.position && <span className="text-slate-500"> · {tr(`${m.player.position}|position`)}</span>}
            {(m.kind === 'moved' || m.kind === 'ap') && <span className="text-slate-600"> · {moveWords(tr, m.kind, m.otherTeamId ? name(m.otherTeamId) : null)}</span>}
          </div>
          <Badge tone={MOVE_TONE[m.kind] ?? 'neutral'}>{tr(`${MOVE_LABEL[m.kind] ?? m.kind}|move`)}</Badge>
        </li>
      );
    }
    const w = t.waiver;
    const who = w.playerId ? <Link href={playerHref(w.playerId)} className="font-medium text-slate-900 hover:text-brand hover:underline">{w.name}</Link> : <span className="font-medium text-slate-900">{w.name}</span>;
    const text = t.event === 'claimed' && w.won ? tr('Claimed off waivers from the {team}', { team: name(w.teamId) })
      : t.event === 'cleared' ? tr('Cleared waivers and was released')
      : w.status === 'on' && w.clearsAt.getTime() > Date.now() ? tr('Placed on waivers; claims close {when}', { when: closes(w.clearsAt) }) : tr('Placed on waivers; claims are closed');
    return (
      <li key={t.key} className="flex flex-wrap items-center gap-x-4 gap-y-1.5 px-4 py-3 sm:flex-nowrap sm:px-5">
        {teamLine(teams.get(t.event === 'claimed' && w.won ? w.won.teamId : w.teamId))}
        <div className="min-w-0 flex-1 text-sm">
          {who}{w.position && <span className="text-slate-500"> · {tr(`${w.position}|position`)}</span>}
          <span className="text-slate-600"> · {text}</span>
        </div>
        <Badge tone="amber">{tr('Waivers')}</Badge>
      </li>
    );
  };

  return (
    <Page narrow>
      <PageHeader
        title={tr('Transactions')}
        subtitle={[season?.name, team ? `${team.city} ${team.name}` : null].filter(Boolean).join(' · ') || undefined}
        actions={season ? (
          <FilterForm action={href(site, '/transactions')}>
            <SeasonSelect seasons={seasons} value={season.id} />
            {!site.teamId && (
              <AutoSelect key={`t${team?.id ?? ''}`} label={tr('Team')} name="team" defaultValue={team?.slug ?? ''}>
                <option value="">{tr('All teams')}</option>
                {[...teams.values()].filter(t => t.active || t.id === team?.id).sort((a, b) => a.city.localeCompare(b.city)).map(t => <option key={t.id} value={t.slug}>{t.city} {t.name}</option>)}
              </AutoSelect>
            )}
            {months.length > 1 && (
              <AutoSelect key={`m${month ?? ''}`} label={tr('Month')} name="month" defaultValue={month ?? ''}>
                <option value="">{tr('Every month')}</option>
                {months.map(m => <option key={m} value={m}>{monthOf(l, m)}</option>)}
              </AutoSelect>
            )}
          </FilterForm>
        ) : undefined}
      />
      {list.length > 0 && (
        <p className="mb-5 text-sm text-slate-600">
          {[
            counts.trades && tr.n(counts.trades, '{n} trade', '{n} trades'),
            counts.signings && tr.n(counts.signings, '{n} signing', '{n} signings'),
            counts.releases && tr.n(counts.releases, '{n} release', '{n} releases'),
            counts.waivers && tr.n(counts.waivers, '{n} waiver', '{n} waivers'),
          ].filter(Boolean).join(' · ')}
          {month && <> · <Link href={href(site, `/transactions${qs({ season: seasonParam, team: team?.slug })}`)} className="font-medium text-brand hover:underline">{tr('Every month')}</Link></>}
        </p>
      )}
      {list.length === 0 ? (
        <Empty icon={<ArrowLeftRight />} title={season ? tr('No transactions') : tr('No season yet')}>
          {!season ? tr('Transactions appear here once the league has a season.')
            : (team && !site.teamId) || month ? <>{month ? tr('Nothing for this month.') : tr('Nothing for this team.')} <Link className="link" href={href(site, `/transactions${qs({ season: seasonParam })}`)}>{tr('See every transaction')}</Link></>
            : tr('Trades, signings and releases appear here as the league records them.')}
        </Empty>
      ) : (
        <div className="grid gap-5">
          {[...days.entries()].map(([day, items]) => (
            <section key={day} aria-label={siteDay(l, day, 'long')}>
              <h2 className="mb-2 text-xs font-bold uppercase tracking-widest text-slate-500">{siteDay(l, day, 'long')}</h2>
              <Card>
                <ul className="divide-y divide-slate-100">{items.map(row)}</ul>
              </Card>
            </section>
          ))}
        </div>
      )}
    </Page>
  );
}

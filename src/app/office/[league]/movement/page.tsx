import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowLeftRight, ClipboardList, Hourglass, Plus, UserRoundPlus } from 'lucide-react';
import { SectionTabs } from '@/components/people/SectionTabs';
import { tradeTitle } from '@/components/people/TradeCard';
import { Badge } from '@/components/ui/Badge';
import { ButtonLink } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { Stat } from '@/components/ui/Stat';
import { invalidateLeague } from '@/lib/cache';
import { formatDay, relativeTime } from '@/lib/dates';
import { leagueTeams } from '@/lib/hockey/queries';
import { teamsOffice } from '@/lib/people/context';
import { leagueLists } from '@/lib/people/lists';
import { LIST_KINDS, moveText, OPEN_WAIVER, TRADE_STATUS, TRADE_TONE, WAIVER_STATUS, WAIVER_TONE } from '@/lib/people/movement-text';
import { currentSeasonId, leagueTrades, seesTrade, tradeCounts } from '@/lib/people/trades';
import { rosterMoveLines } from '@/lib/people/transactions';
import { whenText } from '@/lib/people/waiver-rule';
import { leagueWaivers, settleWaivers } from '@/lib/people/waivers';
import { movementTabs } from './tabs';

export const metadata: Metadata = { title: 'Trades, waivers & lists' };

export default async function MovementPage({ params }: PageProps<'/office/[league]/movement'>) {
  const o = await teamsOffice((await params).league);
  const { league } = o;
  if ((await settleWaivers(league.id)).length) invalidateLeague(league.id);
  const seasonId = await currentSeasonId(league.id);
  const [counts, waiting, open, lists, moves, teams] = await Promise.all([
    tradeCounts(league.id),
    leagueTrades(league.id, { statuses: ['pending', 'league'], limit: o.isAdmin ? 20 : 200 }).then(ts => ts.filter(t => seesTrade(o, t)).slice(0, 20)),
    leagueWaivers(league.id, { statuses: OPEN_WAIVER }),
    leagueLists(league.id),
    seasonId ? rosterMoveLines(league.id, { seasonId, limit: 12 }) : [],
    leagueTeams(league.id),
  ]);
  const abbr = (id: number | null) => { const t = id ? teams.get(id) : null; return t ? t.abbr || t.name : '?'; };
  const full = (id: number | null) => { const t = id ? teams.get(id) : null; return t ? `${t.city} ${t.name}`.trim() : 'a team since deleted'; };
  const base = `${o.base}/movement`;
  const decide = open.filter(w => w.status === 'decide').length;
  const tz = league.timezone;

  return (
    <>
      <PageHeader
        title="Trades, waivers & lists"
        subtitle="Trades between teams, players on waivers, and the protected and affiliate lists each team keeps."
        actions={<ButtonLink href={`${base}/trades/new`} icon={<Plus className="size-4" />}>{o.isAdmin ? 'New trade' : 'Propose a trade'}</ButtonLink>}
      />
      <SectionTabs tabs={movementTabs(o.base, { trades: waiting.length, waivers: open.length })} active="overview" />

      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Trades waiting" value={waiting.length} icon={<ArrowLeftRight className="size-4" />} />
        <Stat label="Trades approved" value={counts.approved ?? 0} />
        <Stat label="On waivers" value={open.length - decide} icon={<Hourglass className="size-4" />} />
        <Stat label="Claims to decide" value={decide} />
      </div>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="grid min-w-0 grid-cols-1 content-start gap-6">
          <Card>
            <CardHeader title="Trades waiting" subtitle="Waiting for a team’s answer or for the league’s approval." action={<Link href={`${base}/trades`} className="text-sm font-medium text-brand hover:underline">All trades</Link>} />
            {waiting.length === 0 ? (
              <Empty className="py-10" icon={<ArrowLeftRight />} title="No trade waiting" action={<ButtonLink href={`${base}/trades/new`} size="sm" variant="secondary">{o.isAdmin ? 'Record a trade' : 'Propose a trade'}</ButtonLink>}>
                {o.isAdmin ? 'Record a trade the teams agreed on, or send one to the teams to answer.' : 'Propose a trade to another team: once they accept, the league approves it.'}
              </Empty>
            ) : (
              <ul className="divide-y divide-slate-100">
                {waiting.map(t => (
                  <li key={t.id}>
                    <Link href={`${base}/trades/${t.id}`} className="flex items-center gap-3 px-4 py-3 hover:bg-slate-50 sm:px-5">
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-semibold text-slate-900">{tradeTitle(t.teams.map(x => x.teamId), teams)}</p>
                        <p className="truncate text-sm text-slate-600">{t.items.map(i => i.description).join(' · ')}</p>
                      </div>
                      <div className="shrink-0 text-right">
                        <Badge tone={TRADE_TONE[t.status]}>{TRADE_STATUS[t.status]}</Badge>
                        <p className="mt-1 text-xs text-slate-500">{relativeTime(t.createdAt)}</p>
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card>
            <CardHeader title="Roster moves this season" subtitle="Signings, call-ups, releases and trades, as the rosters record them." />
            {moves.length === 0 ? (
              <Empty className="py-10" icon={<UserRoundPlus />} title="No roster moves yet">
                Moves appear as players are added to rosters, called up, released or traded.
              </Empty>
            ) : (
              <ul className="divide-y divide-slate-100">
                {moves.map(m => (
                  <li key={m.id} className="flex items-center gap-3 px-4 py-2.5 text-sm sm:px-5">
                    <span className="w-12 shrink-0 text-xs font-medium text-slate-500">{formatDay(m.date, 'day')}</span>
                    <span className="w-12 shrink-0 font-semibold text-slate-700">{abbr(m.teamId)}</span>
                    <span className="min-w-0 flex-1 truncate">
                      <span className="font-medium text-slate-900">{m.player.firstName} {m.player.lastName}</span>
                      <span className="text-slate-500"> · {moveText(m.kind, m.otherTeamId ? full(m.otherTeamId) : null)}</span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        <div className="grid min-w-0 grid-cols-1 content-start gap-6">
          <Card>
            <CardHeader title="On waivers" action={<Link href={`${base}/waivers`} className="text-sm font-medium text-brand hover:underline">Waivers</Link>} />
            {open.length === 0 ? (
              <Empty className="py-10" icon={<Hourglass />} title="Nobody is on waivers">
                A player released from a protected list goes on waivers when the league’s rule covers them.
              </Empty>
            ) : (
              <ul className="divide-y divide-slate-100">
                {open.map(w => (
                  <li key={w.id}>
                    <Link href={`${base}/waivers/${w.id}`} className="flex items-center gap-3 px-4 py-3 hover:bg-slate-50 sm:px-5">
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-semibold text-slate-900">{w.name} <span className="font-normal text-slate-500">· {abbr(w.teamId)}</span></p>
                        <p className="truncate text-sm text-slate-600">
                          {w.status === 'on' ? `Claims close ${whenText(w.clearsAt, tz)}` : `${w.pendingClaims} claim${w.pendingClaims === 1 ? '' : 's'} to decide`}
                        </p>
                      </div>
                      <Badge tone={WAIVER_TONE[w.status]}>{WAIVER_STATUS[w.status]}</Badge>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card>
            <CardHeader title="Player lists" action={<Link href={`${base}/lists`} className="text-sm font-medium text-brand hover:underline">Manage lists</Link>} />
            {lists.length === 0 ? (
              <Empty className="py-10" icon={<ClipboardList />} title="No lists yet" action={<ButtonLink href={`${base}/lists`} size="sm" variant="secondary">Create a list</ButtonLink>}>
                Protected lists hold the rights to players; affiliate lists name who a team may call up.
              </Empty>
            ) : (
              <ul className="divide-y divide-slate-100">
                {lists.map(l => (
                  <li key={l.id}>
                    <Link href={`${base}/lists/${l.id}`} className="flex items-center gap-3 px-4 py-3 hover:bg-slate-50 sm:px-5">
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-semibold text-slate-900">{l.name}</p>
                        <p className="truncate text-sm text-slate-600">{LIST_KINDS[l.kind] ?? 'List'}{l.maxSize ? ` · up to ${l.maxSize} a team` : ''}</p>
                      </div>
                      <span className="shrink-0 text-sm font-semibold tabular-nums text-slate-700">{l.total} <span className="font-normal text-slate-500">player{l.total === 1 ? '' : 's'}</span></span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}

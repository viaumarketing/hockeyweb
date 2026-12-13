import Link from 'next/link';
import {
  AlertOctagon, AlertTriangle, CalendarDays, CalendarPlus, CheckCircle2, ChevronRight, History, Info, ListChecks, Newspaper, Shield, Shirt,
  Trophy, UserPlus, Whistle,
} from 'lucide-react';
import { GameList } from '@/components/office/GameList';
import { LaunchChecklist } from '@/components/office/LaunchChecklist';
import { ButtonLink } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { Stat } from '@/components/ui/Stat';
import { canScoreGame } from '@/lib/auth/permissions';
import { formatDay, relativeTime } from '@/lib/dates';
import { leagueTeams } from '@/lib/hockey/queries';
import { getCurrentSeason } from '@/lib/leagues';
import { office } from '@/lib/office/context';
import { attentionItems, officeAttention } from '@/lib/office/attention';
import { dashboardData, recentChanges, type ActionItem } from '@/lib/office/dashboard';
import { cx } from '@/lib/cx';

export const metadata = { title: 'Dashboard' };

const TONE: Record<ActionItem['tone'], { icon: typeof Info; box: string }> = {
  danger: { icon: AlertOctagon, box: 'bg-red-50 text-red-600' },
  warning: { icon: AlertTriangle, box: 'bg-amber-50 text-amber-600' },
  info: { icon: Info, box: 'bg-blue-50 text-blue-600' },
};

export default async function OfficeDashboard({ params }: PageProps<'/office/[league]'>) {
  const o = await office((await params).league);
  const season = await getCurrentSeason(o.league.id);
  const [d, changes, tm, attention] = await Promise.all([
    dashboardData(o, season),
    o.isAdmin ? recentChanges(o.league.id, 8) : Promise.resolve([]),
    leagueTeams(o.league.id),
    officeAttention(o.league, season).catch(() => null),
  ]);
  const items = [...d.items, ...(attention ? attentionItems(attention, o, o.base) : [])];
  const canScore = (g: Parameters<typeof canScoreGame>[1]) => canScoreGame(o.viewer, g);
  const b = o.base;

  const shortcuts: { href: string; label: string; icon: React.ReactNode }[] = [];
  if (o.isAdmin) {
    shortcuts.push(
      { href: `${b}/games/new`, label: 'Add a game', icon: <CalendarPlus className="size-4" /> },
      { href: `${b}/schedule`, label: 'Build the schedule', icon: <CalendarDays className="size-4" /> },
      { href: `${b}/players/new`, label: 'Add a player', icon: <UserPlus className="size-4" /> },
      { href: `${b}/playoffs`, label: 'Playoffs', icon: <Trophy className="size-4" /> },
    );
  }
  if (o.isScorekeeper) shortcuts.push({ href: `${b}/officials/assign`, label: 'Officials’ crews', icon: <Whistle className="size-4" /> });
  if (!o.isAdmin) {
    for (const id of o.teamIds.slice(0, 3)) {
      const t = tm.get(id);
      shortcuts.push({ href: `${b}/teams/${id}/roster`, label: o.teamIds.length > 1 && t ? `${t.name} roster` : 'My roster', icon: <Shirt className="size-4" /> });
    }
    if (o.teamIds.length === 1) shortcuts.push({ href: `${b}/teams/${o.teamIds[0]}`, label: 'My team', icon: <Shield className="size-4" /> });
  }
  if (o.isEditor) shortcuts.push({ href: `${b}/news`, label: 'News', icon: <Newspaper className="size-4" /> });
  shortcuts.push({ href: `${b}/games`, label: 'All games', icon: <ListChecks className="size-4" /> });

  return (
    <>
      <PageHeader
        eyebrow={formatDay(d.today, 'long')}
        title="Dashboard"
        subtitle={season ? `${o.league.name} · ${season.name} season` : o.league.name}
      />

      {o.isAdmin && o.league.status === 'hidden' && (
        <div className="mb-6">
          <LaunchChecklist league={o.league} base={b} seasonId={season?.id ?? null} />
        </div>
      )}

      {!season ? (
        <Empty
          icon={<CalendarDays />}
          title="No season yet"
          action={o.isAdmin ? <ButtonLink href={`${b}/seasons`}>Create the first season</ButtonLink> : undefined}
        >
          {o.isAdmin ? 'Create a season, add your teams, and the dashboard fills up with games and things to do.' : 'The league office hasn’t set up a season yet.'}
        </Empty>
      ) : (
        <div className="space-y-6">
          <nav aria-label="Shortcuts" className="flex flex-wrap gap-2">
            {shortcuts.map(s => (
              <ButtonLink key={s.href} href={s.href} variant="secondary" size="sm" icon={s.icon}>{s.label}</ButtonLink>
            ))}
          </nav>

          {d.summary && (
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <Stat label="Teams" value={d.summary.teams} />
              <Stat label="Players" value={d.summary.players} hint="on this season’s rosters" />
              <Stat label="Games played" value={d.summary.played} hint={d.summary.live ? `${d.summary.live} live now` : undefined} />
              <Stat label="Games left" value={d.summary.remaining} hint={d.summary.postponed ? `${d.summary.postponed} postponed` : undefined} />
            </div>
          )}

          <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
            <Card>
              <CardHeader
                title="Today’s games"
                subtitle={d.todayGames.length ? `${d.todayGames.length} game${d.todayGames.length === 1 ? '' : 's'}` : undefined}
                action={<Link href={`${b}/games`} className="link text-sm">All games</Link>}
              />
              <GameList
                games={d.todayGames}
                base={b}
                canScore={canScore}
                showDate={false}
                regulation={o.league.rules.periods.count}
                empty={(
                  <div className="px-5 py-8 text-center text-sm text-slate-500">
                    No games today.
                    {d.next[0] && <> The next game day is <span className="font-semibold text-slate-700">{formatDay(d.next[0].date, 'long')}</span>.</>}
                  </div>
                )}
              />
            </Card>

            <Card>
              <CardHeader title="Needs attention" />
              {items.length ? (
                <ul className="divide-y divide-slate-100">
                  {items.map(item => {
                    const t = TONE[item.tone];
                    const Icon = t.icon;
                    return (
                      <li key={item.key}>
                        <Link href={item.href} className="group flex items-start gap-3 px-5 py-3.5 hover:bg-slate-50">
                          <span className={cx('mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg', t.box)}><Icon className="size-4" aria-hidden /></span>
                          <span className="min-w-0 flex-1">
                            <span className="block text-sm font-semibold text-slate-900">{item.title}</span>
                            <span className="block text-sm text-slate-500">{item.detail}</span>
                          </span>
                          <ChevronRight className="mt-2 size-4 shrink-0 text-slate-300 group-hover:text-slate-500" aria-hidden />
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <div className="flex items-center gap-3 px-5 py-8 text-sm text-slate-600">
                  <CheckCircle2 className="size-5 text-emerald-500" aria-hidden /> All caught up: nothing needs doing right now.
                </div>
              )}
            </Card>
          </div>

          <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
            <Card>
              <CardHeader title="Coming up" subtitle="The next ten days" />
              <GameList
                games={d.next}
                base={b}
                canScore={() => false}
                regulation={o.league.rules.periods.count}
                empty={<p className="px-5 py-8 text-center text-sm text-slate-500">Nothing on the schedule in the next ten days.</p>}
              />
            </Card>
            {o.isAdmin && (
              <Card>
                <CardHeader title="Recent changes" action={<Link href={`${b}/history`} className="link text-sm">History</Link>} />
                {changes.length ? (
                  <ul className="divide-y divide-slate-100">
                    {changes.map((c, i) => (
                      <li key={`${c.txId}-${i}`} className="flex items-start gap-3 px-5 py-3">
                        <History className="mt-0.5 size-4 shrink-0 text-slate-400" aria-hidden />
                        <div className="min-w-0 text-sm">
                          <p className="text-slate-800"><span className="font-semibold">{c.who}</span> {c.what}</p>
                          <p className="text-xs text-slate-500">{relativeTime(c.at)}{c.via ? ` · ${c.via}` : ''}</p>
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="px-5 py-8 text-center text-sm text-slate-500">Changes made in the office show up here.</p>
                )}
              </Card>
            )}
          </div>
        </div>
      )}
    </>
  );
}

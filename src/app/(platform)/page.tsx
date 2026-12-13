// The platform's front page: today's games across every league (live first), the leagues, and
// what the platform does for fans and for the leagues themselves.
import Link from 'next/link';
import { ArrowRight, MonitorPlay, Radio, Trophy } from 'lucide-react';
import { LiveGames } from '@/components/hockey/LiveGames';
import { toSummary } from '@/components/hockey/summary';
import { LeagueMark } from '@/components/league/LeagueMark';
import { Badge, LiveDot } from '@/components/ui/Badge';
import { ButtonLink } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { formatDay, todayIn } from '@/lib/dates';
import { platformName } from '@/lib/commerce/settings';
import { listLeagues } from '@/lib/leagues';
import { pickDay } from '@/lib/site/days';
import { leagueFacts } from '@/lib/site/platform';
import { datesAcross, liveCounts, platformDay } from '@/lib/site/scores';
import { plural } from '@/lib/text';

const SHOWN = 9;

export default async function PlatformHome() {
  const leagues = await listLeagues();
  const ids = leagues.map(l => l.id);
  const today = todayIn(leagues[0]?.timezone ?? 'America/Toronto');
  const [dates, live, facts] = await Promise.all([datesAcross(ids), liveCounts(ids), leagueFacts(ids)]);
  // today's games, or else the latest day with games
  const pick = pickDay(dates, null, today);
  const day = dates.length ? await platformDay(leagues, pick.date) : [];
  const rank: Record<string, number> = { live: 0, scheduled: 1, final: 2 };
  const games = day
    .flatMap(({ league, games: list }) => list.map(g => toSummary(g, `/${league.slug}/games/${g.id}`, league.rules.periods.count, { leagueLabel: league.abbreviation })))
    .sort((a, b) => (rank[a.status] ?? 3) - (rank[b.status] ?? 3) || (a.startsAt ?? 0) - (b.startsAt ?? 0));
  const liveTotal = [...live.values()].reduce((n, x) => n + x, 0);
  const teamTotal = [...facts.values()].reduce((n, f) => n + f.teams, 0);

  return (
    <main>
      <section className="relative overflow-hidden bg-[#0b1f3a] text-white">
        <div className="absolute inset-0 opacity-30 [background:radial-gradient(60rem_30rem_at_80%_-10%,#e11d48_0%,transparent_60%),radial-gradient(40rem_25rem_at_0%_120%,#2563eb_0%,transparent_60%)]" />
        <div className="relative mx-auto max-w-7xl px-4 py-16 sm:px-6 sm:py-24">
          <p className="eyebrow !text-white/60">{plural(leagues.length, 'league')} · {plural(teamTotal, 'team')} · one account</p>
          <h1 className="mt-3 max-w-3xl font-display text-5xl font-extrabold uppercase leading-[0.95] tracking-tight sm:text-7xl">
            Every league. Every game. <span className="text-[#fb7185]">Live.</span>
          </h1>
          <p className="mt-5 max-w-2xl text-lg text-white/75">
            Live scores, stats, standings and video from {leagues.length > 1 ? `${leagues.length} hockey leagues` : 'hockey leagues'}, with one pass that unlocks them all.
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-3">
            <ButtonLink href="/packages" variant="accent" size="lg">See the packages <ArrowRight className="size-4" /></ButtonLink>
            <ButtonLink href="/scores" variant="light" size="lg">Today&apos;s scores</ButtonLink>
            {liveTotal > 0 && (
              <Link href="/scores" className="inline-flex items-center gap-2 rounded-full bg-white/10 px-4 py-2 text-sm font-semibold ring-1 ring-white/20 hover:bg-white/15">
                <LiveDot /> {plural(liveTotal, 'game')} live now
              </Link>
            )}
          </div>
        </div>
      </section>

      {games.length > 0 && (
        <section className="mx-auto max-w-7xl px-4 pt-10 sm:px-6" aria-labelledby="games-title">
          <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
            <h2 id="games-title" className="flex items-center gap-2 font-display text-2xl font-extrabold uppercase">
              {liveTotal > 0 && <Radio className="size-5 text-live" aria-hidden />}
              {pick.date === today ? 'Today’s games' : `Latest scores · ${formatDay(pick.date, 'medium')}`}
            </h2>
            <Link href={pick.date === today ? '/scores' : `/scores?date=${pick.date}`} className="link text-sm">
              {games.length > SHOWN ? `All ${games.length} games` : 'Full scoreboard'}
            </Link>
          </div>
          <LiveGames games={games.slice(0, SHOWN)} topics={['live', ...day.map(d => `league:${d.league.id}`)]} />
        </section>
      )}

      <section className="mx-auto max-w-7xl px-4 pt-12 sm:px-6" aria-labelledby="leagues-title">
        <div className="mb-4 flex items-end justify-between">
          <h2 id="leagues-title" className="font-display text-2xl font-extrabold uppercase">Leagues</h2>
          <Link href="/leagues" className="link text-sm">Browse all leagues</Link>
        </div>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {leagues.slice(0, 9).map(l => {
            const n = live.get(l.id) || 0;
            const f = facts.get(l.id);
            return (
              <Link key={l.id} href={`/${l.slug}`} className="group">
                <Card className="flex h-full items-center gap-4 p-5 transition-shadow group-hover:shadow-lift">
                  <LeagueMark league={l} size={56} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-display text-xl font-bold uppercase">{l.name}</p>
                    <p className="truncate text-sm text-slate-500">{[l.level, l.region].filter(Boolean).join(' · ')}</p>
                    <p className="mt-1 flex items-center gap-2 text-xs text-slate-500">
                      {f && f.teams > 0 && <span>{plural(f.teams, 'team')}</span>}
                      {n > 0 && <Badge tone="red"><LiveDot /> {n} live</Badge>}
                    </p>
                  </div>
                </Card>
              </Link>
            );
          })}
        </div>
      </section>

      <section className="mx-auto max-w-7xl px-4 pt-12 sm:px-6">
        <div className="grid gap-4 md:grid-cols-3">
          {[
            { icon: <Radio />, title: 'Live to the second', body: 'Goals, penalties and the clock reach every screen the moment the scorekeeper enters them.' },
            { icon: <MonitorPlay />, title: 'Watch live and on demand', body: 'Every game streamed, with replays matched to the game sheet. One pass covers every league you follow.' },
            { icon: <Trophy />, title: 'Stats that go deep', body: 'Standings with real tiebreakers, clinch marks, player game logs, goalie splits and records.' },
          ].map(f => (
            <Card key={f.title} className="p-6">
              <div className="mb-3 inline-flex rounded-lg bg-brand-soft p-2 text-brand [&_svg]:size-5">{f.icon}</div>
              <h3 className="font-display text-xl font-bold uppercase">{f.title}</h3>
              <p className="mt-1 text-slate-600">{f.body}</p>
            </Card>
          ))}
        </div>
        <div className="mt-10 flex flex-col items-start justify-between gap-4 rounded-card bg-brand-soft p-6 sm:flex-row sm:items-center">
          <div>
            <p className="font-display text-xl font-bold uppercase text-slate-900">Run a league?</p>
            <p className="text-slate-600">{await platformName()} gives it a website, a live scoring console, video and a store. Scores, standings and schedules also come as a public API and embeds for your own site.</p>
          </div>
          <ButtonLink href="/api/v2" variant="secondary">Developers <ArrowRight className="size-4" /></ButtonLink>
        </div>
      </section>
    </main>
  );
}

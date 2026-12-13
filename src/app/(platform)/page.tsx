import Link from 'next/link';
import { ArrowRight, MonitorPlay, Radio, Trophy } from 'lucide-react';
import { LiveGames } from '@/components/hockey/LiveGames';
import { toSummary } from '@/components/hockey/summary';
import { LeagueMark } from '@/components/league/LeagueMark';
import { ButtonLink } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { env } from '@/lib/env';
import { liveGames } from '@/lib/hockey/queries';
import { leaguesByIds, listLeagues } from '@/lib/leagues';

export default async function PlatformHome() {
  const [leagues, live] = await Promise.all([listLeagues(), liveGames()]);
  const liveLeagues = new Map((await leaguesByIds([...new Set(live.map(g => g.leagueId))])).map(l => [l.id, l]));
  const liveCards = live.map(g => {
    const l = liveLeagues.get(g.leagueId);
    return toSummary(g, `/${l?.slug ?? ''}/games/${g.id}`, l?.rules.periods.count ?? 3, { leagueLabel: l?.abbreviation ?? null });
  });
  return (
    <main>
      <section className="relative overflow-hidden bg-[#0b1f3a] text-white">
        <div className="absolute inset-0 opacity-30 [background:radial-gradient(60rem_30rem_at_80%_-10%,#e11d48_0%,transparent_60%),radial-gradient(40rem_25rem_at_0%_120%,#2563eb_0%,transparent_60%)]" />
        <div className="relative mx-auto max-w-7xl px-4 py-16 sm:px-6 sm:py-24">
          <p className="eyebrow !text-white/60">{leagues.length} leagues · one account</p>
          <h1 className="mt-3 max-w-3xl font-display text-5xl font-extrabold uppercase leading-[0.95] tracking-tight sm:text-7xl">
            Every league. Every game. <span className="text-[#fb7185]">Live.</span>
          </h1>
          <p className="mt-5 max-w-2xl text-lg text-white/75">
            Live scores, stats, standings and video from {leagues.length > 1 ? `${leagues.length} hockey leagues` : 'hockey leagues'}, with one pass that unlocks them all.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <ButtonLink href="/packages" variant="accent" size="lg">See the packages <ArrowRight className="size-4" /></ButtonLink>
            <ButtonLink href="/scores" variant="light" size="lg">Today&apos;s scores</ButtonLink>
          </div>
        </div>
      </section>

      {liveCards.length > 0 && (
        <section className="mx-auto max-w-7xl px-4 pt-10 sm:px-6">
          <h2 className="mb-4 flex items-center gap-2 font-display text-2xl font-extrabold uppercase"><Radio className="size-5 text-live" /> Live now</h2>
          <LiveGames games={liveCards} topics={['live']} />
        </section>
      )}

      <section className="mx-auto max-w-7xl px-4 pt-12 sm:px-6">
        <div className="mb-4 flex items-end justify-between">
          <h2 className="font-display text-2xl font-extrabold uppercase">Leagues</h2>
          <Link href="/leagues" className="link text-sm">All leagues</Link>
        </div>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {leagues.map(l => (
            <Link key={l.id} href={`/${l.slug}`} className="group">
              <Card className="flex items-center gap-4 p-5 transition-shadow group-hover:shadow-lift">
                <LeagueMark league={l} size={56} />
                <div className="min-w-0">
                  <p className="truncate font-display text-xl font-bold uppercase">{l.name}</p>
                  <p className="truncate text-sm text-slate-500">{[l.level, l.region].filter(Boolean).join(' · ')}</p>
                </div>
              </Card>
            </Link>
          ))}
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
        <p className="mt-8 text-center text-sm text-slate-500">Run a league? {env.platformName} gives it a website, a live scoring console, video and a store.</p>
      </section>
    </main>
  );
}

// The league directory: every listed league, searchable (?q=) and filtered by level and region.
import type { Metadata } from 'next';
import Link from 'next/link';
import { Search, Trophy } from 'lucide-react';
import { LeagueMark } from '@/components/league/LeagueMark';
import { qs } from '@/components/site/Filters';
import { Badge, LiveDot } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { cx } from '@/lib/cx';
import { href, listLeagues } from '@/lib/leagues';
import { facets, filterLeagues } from '@/lib/site/directory';
import { one } from '@/lib/site/params';
import { leagueFacts } from '@/lib/site/platform';
import { liveCounts } from '@/lib/site/scores';
import { plural } from '@/lib/text';

export const metadata: Metadata = {
  title: 'Leagues',
  description: 'Find a hockey league: live scores, standings, stats and video for every league on the platform.',
};

export default async function LeaguesPage({ searchParams }: PageProps<'/leagues'>) {
  const sp = await searchParams;
  const all = await listLeagues();
  const q = one(sp.q).trim().slice(0, 80);
  const level = one(sp.level);
  const region = one(sp.region);
  const list = filterLeagues(all, { q, level, region });
  const { levels, regions } = facets(all);
  const [live, facts] = await Promise.all([liveCounts(list.map(l => l.id)), leagueFacts(list.map(l => l.id))]);
  const link = (o: { level?: string; region?: string }) => `/leagues${qs({ q, level, region, ...o })}`;
  const chip = (active: boolean) => cx(
    'rounded-full px-3 py-1 text-sm font-semibold ring-1 ring-inset transition',
    active ? 'bg-brand text-brand-contrast ring-brand' : 'bg-white text-slate-700 ring-slate-200 hover:ring-slate-300',
  );

  return (
    <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
      <PageHeader title="Leagues" subtitle={plural(all.length, 'league')} />
      <form method="get" action="/leagues" role="search" className="mb-5 flex max-w-xl gap-2">
        {level && <input type="hidden" name="level" value={level} />}
        {region && <input type="hidden" name="region" value={region} />}
        <label htmlFor="league-q" className="sr-only">Search leagues</label>
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" aria-hidden />
          <input
            id="league-q"
            type="search"
            name="q"
            defaultValue={q}
            placeholder="League, level or region"
            className="h-11 w-full rounded-lg border border-slate-300 bg-white pl-9 pr-3 shadow-sm focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20"
          />
        </div>
        <button type="submit" className="h-11 rounded-lg bg-brand px-5 font-semibold text-brand-contrast shadow-sm hover:opacity-90">Search</button>
      </form>
      {(levels.length > 1 || regions.length > 1) && (
        <div className="mb-8 space-y-3">
          {levels.length > 1 && (
            <nav aria-label="Level" className="flex flex-wrap items-center gap-2">
              <span className="eyebrow mr-1 w-14">Level</span>
              <Link href={link({ level: '' })} className={chip(!level)} aria-current={!level ? 'true' : undefined}>All</Link>
              {levels.map(([v, n]) => <Link key={v} href={link({ level: v })} className={chip(level === v)} aria-current={level === v ? 'true' : undefined}>{v} <span className="opacity-60">{n}</span></Link>)}
            </nav>
          )}
          {regions.length > 1 && (
            <nav aria-label="Region" className="flex flex-wrap items-center gap-2">
              <span className="eyebrow mr-1 w-14">Region</span>
              <Link href={link({ region: '' })} className={chip(!region)} aria-current={!region ? 'true' : undefined}>All</Link>
              {regions.map(([v, n]) => <Link key={v} href={link({ region: v })} className={chip(region === v)} aria-current={region === v ? 'true' : undefined}>{v} <span className="opacity-60">{n}</span></Link>)}
            </nav>
          )}
        </div>
      )}
      {list.length === 0 ? (
        <Empty icon={<Trophy />} title="No leagues match" action={<Link href="/leagues" className="link text-sm">Show every league</Link>}>
          {q ? <>Nothing matches “{q}”{level || region ? ' with these filters' : ''}.</> : 'No league matches these filters.'}
        </Empty>
      ) : (
        <>
          <p className="mb-3 text-sm text-slate-500" aria-live="polite">{list.length === all.length ? `All ${plural(list.length, 'league')}` : `${plural(list.length, 'league')} found`}</p>
          <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {list.map(l => {
              const base = `/${l.slug}`;
              const f = facts.get(l.id);
              const n = live.get(l.id) || 0;
              return (
                <li key={l.id}>
                  <Card className="flex h-full flex-col overflow-hidden transition-shadow hover:shadow-lift">
                    <div className="h-1.5" style={{ background: `linear-gradient(90deg, ${l.primaryColor}, ${l.secondaryColor})` }} />
                    <Link href={base} className="flex flex-1 items-start gap-4 p-5">
                      <LeagueMark league={l} size={56} />
                      <div className="min-w-0 flex-1">
                        <p className="font-display text-xl font-bold uppercase leading-tight text-slate-900">{l.name}</p>
                        <p className="mt-0.5 truncate text-sm text-slate-500">{[l.level, l.region, l.country].filter(Boolean).join(' · ')}</p>
                        {l.tagline && <p className="mt-2 line-clamp-2 text-sm text-slate-600">{l.tagline}</p>}
                        <p className="mt-3 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                          {f && f.teams > 0 && <span>{plural(f.teams, 'team')}</span>}
                          {f?.season && <span>· {f.season}</span>}
                          {n > 0 && <Badge tone="red"><LiveDot /> {n} live</Badge>}
                        </p>
                      </div>
                    </Link>
                    <nav aria-label={`${l.name} pages`} className="flex divide-x divide-slate-100 border-t border-slate-100 text-center text-sm font-semibold">
                      {[['Scores', '/scores'], ['Standings', '/standings'], ['Schedule', '/schedule']].map(([label, p]) => (
                        <Link key={p} href={href(base, p)} className="flex-1 py-2.5 text-slate-600 hover:bg-slate-50 hover:text-brand">{label}</Link>
                      ))}
                    </nav>
                  </Card>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </main>
  );
}

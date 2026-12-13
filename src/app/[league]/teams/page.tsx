// The league's teams, by division, each with its record and links to its roster and schedule.
import type { Metadata } from 'next';
import Link from 'next/link';
import { Shield } from 'lucide-react';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { Page, SectionTitle } from '@/components/site/Section';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { leagueTeams, standingsFor } from '@/lib/hockey/queries';
import type { StandingsRow } from '@/lib/hockey/standings';
import { getCurrentSeason, href, type Site } from '@/lib/leagues';
import { siteOr404 } from '@/lib/site/params';
import { contrastText, ordinal, safeColor } from '@/lib/text';

export async function generateMetadata({ params }: PageProps<'/[league]/teams'>): Promise<Metadata> {
  const site = await siteOr404((await params).league);
  return { title: 'Teams', description: `The teams of the ${site.league.name}: rosters, schedules and stats.` };
}

type CardTeam = { id: number; slug: string; city: string | null; name: string; abbr: string | null; primaryColor: string | null; secondaryColor: string | null; logoKey: string | null };

function TeamCard({ site, team, row, place }: { site: Site; team: CardTeam; row?: StandingsRow; place?: number }) {
  const primary = safeColor(team.primaryColor, '#0b2346');
  const base = href(site, `/teams/${team.slug}`);
  return (
    <article className="card group relative flex flex-col overflow-hidden transition-shadow hover:shadow-lift">
      <div className="relative flex h-24 items-center justify-center" style={{ backgroundColor: primary, color: contrastText(primary) }}>
        <div aria-hidden className="absolute inset-x-0 bottom-0 h-1" style={{ backgroundColor: safeColor(team.secondaryColor, '#f2c14e') }} />
        <span className="flex size-16 items-center justify-center rounded-xl bg-white shadow-md"><TeamLogo team={team} size={48} /></span>
        {place != null && <span className="absolute right-3 top-2.5 text-xs font-bold uppercase tracking-wide opacity-80">{ordinal(place)}</span>}
      </div>
      <div className="flex flex-1 flex-col p-4">
        <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">{team.city}</p>
        <h3 className="font-display text-xl font-extrabold uppercase leading-tight text-slate-900">
          <Link href={base} className="after:absolute after:inset-0 group-hover:underline">{team.name}</Link>
        </h3>
        {row && row.gp > 0 && (
          <p className="mt-1 text-sm text-slate-600">
            {row.w}-{row.l}-{row.otl + row.sol}{row.t ? `-${row.t}` : ''} · <span className="font-semibold text-slate-900">{row.pts} pts</span>
            {row.streak && <span className="text-slate-500"> · {row.streak}</span>}
          </p>
        )}
        <div className="relative z-[1] mt-auto flex gap-4 pt-3 text-sm font-semibold">
          <Link href={`${base}?tab=roster`} className="text-brand hover:underline">Roster</Link>
          <Link href={`${base}?tab=schedule`} className="text-brand hover:underline">Schedule</Link>
          <Link href={`${base}?tab=stats`} className="text-brand hover:underline">Stats</Link>
        </div>
      </div>
    </article>
  );
}

export default async function TeamsPage({ params }: PageProps<'/[league]/teams'>) {
  const site = await siteOr404((await params).league);
  const { league } = site;
  const season = await getCurrentSeason(league.id);
  const sd = season ? await standingsFor(league, season.id) : null;
  let groups: { key: string; name: string; teams: { team: CardTeam; row?: StandingsRow }[] }[];
  if (sd && sd.rows.length) {
    groups = sd.byDivision.map(d => ({ key: d.key, name: d.name, teams: d.rows.map(r => ({ team: r.team, row: r })) }));
  } else {
    const all = [...(await leagueTeams(league.id)).values()].filter(t => t.active).sort((a, b) => a.sortOrder - b.sortOrder || a.city.localeCompare(b.city));
    groups = all.length ? [{ key: 'all', name: '', teams: all.map(team => ({ team })) }] : [];
  }
  const many = groups.length > 1;
  return (
    <Page>
      <PageHeader title="Teams" subtitle={season ? `${season.name} · ${groups.reduce((n, g) => n + g.teams.length, 0)} teams` : undefined} />
      {groups.length === 0 ? (
        <Empty icon={<Shield />} title="No teams yet">The league's teams appear here once they are added.</Empty>
      ) : (
        <div className="space-y-8">
          {groups.map(g => (
            <section key={g.key} aria-labelledby={many ? `div-${g.key}` : undefined}>
              {many && <SectionTitle id={`div-${g.key}`} title={g.name} />}
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                {g.teams.map((t, i) => <TeamCard key={t.team.id} site={site} team={t.team} row={t.row} place={many && t.row?.gp ? i + 1 : undefined} />)}
              </div>
            </section>
          ))}
        </div>
      )}
    </Page>
  );
}

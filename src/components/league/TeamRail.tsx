// Every team's logo in a row across the top of the league site, each a link to its team page.
import Link from 'next/link';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { leagueTeams } from '@/lib/hockey/queries';
import { siteT } from '@/lib/i18n/server';
import { href, type Site } from '@/lib/leagues';

export async function TeamRail({ site }: { site: Site }) {
  const teams = [...(await leagueTeams(site.league.id)).values()].filter(t => t.active);
  if (teams.length < 2) return null;
  const tr = await siteT(site.league);
  return (
    <nav aria-label={tr('Teams')} className="hidden border-b border-line bg-white md:block">
      <ul className="no-scrollbar mx-auto flex max-w-7xl items-center justify-center gap-1 overflow-x-auto px-4 py-1.5 sm:px-6">
        {teams.map(t => (
          <li key={t.id} className="shrink-0">
            <Link
              href={href(site, `/teams/${t.slug}`)}
              title={`${t.city} ${t.name}`}
              className="flex size-10 items-center justify-center rounded transition-colors hover:bg-slate-100"
            >
              <TeamLogo team={t} size={28} />
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

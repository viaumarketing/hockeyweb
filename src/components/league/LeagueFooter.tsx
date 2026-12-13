import Link from 'next/link';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { PlatformMark } from '@/components/layout/PlatformMark';
import { db } from '@/db';
import { sponsors } from '@/db/schema';
import { platformName } from '@/lib/commerce/settings';
import { env } from '@/lib/env';
import { href, type Site } from '@/lib/leagues';
import { mediaUrl } from '@/lib/storage-url';

export async function LeagueFooter({ site }: { site: Site }) {
  const { league } = site;
  const sp = await db.select().from(sponsors).where(and(eq(sponsors.leagueId, league.id), isNull(sponsors.teamId), eq(sponsors.active, true))).orderBy(asc(sponsors.sortOrder)).limit(24).catch(() => []);
  const social = Object.entries(league.social || {}).filter(([, v]) => !!v) as [string, string][];
  return (
    <footer className="mt-16 border-t border-slate-200 bg-white">
      {sp.length > 0 && (
        <div className="border-b border-slate-100">
          <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-center gap-x-10 gap-y-4 px-4 py-6 sm:px-6">
            {sp.map(s => {
              const logo = mediaUrl(s.logoKey);
              const inner = logo
                // eslint-disable-next-line @next/next/no-img-element
                ? <img src={logo} alt={s.name} className="h-10 w-auto object-contain opacity-80 grayscale transition hover:opacity-100 hover:grayscale-0" loading="lazy" />
                : <span className="text-sm font-semibold text-slate-500">{s.name}</span>;
              return s.url ? <a key={s.id} href={s.url} target="_blank" rel="noopener noreferrer sponsored">{inner}</a> : <span key={s.id}>{inner}</span>;
            })}
          </div>
        </div>
      )}
      <div className="mx-auto grid max-w-7xl gap-6 px-4 py-8 text-sm text-slate-500 sm:grid-cols-3 sm:px-6">
        <div>
          <p className="font-display text-lg font-bold uppercase text-slate-800">{league.name}</p>
          {league.contactEmail && <a href={`mailto:${league.contactEmail}`} className="mt-1 block hover:text-slate-800">{league.contactEmail}</a>}
          {league.contactPhone && <a href={`tel:${league.contactPhone.replace(/[^\d+]/g, '')}`} className="mt-1 block hover:text-slate-800">{league.contactPhone}</a>}
          {league.websiteUrl && <a href={league.websiteUrl} className="mt-1 block hover:text-slate-800" rel="noopener">{league.websiteUrl.replace(/^https?:\/\//, '')}</a>}
          {league.mailingAddress && <address className="mt-2 whitespace-pre-line not-italic">{league.mailingAddress}</address>}
        </div>
        <nav className="flex flex-wrap content-start gap-x-4 gap-y-1.5">
          <Link href={href(site, '/scores')} className="hover:text-slate-800">Scores</Link>
          <Link href={href(site, '/standings')} className="hover:text-slate-800">Standings</Link>
          <Link href={href(site, '/stats')} className="hover:text-slate-800">Stats</Link>
          <Link href={href(site, '/records')} className="hover:text-slate-800">Records</Link>
          <Link href={href(site, '/awards')} className="hover:text-slate-800">Awards</Link>
          <Link href={href(site, '/transactions')} className="hover:text-slate-800">Transactions</Link>
          <Link href={href(site, '/teams')} className="hover:text-slate-800">Teams</Link>
          <Link href={href(site, '/news')} className="hover:text-slate-800">News</Link>
          <Link href={href(site, '/about')} className="hover:text-slate-800">About</Link>
          {social.map(([k, v]) => <a key={k} href={v} target="_blank" rel="noopener noreferrer" className="capitalize hover:text-slate-800">{k}</a>)}
          <span className="mt-2 flex w-full flex-wrap gap-x-4 gap-y-1.5 border-t border-slate-100 pt-2" aria-label="For fans">
            <span className="font-semibold text-slate-700">Fans</span>
            <a href={`/api/v2/leagues/${league.slug}/calendar.ics`} className="hover:text-slate-800">Subscribe to calendar</a>
            <a href={`/api/v2/leagues/${league.slug}/schedule?format=csv`} className="hover:text-slate-800">Download schedule (CSV)</a>
            <Link href={href(site, '/teams')} className="hover:text-slate-800">Team websites</Link>
            <Link href={href(site, '/search')} className="hover:text-slate-800">Player search</Link>
            <Link href={href(site, '/seasons')} className="hover:text-slate-800">Season archive</Link>
            <Link href={href(site, '/suspensions')} className="hover:text-slate-800">Suspensions</Link>
            <Link href={href(site, '/lists')} className="hover:text-slate-800">Player lists</Link>
          </span>
        </nav>
        <p className="sm:text-right">
          Powered by{' '}
          <a href={env.appUrl} className="inline-flex items-center gap-1.5 align-middle font-semibold text-slate-700 hover:underline">
            <PlatformMark size={18} lazy />{await platformName()}
          </a>
        </p>
      </div>
    </footer>
  );
}

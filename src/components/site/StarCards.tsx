// Players of the week and month on the league site: a pick's card (its title, the player, their team
// and the numbers that earned it), big on its own page and compact on the home page.
import Link from 'next/link';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { Avatar } from '@/components/ui/Avatar';
import { cx } from '@/lib/cx';
import type { Translator } from '@/lib/i18n';
import { siteT } from '@/lib/i18n/server';
import { href, type Site } from '@/lib/leagues';
import type { StarPeriod } from '@/lib/people/star-rules';
import type { ShownPick } from '@/lib/people/stars';
import { starShortIn, starStatsIn, starTitle } from '@/lib/site/star-text';

const accent = (p: ShownPick) => p.team?.primaryColor || 'var(--brand)';

export async function StarCard({ site, pick, period, compact, t: given }: { site: Site; pick: ShownPick; period: StarPeriod; compact?: boolean; t?: Translator }) {
  const t = given ?? await siteT(site.league);
  const stats = starStatsIn(t, pick.line);
  const playerHref = href(site, `/players/${pick.playerId}`);
  const team = pick.team;
  if (compact) {
    return (
      <article className="relative flex items-center gap-3 overflow-hidden rounded-card border border-line bg-white py-3 pr-3 pl-4">
        <span aria-hidden className="absolute inset-y-0 left-0 w-1" style={{ background: accent(pick) }} />
        <Avatar name={pick.name} photoKey={pick.photoKey} size={48} />
        <div className="min-w-0 flex-1">
          <p className="font-display text-xs leading-none font-bold text-slate-500 uppercase">{starTitle(t, pick.slot, period)}</p>
          <Link href={playerHref} className="mt-1 block truncate font-semibold text-slate-900 hover:text-brand hover:underline">{pick.name}</Link>
          <p className="mt-0.5 flex items-center gap-1.5 truncate text-xs text-slate-600">
            {team && <TeamLogo team={team} size={14} />}
            <span className="truncate">{starShortIn(t, pick.line)}</span>
          </p>
        </div>
      </article>
    );
  }
  return (
    <article className="flex flex-col overflow-hidden rounded-card border border-line bg-white">
      <div aria-hidden className="h-1.5" style={{ background: accent(pick) }} />
      <div className="flex flex-1 flex-col p-5">
        <h3 className="font-display text-base leading-none font-extrabold text-slate-500 uppercase">{starTitle(t, pick.slot, period)}</h3>
        <div className="mt-4 flex items-center gap-4">
          <Avatar name={pick.name} photoKey={pick.photoKey} size={72} />
          <div className="min-w-0">
            <Link href={playerHref} className="block font-display text-2xl leading-tight font-extrabold text-slate-900 uppercase hover:text-brand hover:underline">
              <span className="block text-base font-bold text-slate-600">{pick.firstName}</span>
              {pick.lastName}
            </Link>
            <p className="mt-1 text-sm text-slate-600">{pick.number ? `#${pick.number} ` : ''}{pick.position ? t(`${pick.position}|position`) : pick.position}</p>
          </div>
        </div>
        {team && (
          <Link href={href(site, `/teams/${team.slug}`)} className="mt-4 inline-flex items-center gap-2 self-start text-sm font-semibold text-slate-700 hover:underline">
            <TeamLogo team={team} size={22} />{team.city} {team.name}
          </Link>
        )}
        <dl className={cx('mt-5 grid border-t border-line pt-4 text-center', stats.length > 4 ? 'grid-cols-5' : 'grid-cols-4')}>
          {stats.map(s => (
            <div key={s.k} className="min-w-0">
              <dt className="text-[0.6875rem] font-semibold text-slate-500">{s.k}</dt>
              <dd className="font-display text-xl leading-tight font-extrabold text-slate-900 tabular-nums">{s.v}</dd>
            </div>
          ))}
        </dl>
      </div>
    </article>
  );
}

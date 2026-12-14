// The inner pages of a team's own website: roster (photo cards or a table), schedule, stats, news
// and team info. The [league] pages render these when the address is a team's site.
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { MapPin, Newspaper, Users } from 'lucide-react';
import { FilterForm, qs } from '@/components/site/Filters';
import { NewsTile } from '@/components/site/NewsCard';
import { RookieMark, RosterStatus } from '@/components/site/People';
import { SeasonSelect, SOCIAL_LABEL } from '@/components/site/SeasonSelect';
import { Page } from '@/components/site/Section';
import { ContactCard, SponsorsCard, TicketsCard } from '@/components/site/team/TeamCards';
import { RosterTab, ScheduleTab, StatsTab } from '@/components/site/team/TeamPage';
import { Avatar } from '@/components/ui/Avatar';
import { buttonClass } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { PillLinks } from '@/components/ui/Tabs';
import { ageOn, todayIn } from '@/lib/dates';
import { LETTER_LABEL, posName } from '@/lib/hockey/format';
import type { TeamRow } from '@/lib/hockey/queries';
import type { Translator } from '@/lib/i18n';
import { siteT } from '@/lib/i18n/server';
import { href, listSeasons, pickSeason, type Site } from '@/lib/leagues';
import { mapUrl } from '@/lib/site/links';
import { newsList } from '@/lib/site/news';
import { intParam, one } from '@/lib/site/params';
import { leagueBase, siteTeam, teamSponsors, teamStaff, teamVenue, type PublicStaff } from '@/lib/site/teamsite';
import { teamPageData, type TeamPageData } from '@/lib/site/teams';
import { mediaUrl } from '@/lib/storage-url';
import { cleanUrl } from '@/lib/text';

type SP = Record<string, string | string[] | undefined>;

async function teamOr404(site: Site): Promise<TeamRow> {
  const team = await siteTeam(site);
  if (!team) notFound();
  return team;
}

/** The team, the season asked for (?season=) and its page data. */
async function seasonData(site: Site, sp: SP) {
  const { league } = site;
  const team = await teamOr404(site);
  const [seasons, season] = await Promise.all([listSeasons(league.id), pickSeason(league.id, sp.season)]);
  const data = season ? await teamPageData(league, season.id, team, todayIn(league.timezone)) : null;
  return { team, seasons, season, data, seasonParam: season && !season.isCurrent ? season.id : null };
}

function NoSeason({ t }: { t: Translator }) {
  return <Empty title={t('No season yet')}>{t('The schedule, roster and stats appear here once the league sets up a season.')}</Empty>;
}

export async function TeamSiteRoster({ site, sp }: { site: Site; sp: SP }) {
  const [{ team, seasons, season, data, seasonParam }, t] = await Promise.all([seasonData(site, sp), siteT(site.league)]);
  const base = href(site, '/roster');
  const table = one(sp.view) === 'table';
  const link = (view: string | null) => `${base}${qs({ season: seasonParam, view })}`;
  const playerHref = (id: number) => href(site, `/players/${id}`);
  return (
    <Page>
      <PageHeader
        title={t('Roster')}
        subtitle={season ? `${team.city} ${team.name} · ${season.name}` : undefined}
        actions={season ? (
          <FilterForm action={base} keep={{ view: table ? 'table' : null }} t={t}>
            <SeasonSelect seasons={seasons} value={season.id} t={t} />
          </FilterForm>
        ) : undefined}
      />
      {!season || !data ? <NoSeason t={t} /> : (
        <>
          {data.roster.length > 0 && (
            <PillLinks className="mb-5" items={[{ href: link(null), label: t('Photos'), active: !table }, { href: link('table'), label: t('Table and stats'), active: table }]} />
          )}
          {table ? <RosterTab data={data} playerHref={playerHref} seasonName={season.name} t={t} /> : <RosterCards data={data} playerHref={playerHref} seasonName={season.name} t={t} />}
          {data.staff.length > 0 && <StaffCard staff={data.staff} className="mt-8" t={t} />}
        </>
      )}
    </Page>
  );
}

const GROUPS = [
  { key: 'F', title: 'Forwards', test: (p: string) => p !== 'D' && p !== 'G' },
  { key: 'D', title: 'Defence', test: (p: string) => p === 'D' },
  { key: 'G', title: 'Goalies', test: (p: string) => p === 'G' },
];

function RosterCards({ data, playerHref, seasonName, t }: { data: TeamPageData; playerHref: (id: number) => string; seasonName: string; t: Translator }) {
  if (!data.roster.length) return <Empty icon={<Users />} title={t('No roster yet')}>{t('The {season} roster appears here once the team submits it.', { season: seasonName })}</Empty>;
  return (
    <div className="space-y-8">
      {GROUPS.map(grp => {
        const list = data.roster.filter(r => grp.test(r.player.position));
        if (!list.length) return null;
        return (
          <section key={grp.key} aria-labelledby={`grp-${grp.key}`}>
            <h2 id={`grp-${grp.key}`} className="mb-3 font-display text-xl font-bold uppercase tracking-wide text-slate-900">{t(grp.title)}</h2>
            <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
              {list.map(r => {
                const p = r.player;
                const photo = mediaUrl(p.photoKey);
                const age = ageOn(p.birthdate);
                return (
                  <li key={r.rosterId}>
                    <Link href={playerHref(p.id)} className="group card block h-full overflow-hidden transition-shadow hover:shadow-lift">
                      <div className="relative aspect-[4/5] overflow-hidden bg-brand">
                        {photo ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={photo} alt="" className="size-full object-cover object-top transition-transform group-hover:scale-[1.03]" loading="lazy" />
                        ) : (
                          <span aria-hidden className="flex size-full items-center justify-center font-display text-7xl font-extrabold text-brand-contrast opacity-25">
                            {r.number ?? `${p.firstName[0] ?? ''}${p.lastName[0] ?? ''}`}
                          </span>
                        )}
                        {r.number && <span className="absolute left-2 top-2 rounded-md bg-accent px-2 py-0.5 font-display text-lg font-extrabold leading-tight text-accent-contrast">#{r.number}</span>}
                        {r.letter && <span className="absolute right-2 top-2 flex size-7 items-center justify-center rounded-full bg-white font-display text-sm font-extrabold text-slate-900 shadow" title={LETTER_LABEL[r.letter] ? t(LETTER_LABEL[r.letter]) : r.letter}>{r.letter}</span>}
                      </div>
                      <div className="p-3">
                        <p className="font-semibold leading-tight text-slate-900 group-hover:underline">{p.firstName} {p.lastName}</p>
                        <p className="mt-0.5 flex flex-wrap items-center gap-x-1 text-xs text-slate-500">
                          {t(posName(p.position))}{age != null ? ` · ${t('Age {n}', { n: age })}` : ''}{r.rookie && <RookieMark t={t} />}<RosterStatus status={r.status} t={t} />
                        </p>
                        {(p.height || p.weight) && <p className="text-xs text-slate-500">{[p.height, p.weight ? t('{n} lb', { n: p.weight }) : null].filter(Boolean).join(' · ')}</p>}
                        {p.hometown && <p className="truncate text-xs text-slate-500">{p.hometown}</p>}
                      </div>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

function StaffCard({ staff, className, t }: { staff: PublicStaff[]; className?: string; t: Translator }) {
  // head shots and bios: a card each; names and roles only: a compact list
  const rich = staff.some(s => s.photoKey || s.bio);
  return (
    <Card className={className}>
      <CardHeader title={t('Staff')} />
      {rich ? (
        <ul className="grid gap-x-8 px-5 sm:grid-cols-2">
          {staff.map(s => (
            <li key={s.id} className="flex items-start gap-4 border-b border-slate-100 py-4 last:border-0">
              <Avatar name={s.name} photoKey={s.photoKey} size={64} />
              <div className="min-w-0">
                <p className="font-semibold leading-tight text-slate-900">{s.name}</p>
                <p className="mt-0.5 text-sm font-medium text-slate-500">{s.role ? t(s.role) : s.role}</p>
                {s.bio && <p className="mt-2 text-sm leading-relaxed whitespace-pre-line text-slate-600">{s.bio}</p>}
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <ul className="grid gap-x-8 px-5 sm:grid-cols-2">
          {staff.map(s => (
            <li key={s.id} className="flex items-center justify-between gap-3 border-b border-slate-100 py-2.5 text-sm last:border-0">
              <span className="font-medium text-slate-900">{s.name}</span>
              <span className="text-right text-slate-500">{s.role ? t(s.role) : s.role}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export async function TeamSiteSchedule({ site, sp }: { site: Site; sp: SP }) {
  const [{ team, seasons, season, data, seasonParam }, lb, t] = await Promise.all([seasonData(site, sp), leagueBase(site), siteT(site.league)]);
  const base = href(site, '/schedule');
  return (
    <Page>
      <PageHeader
        title={t('Schedule')}
        subtitle={season ? `${team.city} ${team.name} · ${season.name}` : undefined}
        actions={season ? (
          <FilterForm action={base} t={t}>
            <SeasonSelect seasons={seasons} value={season.id} t={t} />
          </FilterForm>
        ) : undefined}
      />
      {!season || !data ? <NoSeason t={t} /> : (
        <ScheduleTab
          site={site}
          team={team}
          data={data}
          base={base}
          seasonParam={seasonParam}
          typeParam={one(sp.type)}
          gameHref={id => href(site, `/games/${id}`)}
          teamHref={slug => href(lb, `/teams/${slug}`)}
          onTeamSite
          t={t}
        />
      )}
    </Page>
  );
}

export async function TeamSiteStats({ site, sp }: { site: Site; sp: SP }) {
  const [{ team, seasons, season, data }, t] = await Promise.all([seasonData(site, sp), siteT(site.league)]);
  const base = href(site, '/stats');
  return (
    <Page>
      <PageHeader
        title={t('Stats')}
        subtitle={season ? `${team.city} ${team.name} · ${season.name}` : undefined}
        actions={season ? (
          <FilterForm action={base} t={t}>
            <SeasonSelect seasons={seasons} value={season.id} t={t} />
          </FilterForm>
        ) : undefined}
      />
      {!season || !data ? <NoSeason t={t} /> : <StatsTab data={data} playerHref={id => href(site, `/players/${id}`)} seasonName={season.name} stats={site.league.rules.playerStats} t={t} />}
    </Page>
  );
}

const PER_PAGE = 12;

export async function TeamSiteNews({ site, sp }: { site: Site; sp: SP }) {
  const { league } = site;
  const team = await teamOr404(site);
  const page = intParam(sp.page, 1, 1, 500);
  const [rows, lb, t] = await Promise.all([
    newsList(league.id, { teamId: team.id, limit: PER_PAGE + 1, offset: (page - 1) * PER_PAGE }),
    leagueBase(site),
    siteT(league),
  ]);
  const list = rows.slice(0, PER_PAGE);
  const base = href(site, '/news');
  return (
    <Page>
      <PageHeader title={t('News')} subtitle={`${team.city} ${team.name}`} />
      {list.length ? (
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {list.map(n => <NewsTile key={n.id} item={n} href={href(site, `/news/${n.slug}`)} t={t} />)}
        </div>
      ) : (
        <Empty icon={<Newspaper />} title={page > 1 ? t('No more stories') : t('No news yet')}>
          {t('Stories and game recaps of the {team} appear here.', { team: team.name })}
        </Empty>
      )}
      <nav aria-label={t('More news')} className="mt-8 flex flex-wrap items-center justify-between gap-3 text-sm">
        <span className="flex gap-2">
          {page > 1 && <Link href={page === 2 ? base : `${base}?page=${page - 1}`} className={buttonClass('secondary', 'sm')}>{t('Newer stories')}</Link>}
          {rows.length > PER_PAGE && <Link href={`${base}?page=${page + 1}`} className={buttonClass('secondary', 'sm')}>{t('Older stories')}</Link>}
        </span>
        <a href={href(lb, '/news')} className="link">{t('All {league} news', { league: league.shortName || league.name })}</a>
      </nav>
    </Page>
  );
}

export async function TeamSiteAbout({ site }: { site: Site }) {
  const { league } = site;
  const team = await teamOr404(site);
  const [venue, staff, sponsors, lb, t] = await Promise.all([
    teamVenue(league.id, team.homeVenueId),
    teamStaff(league.id, team.id),
    teamSponsors(league.id, team.id),
    leagueBase(site),
    siteT(league),
  ]);
  const social = Object.entries(team.social || {}).map(([k, v]) => [k, cleanUrl(v as string)] as const).filter((x): x is readonly [string, string] => !!x[1]);
  return (
    <Page>
      <PageHeader title={t('Team info')} subtitle={`${team.city} ${team.name}`} />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="min-w-0 space-y-6 lg:col-span-2">
          <Card>
            <CardHeader title={t('About the {team}', { team: team.name })} />
            <div className="p-5">
              {team.about
                ? <p className="whitespace-pre-line text-slate-700">{team.about}</p>
                : <p className="text-slate-600">{t('The {team} are a member club of the {league}.', { team: `${team.city} ${team.name}`, league: league.name })}</p>}
              {team.founded && <p className="mt-3 text-sm text-slate-500">{t('Founded {year}', { year: team.founded })}</p>}
            </div>
          </Card>
          <TicketsCard team={team} id="tickets" t={t} />
          {venue && (
            <Card>
              <CardHeader title={t('Home arena')} />
              <div className="flex items-start gap-3 p-5">
                <MapPin className="mt-0.5 size-5 shrink-0 text-accent" aria-hidden />
                <div className="min-w-0">
                  <p className="font-semibold text-slate-900">{venue.name}</p>
                  {(venue.address || venue.city) && <p className="text-sm text-slate-600">{[venue.address, venue.city].filter(Boolean).join(', ')}</p>}
                  <a className="link mt-1 inline-block text-sm" target="_blank" rel="noopener noreferrer" href={mapUrl(venue.name, venue.address, venue.city)}>{t('Map and directions')}</a>
                </div>
              </div>
            </Card>
          )}
          {staff.length > 0 && <StaffCard staff={staff} t={t} />}
        </div>
        <aside className="min-w-0 space-y-6">
          <ContactCard team={team} id="contact" t={t} />
          {social.length > 0 && (
            <Card>
              <CardHeader title={t('Follow us')} />
              <ul className="flex flex-wrap gap-2 p-5">
                {social.map(([k, v]) => (
                  <li key={k}><a href={v} target="_blank" rel="noopener noreferrer" className={buttonClass('secondary', 'sm')}>{SOCIAL_LABEL[k] || k}</a></li>
                ))}
              </ul>
            </Card>
          )}
          <SponsorsCard sponsors={sponsors} t={t} />
          <Card className="p-5">
            <p className="eyebrow">{t('Our league')}</p>
            <p className="mt-1 font-display text-lg font-bold uppercase leading-tight text-slate-900">{league.name}</p>
            <p className="mt-1 text-sm text-slate-600">{t('The {team} are a member club of the {league}.', { team: team.name, league: league.name })}</p>
            <a href={lb} className="link mt-2 inline-block text-sm">{t('Visit the league website')}</a>
          </Card>
        </aside>
      </div>
    </Page>
  );
}

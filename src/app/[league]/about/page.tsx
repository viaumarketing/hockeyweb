// About the league: its story, its teams and their rinks, how games and standings work, how to reach
// the league office, and its partners.
import type { Metadata } from 'next';
import Link from 'next/link';
import { Globe, Mail, MapPin, Phone } from 'lucide-react';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { Page, SectionTitle } from '@/components/site/Section';
import { SOCIAL_LABEL } from '@/components/site/SeasonSelect';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { PageHeader } from '@/components/ui/PageHeader';
import { Stat } from '@/components/ui/Stat';
import { TeamSiteAbout } from '@/components/site/teamsite/TeamSitePages';
import { fixed } from '@/lib/hockey/format';
import { seasonTeamList } from '@/lib/hockey/queries';
import { num } from '@/lib/i18n';
import { gameFormatText, pointSystemText } from '@/lib/i18n/hockey';
import { siteT } from '@/lib/i18n/server';
import { getCurrentSeason, href } from '@/lib/leagues';
import { plainText, renderMarkdown } from '@/lib/markdown';
import { aboutData } from '@/lib/site/about';
import { mapUrl } from '@/lib/site/links';
import { siteOr404 } from '@/lib/site/params';
import { mediaUrl } from '@/lib/storage-url';
import { cleanUrl } from '@/lib/text';

export async function generateMetadata({ params }: PageProps<'/[league]/about'>): Promise<Metadata> {
  const { league } = await siteOr404((await params).league);
  const t = await siteT(league);
  return {
    title: t('About'),
    description: league.tagline || plainText(league.about, 160) || t('About the {league}: its teams, rinks and how the league works.', { league: league.name }),
  };
}

export default async function AboutPage({ params }: PageProps<'/[league]/about'>) {
  const site = await siteOr404((await params).league);
  if (site.teamId) return <TeamSiteAbout site={site} />;
  const { league } = site;
  const t = await siteT(league);
  const season = await getCurrentSeason(league.id);
  const [data, teams] = await Promise.all([aboutData(league.id, season?.id ?? null), season ? seasonTeamList(league.id, season.id) : Promise.resolve([])]);
  const rinkOf = new Map(data.rinks.flatMap(r => r.teams.map(t => [t.id, r] as const)));
  // the season's teams by division, conference by conference
  const divisions = new Map<string, { name: string; conference: string | null; sort: number; teams: typeof teams }>();
  for (const x of teams.filter(y => y.active)) {
    const key = x.divisionName ?? '';
    if (!divisions.has(key)) divisions.set(key, { name: x.divisionName ?? t('Teams'), conference: x.conference, sort: x.divisionSort, teams: [] });
    divisions.get(key)!.teams.push(x);
  }
  const groups = [...divisions.values()].sort((a, b) => (a.conference ?? '').localeCompare(b.conference ?? '') || a.sort - b.sort || a.name.localeCompare(b.name));
  const social = Object.entries(league.social || {}).filter(([, v]) => !!cleanUrl(v)) as [string, string][];
  const website = cleanUrl(league.websiteUrl);
  const s = data.season;
  const who = { league: league.name, level: league.level ?? '', region: league.region ?? '' };
  const intro = [
    league.level
      ? league.region ? t('The {league} is a {level} league in {region}.', who) : t('The {league} is a {level} league.', who)
      : league.region ? t('The {league} is a hockey league in {region}.', who) : t('The {league} is a hockey league.', who),
    s && s.teams ? t.n(s.teams, '{n} team plays in the {season} season.', '{n} teams play in the {season} season.', { season: season!.name }) : '',
  ].filter(Boolean).join(' ');

  return (
    <Page>
      <PageHeader eyebrow={league.name} title={t('About the league')} subtitle={league.tagline} />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-w-0 space-y-8">
          <Card>
            <CardBody>
              {league.about
                ? <div className="prose-hw text-base" dangerouslySetInnerHTML={{ __html: renderMarkdown(league.about) }} />
                : <p className="text-base text-slate-700">{intro}</p>}
            </CardBody>
          </Card>

          {s && s.games > 0 && (
            <section aria-labelledby="numbers">
              <SectionTitle id="numbers" title={t('{season} in numbers', { season: season!.name })} />
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <Stat label={t('Teams')} value={s.teams} />
                <Stat label={t('Games played')} value={s.played} hint={t('of {n} scheduled', { n: s.games })} />
                <Stat label={t('Goals')} value={s.goals} />
                <Stat label={t('Goals a game')} value={s.played ? num(t.locale, fixed(s.goals / s.played, 2)) : '–'} />
              </div>
            </section>
          )}

          {groups.length > 0 && (
            <section aria-labelledby="teams">
              <SectionTitle id="teams" title={t('The teams')} action={<Link href={href(site, '/teams')} className="link">{t('All teams')}</Link>} />
              <div className="grid gap-4 md:grid-cols-2">
                {groups.map(g => (
                  <Card key={g.name}>
                    <CardHeader title={g.name} subtitle={g.conference ? t('{name} Conference', { name: g.conference }) : undefined} />
                    <ul className="divide-y divide-slate-100">
                      {g.teams.map(x => {
                        const rink = rinkOf.get(x.id);
                        return (
                          <li key={x.id}>
                            <Link href={href(site, `/teams/${x.slug}`)} className="flex items-center gap-3 px-5 py-3 hover:bg-slate-50">
                              <TeamLogo team={x} size={32} />
                              <span className="min-w-0 flex-1">
                                <span className="block truncate font-semibold text-slate-900">{x.city} {x.name}</span>
                                {rink && <span className="block truncate text-xs text-slate-500">{rink.name}{rink.city ? `, ${rink.city}` : ''}</span>}
                              </span>
                            </Link>
                          </li>
                        );
                      })}
                    </ul>
                  </Card>
                ))}
              </div>
            </section>
          )}

          {data.rinks.length > 0 && (
            <section aria-labelledby="rinks">
              <SectionTitle id="rinks" title={t('Rinks')} />
              <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                {data.rinks.map(r => (
                  <Card key={r.id} className="flex gap-3 p-4">
                    <MapPin className="mt-0.5 size-5 shrink-0 text-accent" aria-hidden />
                    <div className="min-w-0 text-sm">
                      <p className="font-semibold text-slate-900">{r.name}</p>
                      {(r.address || r.city) && <p className="text-slate-600">{[r.address, r.city].filter(Boolean).join(', ')}</p>}
                      {r.teams.length > 0 && (
                        <p className="mt-2 flex flex-wrap items-center gap-1.5 text-slate-600">
                          <span className="sr-only">{t('Home of')}</span>
                          {r.teams.map(x => (
                            <Link key={x.id} href={href(site, `/teams/${x.slug}`)} className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 py-0.5 pl-0.5 pr-2.5 text-xs font-medium text-slate-700 hover:bg-slate-200">
                              <TeamLogo team={x} size={18} />{x.name}
                            </Link>
                          ))}
                        </p>
                      )}
                      <a className="link mt-2 inline-block" target="_blank" rel="noopener noreferrer" href={mapUrl(r.name, r.address, r.city)}>{t('Map and directions')}</a>
                    </div>
                  </Card>
                ))}
              </div>
            </section>
          )}
        </div>

        <aside className="space-y-6">
          {(league.contactEmail || league.contactPhone || league.mailingAddress || website || social.length > 0) && (
            <Card>
              <CardHeader title={t('Contact the league')} />
              <CardBody className="space-y-3 text-sm">
                {league.contactEmail && (
                  <a href={`mailto:${league.contactEmail}`} className="flex items-center gap-2.5 font-medium text-slate-800 hover:text-brand">
                    <Mail className="size-4 shrink-0 text-slate-400" aria-hidden />{league.contactEmail}
                  </a>
                )}
                {league.contactPhone && (
                  <a href={`tel:${league.contactPhone.replace(/[^\d+]/g, '')}`} className="flex items-center gap-2.5 font-medium text-slate-800 hover:text-brand">
                    <Phone className="size-4 shrink-0 text-slate-400" aria-hidden />{league.contactPhone}
                  </a>
                )}
                {league.mailingAddress && (
                  <address className="flex items-start gap-2.5 whitespace-pre-line font-medium not-italic text-slate-800">
                    <MapPin className="mt-0.5 size-4 shrink-0 text-slate-400" aria-hidden />{league.mailingAddress}
                  </address>
                )}
                {website && (
                  <a href={website} target="_blank" rel="noopener" className="flex items-center gap-2.5 font-medium text-slate-800 hover:text-brand">
                    <Globe className="size-4 shrink-0 text-slate-400" aria-hidden />{website.replace(/^https?:\/\//, '').replace(/\/$/, '')}
                  </a>
                )}
                {social.length > 0 && (
                  <div className="flex flex-wrap gap-2 pt-1">
                    {social.map(([k, v]) => (
                      <a key={k} href={cleanUrl(v)!} target="_blank" rel="noopener noreferrer" className="rounded-full border border-slate-200 px-3 py-1 text-xs font-semibold text-slate-700 hover:border-brand hover:text-brand">
                        {SOCIAL_LABEL[k] ?? k}
                      </a>
                    ))}
                  </div>
                )}
              </CardBody>
            </Card>
          )}

          <Card>
            <CardHeader title={t('How it works')} />
            <CardBody className="space-y-4 text-sm text-slate-700">
              <dl className="divide-y divide-slate-100 rounded-lg border border-slate-100">
                {pointSystemText(t, league.rules.points, league.rules.periods).map(r => (
                  <div key={r.label} className="flex justify-between px-3 py-2">
                    <dt>{r.label}</dt>
                    <dd className="font-semibold tabular-nums text-slate-900">{r.value}</dd>
                  </div>
                ))}
              </dl>
              {gameFormatText(t, league.rules.periods).map(x => <p key={x}>{x}</p>)}
              <p><Link href={href(site, '/standings')} className="link">{t('How ties in the standings are broken')}</Link></p>
            </CardBody>
          </Card>

          {data.sponsors.length > 0 && (
            <Card>
              <CardHeader title={t('Partners')} />
              <ul className="grid grid-cols-2 gap-px bg-slate-100">
                {data.sponsors.map(sp => {
                  const logo = mediaUrl(sp.logoKey);
                  const url = cleanUrl(sp.url);
                  const inner = (
                    <>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      {logo ? <img src={logo} alt={sp.name} className="h-10 w-auto max-w-full object-contain" loading="lazy" /> : <span className="text-sm font-semibold text-slate-700">{sp.name}</span>}
                      {sp.tier && <span className="mt-1 block text-[11px] uppercase tracking-wide text-slate-400">{sp.tier}</span>}
                    </>
                  );
                  return (
                    <li key={sp.id} className="bg-white odd:last:col-span-2">
                      {url
                        ? <a href={url} target="_blank" rel="noopener noreferrer sponsored" className="flex min-h-20 flex-col items-center justify-center p-3 text-center hover:bg-slate-50">{inner}</a>
                        : <div className="flex min-h-20 flex-col items-center justify-center p-3 text-center">{inner}</div>}
                    </li>
                  );
                })}
              </ul>
            </Card>
          )}
        </aside>
      </div>
    </Page>
  );
}

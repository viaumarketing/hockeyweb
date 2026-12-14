// The league's season awards: the winners of a season (the stats' leaders while it is being played),
// or one award's winners season by season (?award=).
import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowLeft, Award, Trophy } from 'lucide-react';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { FilterForm, qs } from '@/components/site/Filters';
import { SeasonSelect } from '@/components/site/SeasonSelect';
import { Page } from '@/components/site/Section';
import { Avatar } from '@/components/ui/Avatar';
import { Badge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { cached, invalidateLeague, scopes } from '@/lib/cache';
import { leaguePlayers } from '@/lib/hockey/queries';
import type { Translator } from '@/lib/i18n';
import { awardNote, awardText } from '@/lib/i18n/hockey';
import { siteT } from '@/lib/i18n/server';
import { href, listSeasons, pickSeason, type Site } from '@/lib/leagues';
import { awardHistory, ensureAwards, seasonAwards, type SeasonAward, type Winner } from '@/lib/people/awards';
import { starsOn } from '@/lib/people/star-rules';
import { intParam, siteOr404 } from '@/lib/site/params';

export async function generateMetadata({ params }: PageProps<'/[league]/awards'>): Promise<Metadata> {
  const site = await siteOr404((await params).league);
  const t = await siteT(site.league);
  return { title: t('Awards'), description: t('The {league}’s season awards: champions, scoring leaders, MVPs and more.', { league: site.league.name }) };
}

function WinnerLine({ site, w, photo, big, t }: { site: Site; w: Winner; photo: string | null; big?: boolean; t: Translator }) {
  const team = w.team;
  const teamLink = team ? href(site, `/teams/${team.slug}`) : null;
  if (!w.playerName && !w.personName && team) {
    return (
      <div className="flex items-center gap-3">
        <TeamLogo team={team} size={big ? 44 : 32} />
        <div className="min-w-0">
          <Link href={teamLink!} className="block truncate font-semibold text-slate-900 hover:text-brand hover:underline">{team.city} {team.name}</Link>
          {w.note && <p className="text-sm text-slate-500">{awardNote(t, w.note)}</p>}
        </div>
      </div>
    );
  }
  const name = w.playerName ?? w.personName ?? '';
  return (
    <div className="flex items-center gap-3">
      <Avatar name={name} photoKey={photo} size={big ? 44 : 32} />
      <div className="min-w-0">
        {w.playerId ? <Link href={href(site, `/players/${w.playerId}`)} className="block truncate font-semibold text-slate-900 hover:text-brand hover:underline">{name}</Link>
          : <p className="truncate font-semibold text-slate-900">{name}</p>}
        {team && (
          <Link href={teamLink!} className="inline-flex items-center gap-1 text-sm text-slate-500 hover:underline">
            <TeamLogo team={team} size={16} />{team.city} {team.name}
          </Link>
        )}
        {w.note && <p className="text-sm text-slate-500">{awardNote(t, w.note)}</p>}
      </div>
    </div>
  );
}

function AwardCard({ site, a, photos, historyHref, seasonName, t }: { site: Site; a: SeasonAward; photos: Map<number, string | null>; historyHref: string; seasonName: string; t: Translator }) {
  return (
    <Card className="flex flex-col p-4 sm:p-5">
      <div className="flex items-start gap-3">
        <Trophy className="mt-0.5 size-5 shrink-0 text-accent" aria-hidden />
        <div className="min-w-0 flex-1">
          <h2 className="font-display text-lg font-extrabold uppercase leading-tight tracking-wide text-slate-900">{awardText(t, a.type.name)}</h2>
          {a.type.how && <p className="mt-0.5 text-xs text-slate-500">{awardText(t, a.type.how)}</p>}
        </div>
        {a.from === 'stats' && !a.decided && a.winners.length > 0 && <Badge tone="blue">{t('Leading')}</Badge>}
      </div>
      <div className="mt-4 grid flex-1 content-start gap-3">
        {a.winners.length ? a.winners.map((w, i) => <WinnerLine key={w.id ?? i} site={site} w={w} photo={w.playerId ? photos.get(w.playerId) ?? null : null} big={a.winners.length === 1} t={t} />)
          : <p className="text-sm italic text-slate-500">{a.from === 'stats' ? t('Decided as the {season} season is played.', { season: seasonName }) : t('To be announced.')}</p>}
      </div>
      <Link href={historyHref} className="mt-4 self-start text-sm font-semibold text-brand hover:underline">{t('Every winner')}</Link>
    </Card>
  );
}

export default async function AwardsPage({ params, searchParams }: PageProps<'/[league]/awards'>) {
  const site = await siteOr404((await params).league);
  const sp = await searchParams;
  const { league } = site;
  const t = await siteT(league);
  if (await ensureAwards(league)) invalidateLeague(league.id);
  const [seasons, season, people] = await Promise.all([listSeasons(league.id), pickSeason(league.id, sp.season), leaguePlayers(league.id)]);
  const photos = new Map([...people.values()].map(p => [p.id, p.photoKey]));
  const awardId = intParam(sp.award, 0);
  const seasonParam = season && !season.isCurrent ? season.id : null;

  if (awardId) {
    const h = await cached(`people:award-history:${league.id}:${awardId}`, [scopes.league(league.id)], () => awardHistory(league, awardId));
    if (h) {
      return (
        <Page narrow>
          <Link href={href(site, `/awards${qs({ season: seasonParam })}`)} className="mb-3 inline-flex items-center gap-1 text-sm font-semibold text-brand hover:underline">
            <ArrowLeft className="size-4" aria-hidden /> {t('Every award')}
          </Link>
          <PageHeader title={awardText(t, h.type.name)} subtitle={awardText(t, h.type.how) || undefined} />
          {h.seasons.length === 0 ? (
            <Empty icon={<Award />} title={t('No winners yet')}>{t('The winners show here season by season.')}</Empty>
          ) : (
            <Card>
              <ul className="divide-y divide-slate-100">
                {h.seasons.map(({ season: s, award: a }) => (
                  <li key={s.id} className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:px-5">
                    <div className="w-40 shrink-0">
                      <Link href={href(site, `/awards${qs({ season: s.isCurrent ? null : s.id })}`)} className="font-semibold text-slate-900 hover:underline">{s.name}</Link>
                      {a.from === 'stats' && !a.decided && a.winners.length > 0 && <Badge tone="blue" className="ml-2">{t('Leading')}</Badge>}
                    </div>
                    <div className="grid min-w-0 flex-1 gap-3">
                      {a.winners.length ? a.winners.map((w, i) => <WinnerLine key={w.id ?? i} site={site} w={w} photo={w.playerId ? photos.get(w.playerId) ?? null : null} t={t} />)
                        : <p className="text-sm italic text-slate-500">{t('To be announced.')}</p>}
                    </div>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </Page>
      );
    }
  }

  const list = season ? await cached(`people:awards:${league.id}:${season.id}`, [scopes.league(league.id)], () => seasonAwards(league, season)) : [];
  return (
    <Page>
      <PageHeader
        title={t('Awards')}
        subtitle={season?.name}
        actions={(
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            {(starsOn(league, 'week') || starsOn(league, 'month')) && (
              <Link href={href(site, `/players-of-the-week${qs({ period: starsOn(league, 'week') ? null : 'month', season: seasonParam })}`)} className="text-sm font-semibold text-brand hover:underline">
                {starsOn(league, 'week') ? t('Players of the week') : t('Players of the month')}
              </Link>
            )}
            {season && seasons.length > 1 && <FilterForm action={href(site, '/awards')}><SeasonSelect seasons={seasons} value={season.id} /></FilterForm>}
          </div>
        )}
      />
      {list.length === 0 ? (
        <Empty icon={<Award />} title={season ? t('No awards this season') : t('No season yet')}>
          {season ? t('The league’s award winners show here.') : t('Awards appear here once the league has a season.')}
        </Empty>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {list.map(a => (
            <AwardCard key={a.type.id} site={site} a={a} photos={photos} seasonName={season!.name} t={t}
              historyHref={href(site, `/awards${qs({ award: a.type.id, season: seasonParam })}`)} />
          ))}
        </div>
      )}
    </Page>
  );
}

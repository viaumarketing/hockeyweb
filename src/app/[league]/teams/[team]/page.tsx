// One team's page, by its slug (or id): /teams/stallions?tab=roster
import type { Metadata } from 'next';
import { permanentRedirect } from 'next/navigation';
import { TeamPage } from '@/components/site/team/TeamPage';
import { href } from '@/lib/leagues';
import { mediaUrl } from '@/lib/storage-url';
import { siteOr404 } from '@/lib/site/params';
import { findTeam } from '@/lib/site/teams';
import { siteCanonical } from '@/lib/site/teamsite';
import Link from 'next/link';
import { Page, SectionTitle } from '@/components/site/Section';
import { Card, CardHeader } from '@/components/ui/Card';
import type { Site } from '@/lib/leagues';
import { teamDraftPicks, type TeamDraft } from '@/lib/site/draft-history';
import { teamName } from '@/lib/text';
import type { Translator } from '@/lib/i18n';
import { ordinal } from '@/lib/i18n/format';
import { siteT } from '@/lib/i18n/server';

export async function generateMetadata({ params }: PageProps<'/[league]/teams/[team]'>): Promise<Metadata> {
  const { league: seg, team: key } = await params;
  const site = await siteOr404(seg);
  const team = await findTeam(site.league.id, key);
  if (!team) return {};
  const logo = mediaUrl(team.logoKey);
  const t = await siteT(site.league);
  return {
    title: `${team.city} ${team.name}`,
    description: t('{team} of the {league}: schedule, results, roster and stats.', { team: `${team.city} ${team.name}`.trim(), league: site.league.name }),
    // on the site's main address (a league's subdomain or domain, a team site's primary address)
    alternates: { canonical: await siteCanonical(site, `/teams/${team.slug}`) },
    openGraph: logo ? { images: [logo] } : undefined,
  };
}

export default async function TeamRoute({ params, searchParams }: PageProps<'/[league]/teams/[team]'>) {
  const { league: seg, team: key } = await params;
  const site = await siteOr404(seg);
  const team = await findTeam(site.league.id, key);
  // a team found by its id (or by a differently written slug) lives at its slug's address
  if (team && key !== team.slug) {
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(await searchParams)) if (typeof v === 'string') sp.set(k, v);
    permanentRedirect(`${href(site, `/teams/${team.slug}`)}${sp.size ? `?${sp}` : ''}`);
  }
  const sp = await searchParams;
  // the team's picks in recent drafts, under the overview tab
  const tab = Array.isArray(sp.tab) ? sp.tab[0] : sp.tab;
  const drafts = team && !['roster', 'schedule', 'stats'].includes(tab ?? '') ? await teamDraftPicks(site.league.id, team.id) : [];
  return (
    <>
      <TeamPage site={site} teamKey={key} searchParams={sp} />
      {drafts.length > 0 && <TeamDraftPicks site={site} drafts={drafts} t={await siteT(site.league)} />}
    </>
  );
}

/** The team's picks in its recent drafts: who they took, where, and the picks that came in trades. */
function TeamDraftPicks({ site, drafts, t }: { site: Site; drafts: TeamDraft[]; t: Translator }) {
  const l = t.locale;
  return (
    <Page className="!pt-0">
      <section aria-labelledby="draft-picks-title">
        <SectionTitle id="draft-picks-title" title={t('Draft picks')} action={<Link href={href(site, '/draft')} className="link">{t('All drafts')}</Link>} />
        <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
          {drafts.map(dr => (
            <Card key={dr.draftId}>
              <CardHeader
                title={<Link href={href(site, `/draft/${dr.draftSlug}`)} className="hover:underline">{dr.draft}</Link>}
                subtitle={dr.status === 'complete' ? t.n(dr.picks.length, '{n} pick', '{n} picks') : t('Under way: {picks} so far', { picks: t.n(dr.picks.length, '{n} pick', '{n} picks') })}
              />
              <ol className="divide-y divide-slate-100 px-5">
                {dr.picks.map(k => (
                  <li key={k.overall} className="flex items-start gap-3 py-2.5 text-sm">
                    <span aria-hidden className="w-8 shrink-0 text-right font-display text-lg font-bold leading-tight text-slate-400">{k.overall}</span>
                    <span className="min-w-0">
                      {k.playerId
                        ? <Link href={href(site, `/players/${k.playerId}`)} className="font-medium text-slate-900 hover:underline">{k.name}</Link>
                        : <span className="font-medium text-slate-900">{k.name}</span>}
                      {k.position && <span className="text-slate-500"> · {t(`${k.position}|position`)}</span>}
                      <span className="block text-xs text-slate-500">
                        {k.from
                          ? t('Round {round}, {pick} pick ({overall} overall), from the {team}', { round: k.round, pick: ordinal(l, k.pick), overall: ordinal(l, k.overall), team: teamName(k.from) })
                          : t('Round {round}, {pick} pick ({overall} overall)', { round: k.round, pick: ordinal(l, k.pick), overall: ordinal(l, k.overall) })}
                      </span>
                    </span>
                  </li>
                ))}
              </ol>
            </Card>
          ))}
        </div>
      </section>
    </Page>
  );
}

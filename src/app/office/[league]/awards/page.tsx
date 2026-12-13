import type { Metadata } from 'next';
import { Award, BarChart3, Trash2, Trophy } from 'lucide-react';
import { SectionTabs } from '@/components/people/SectionTabs';
import { FilterForm } from '@/components/site/Filters';
import { SeasonSelect } from '@/components/site/SeasonSelect';
import { Badge } from '@/components/ui/Badge';
import { ButtonLink } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { Input, Select } from '@/components/ui/Field';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { invalidateLeague } from '@/lib/cache';
import { leagueTeams } from '@/lib/hockey/queries';
import { listSeasons, pickSeason } from '@/lib/leagues';
import { awardTypesOf, ensureAwards, seasonAwards, seasonPlayers, type SeasonAward } from '@/lib/people/awards';
import { adminOffice } from '@/lib/people/context';
import { one } from '@/lib/site/params';
import { nameWinner, removeWinner } from './actions';
import { awardTabs } from './tabs';

export const metadata: Metadata = { title: 'Awards & records' };

export default async function AwardsOfficePage({ params, searchParams }: PageProps<'/office/[league]/awards'>) {
  const o = await adminOffice((await params).league);
  const { league } = o;
  if (await ensureAwards(league)) invalidateLeague(league.id);
  const sp = await searchParams;
  const [seasons, season, teams] = await Promise.all([listSeasons(league.id), pickSeason(league.id, one(sp.season)), leagueTeams(league.id)]);
  const header = (
    <PageHeader
      title="Awards & records"
      subtitle="The league’s season awards. Awards the stats decide fill themselves in; name the winners of the others, or settle a tie."
      actions={season && seasons.length > 1 ? <FilterForm action={`${o.base}/awards`}><SeasonSelect seasons={seasons} value={season.id} /></FilterForm> : undefined}
    />
  );
  if (!season) {
    return (
      <>
        {header}
        <SectionTabs tabs={awardTabs(o.base)} active="winners" />
        <Card><Empty className="py-12" icon={<Trophy />} title="No season yet">Winners are named for a season: create one first.</Empty></Card>
      </>
    );
  }
  const types = await awardTypesOf(league.id, { retired: true });
  const [list, roster] = await Promise.all([seasonAwards(league, season, types, { all: true }), seasonPlayers(league.id, season.id)]);
  const abbr = (id: number | null) => { const t = id ? teams.get(id) : null; return t ? t.abbr || t.name : ''; };
  const playersSorted = [...roster].sort((a, b) => a.last.localeCompare(b.last) || a.first.localeCompare(b.first));
  const teamList = [...teams.values()].filter(t => t.active);
  const slug = league.slug;

  const winnerForm = (a: SeasonAward) => (
    <form action={nameWinner.bind(null, slug, a.type.id, season.id)} className="mt-2 flex flex-wrap items-center gap-2">
      {a.type.winner === 'player' && (
        <>
          <Select name="playerId" aria-label="Player" required defaultValue="" className="!h-9 min-w-0 flex-[2] basis-52">
            <option value="" disabled>Pick the player…</option>
            {playersSorted.map(p => <option key={p.id} value={p.id}>{p.last}, {p.first}{p.teamId ? ` (${abbr(p.teamId)})` : ''}</option>)}
          </Select>
          <Select name="teamId" aria-label="For the team" defaultValue="" className="!h-9 min-w-0 flex-1 basis-40">
            <option value="">Their team</option>
            {teamList.map(t => <option key={t.id} value={t.id}>{t.city} {t.name}</option>)}
          </Select>
        </>
      )}
      {a.type.winner === 'team' && (
        <Select name="teamId" aria-label="Team" required defaultValue="" className="!h-9 min-w-0 flex-[2] basis-52">
          <option value="" disabled>Pick the team…</option>
          {teamList.map(t => <option key={t.id} value={t.id}>{t.city} {t.name}</option>)}
        </Select>
      )}
      {a.type.winner === 'person' && (
        <>
          <Input name="personName" aria-label="Name" placeholder="Name" required maxLength={100} className="!h-9 min-w-0 flex-[2] basis-52" />
          <Select name="teamId" aria-label="Team" defaultValue="" className="!h-9 min-w-0 flex-1 basis-40">
            <option value="">No team</option>
            {teamList.map(t => <option key={t.id} value={t.id}>{t.city} {t.name}</option>)}
          </Select>
        </>
      )}
      <Input name="note" aria-label="Note (optional)" placeholder="Note (optional)" title="45 points, a unanimous vote…" maxLength={300} className="!h-9 min-w-0 flex-[2] basis-56" />
      <SubmitButton size="sm">Name the winner</SubmitButton>
    </form>
  );

  return (
    <>
      {header}
      <SectionTabs tabs={awardTabs(o.base)} active="winners" />
      {list.length === 0 ? (
        <Card>
          <Empty className="py-12" icon={<Award />} title="No awards" action={<ButtonLink href={`${o.base}/awards/types`} size="sm" variant="secondary">Add the league’s awards</ButtonLink>}>
            {season.isCurrent ? 'The league has no awards yet.' : `Nobody won an award in ${season.name}.`}
          </Empty>
        </Card>
      ) : (
        <Card>
          <ul className="divide-y divide-slate-100">
            {list.map(a => (
              <li key={a.type.id} className="px-4 py-4 sm:px-5">
                <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-2 font-semibold text-slate-900">
                      {a.type.name}
                      {!a.type.active && <Badge tone="neutral">Retired</Badge>}
                      {a.from === 'stats' && (
                        <Badge tone={a.decided ? 'green' : a.winners.length ? 'blue' : 'neutral'}>
                          <BarChart3 className="mr-1 size-3" aria-hidden />{a.decided ? 'Decided by the stats' : a.winners.length ? 'Leading' : 'From the stats'}
                        </Badge>
                      )}
                    </p>
                    <p className="text-sm text-slate-500">{a.type.how}</p>
                  </div>
                </div>
                {a.winners.length > 0 ? (
                  <ul className="mt-2 grid gap-1.5">
                    {a.winners.map((w, i) => (
                      <li key={w.id ?? `s${i}`} className="flex items-start gap-2 text-sm">
                        <Trophy className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden />
                        <div className="min-w-0 flex-1">
                          <p>
                            <span className="font-medium text-slate-900">{w.playerName ?? w.personName ?? (w.team ? `${w.team.city} ${w.team.name}` : '')}</span>
                            {(w.playerName || w.personName) && w.team && <span className="text-slate-500"> · {w.team.abbr || w.team.name}</span>}
                          </p>
                          {w.note && <p className="text-slate-500">{w.note}</p>}
                        </div>
                        {w.id && (
                          <form action={removeWinner.bind(null, slug, w.id)} className="shrink-0">
                            <SubmitButton size="xs" variant="ghost" icon={<Trash2 className="size-3.5" />} confirm="Remove this winner?">Remove</SubmitButton>
                          </form>
                        )}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-2 text-sm text-slate-500">{a.from === 'stats' ? 'Nobody yet.' : season.isCurrent ? 'To be announced.' : 'Nobody named.'}</p>
                )}
                <details className="mt-2">
                  <summary className="cursor-pointer text-sm font-medium text-brand hover:underline">
                    {a.from === 'stats' ? (a.winners.length > 1 ? 'Settle the tie…' : 'Name the winner yourself…') : a.winners.length ? 'Add a winner (a tie)…' : 'Name the winner…'}
                  </summary>
                  {winnerForm(a)}
                </details>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  );
}

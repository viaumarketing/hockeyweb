// A ballot in the league office: open or close it, change its settings, choose the players a listed
// ballot offers in each group, or delete it.
import { eq, sql } from 'drizzle-orm';
import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { notFound } from 'next/navigation';
import { BarChart3, ExternalLink, EyeOff, Lock, Play, Trash2, UserPlus, X } from 'lucide-react';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { Avatar } from '@/components/ui/Avatar';
import { Badge } from '@/components/ui/Badge';
import { buttonClass } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Notice } from '@/components/ui/Notice';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { db } from '@/db';
import { ballotVotes } from '@/db/schema';
import { localParts } from '@/lib/dates';
import { posName } from '@/lib/hockey/format';
import { listSeasons } from '@/lib/leagues';
import { contentOffice, idOf } from '@/lib/people/context';
import {
  ballotChoices, ballotState, ballotWhen, getBallot, groupPool, groupText, leagueDivisions, STATE_LABEL, type Candidate,
} from '@/lib/site/ballots';
import { plural } from '@/lib/text';
import { addCandidates, deleteBallot, removeCandidate, saveBallot, setBallotStatus } from '../actions';
import { BallotForm } from '../BallotForm';
import { STATE_TONE } from '../labels';

export async function generateMetadata({ params }: PageProps<'/office/[league]/voting/[id]'>): Promise<Metadata> {
  const p = await params;
  const o = await contentOffice(p.league);
  const id = idOf(p.id);
  const b = id ? await getBallot(o.league.id, id) : null;
  return { title: b?.title ?? 'Ballot' };
}

function Who({ c }: { c: Candidate }) {
  return (
    <span className="flex min-w-0 items-center gap-2.5">
      <Avatar name={c.name} photoKey={c.photoKey} size={32} />
      <span className="min-w-0">
        <span className="block truncate font-medium text-slate-900">{c.name}{c.number ? <span className="font-normal text-slate-500"> #{c.number}</span> : null}</span>
        <span className="flex items-center gap-1.5 text-xs text-slate-500">
          {c.team && <TeamLogo team={c.team} size={14} />}
          {[c.team ? c.team.abbr || c.team.name : 'Not on a roster this season', posName(c.position)].filter(Boolean).join(' · ')}
        </span>
      </span>
    </span>
  );
}

export default async function BallotPage({ params }: PageProps<'/office/[league]/voting/[id]'>) {
  const p = await params;
  const o = await contentOffice(p.league);
  const { league } = o;
  const id = idOf(p.id);
  const b = id ? await getBallot(league.id, id) : null;
  if (!b) notFound();
  const tz = league.timezone;
  const now = Date.now();
  const state = ballotState(b, now);
  const [seasons, divisions, choices, [{ cast }]] = await Promise.all([
    listSeasons(league.id), leagueDivisions(league.id), ballotChoices(league, b),
    db.select({ cast: sql<number>`count(*)::int` }).from(ballotVotes).where(eq(ballotVotes.ballotId, b.id)),
  ]);
  const pools = b.listed ? await Promise.all(b.groups.map(g => groupPool(league, b, g))) : [];
  const divisionName = (id?: number | null) => divisions.find(d => d.id === id)?.name ?? null;
  const slug = league.slug;
  const base = `${o.base}/voting`;
  const local = (d: Date | null) => (d ? localParts(d, tz) : null);
  const status = (to: string, label: string, icon: ReactNode, variant: 'primary' | 'secondary' = 'secondary', confirm?: string) => (
    <form action={setBallotStatus.bind(null, slug, b.id, to)}>
      <SubmitButton size="sm" variant={variant} icon={icon} confirm={confirm}>{label}</SubmitButton>
    </form>
  );

  return (
    <>
      <PageHeader
        title={b.title}
        crumbs={[{ href: base, label: 'Fan voting' }, { label: b.title }]}
        subtitle={<span className="flex flex-wrap items-center gap-2"><Badge tone={STATE_TONE[state]}>{STATE_LABEL[state]}</Badge>{state !== 'draft' && <span>{ballotWhen(b, tz, now)}</span>}<span>· {plural(cast, 'ballot')} cast</span></span>}
        actions={(
          <>
            {b.status !== 'open' && status('open', 'Open voting', <Play className="size-4" aria-hidden />, 'primary')}
            {b.status === 'open' && status('closed', 'Close voting', <Lock className="size-4" aria-hidden />, 'secondary', 'Close this ballot? Fans can no longer vote.')}
            {b.status !== 'draft' && status('draft', 'Back to draft', <EyeOff className="size-4" aria-hidden />, 'secondary', 'Take this ballot off the site? Its votes are kept.')}
            <Link href={`${base}/${b.id}/results`} className={buttonClass('secondary', 'sm')}><BarChart3 className="size-4" aria-hidden />Results</Link>
            {b.status !== 'draft' && <a href={`/${slug}/vote/${b.slug}`} className={buttonClass('ghost', 'sm')}><ExternalLink className="size-4" aria-hidden />On the site</a>}
          </>
        )}
      />

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Card className="min-w-0 self-start">
          <CardHeader title="Settings" />
          <CardBody>
            <BallotForm
              action={saveBallot.bind(null, slug, b.id)}
              ballot={{
                title: b.title, slug: b.slug, intro: b.intro, seasonId: b.seasonId, groups: b.groups, listed: b.listed, daily: b.daily, results: b.results,
                status: b.status, opens: local(b.opensAt), closes: local(b.closesAt),
              }}
              seasons={seasons.map(s => ({ id: s.id, name: s.name, isCurrent: s.isCurrent }))}
              divisions={divisions}
              prefix={`/${slug}/vote/`}
              locked={cast > 0}
              submit="Save the ballot"
              tzName={tz}
            />
          </CardBody>
        </Card>

        <div className="grid min-w-0 content-start gap-6">
          <Card>
            <CardHeader title={b.listed ? 'Players fans can pick' : 'Who fans can pick'}
              subtitle={b.listed ? 'Only the players you list, in each group.' : 'Every player on a roster this season who fits the group.'} />
            <ul className="divide-y divide-slate-100">
              {b.groups.map((g, i) => {
                const listed = choices.get(g.id) ?? [];
                const have = new Set(listed.map(c => c.playerId));
                const pool = (pools[i] ?? []).filter(c => !have.has(c.playerId));
                const byTeam = new Map<string, Candidate[]>();
                for (const c of pool) {
                  const k = c.team ? `${c.team.city} ${c.team.name}`.trim() : 'No team';
                  byTeam.set(k, [...(byTeam.get(k) ?? []), c]);
                }
                return (
                  <li key={g.id} id={`group-${g.id}`} className="scroll-mt-24 px-5 py-4">
                    <div className="flex items-baseline justify-between gap-3">
                      <h3 className="font-semibold text-slate-900">{g.label}</h3>
                      <span className="text-xs text-slate-500">{plural(listed.length, 'player')}</span>
                    </div>
                    <p className="text-xs text-slate-500">{groupText(g, divisionName(g.divisionId))}</p>
                    {!b.listed ? (
                      listed.length === 0 && <p className="mt-2 text-sm text-amber-800">No player fits this group yet: check its positions and division, and the season’s rosters.</p>
                    ) : (
                      <>
                        {listed.length === 0 ? (
                          <p className="mt-2 text-sm text-slate-500">No players yet: add the ones fans can pick.</p>
                        ) : (
                          <ul className="mt-2 space-y-1.5">
                            {listed.map(c => (
                              <li key={c.playerId} className="flex items-center justify-between gap-2">
                                <Who c={c} />
                                <form action={removeCandidate.bind(null, slug, b.id, g.id, c.playerId)}>
                                  <SubmitButton size="xs" variant="ghost" aria-label={`Take ${c.name} off ${g.label}`} icon={<X className="size-3.5" aria-hidden />} />
                                </form>
                              </li>
                            ))}
                          </ul>
                        )}
                        {listed.length > 0 && listed.length < g.picks && <p className="mt-2 text-xs text-amber-800">Fewer players than picks: fans will have to pick all {listed.length}.</p>}
                        <details className="mt-3">
                          <summary className="cursor-pointer text-sm font-medium text-brand hover:underline">Add players…</summary>
                          {pool.length === 0 ? (
                            <p className="mt-2 text-sm text-slate-500">Every player who fits this group is listed already.</p>
                          ) : (
                            <form action={addCandidates.bind(null, slug, b.id, g.id)} className="mt-2">
                              <div className="max-h-72 space-y-3 overflow-y-auto rounded-lg border border-slate-200 p-3">
                                {[...byTeam].map(([team, list]) => (
                                  <fieldset key={team}>
                                    <legend className="mb-1 text-xs font-semibold uppercase tracking-wider text-slate-500">{team}</legend>
                                    <div className="grid gap-1 sm:grid-cols-2">
                                      {list.map(c => (
                                        <label key={c.playerId} className="flex cursor-pointer items-center gap-2 rounded px-1 py-0.5 text-sm text-slate-700 hover:bg-slate-50">
                                          <input type="checkbox" name="playerId" value={c.playerId} className="size-4 rounded border-slate-300 accent-[var(--brand)]" />
                                          <span className="min-w-0 truncate">{c.name} <span className="text-slate-400">{c.position}</span></span>
                                        </label>
                                      ))}
                                    </div>
                                  </fieldset>
                                ))}
                              </div>
                              <SubmitButton size="sm" variant="secondary" className="mt-2" icon={<UserPlus className="size-4" aria-hidden />}>Add the ticked players</SubmitButton>
                            </form>
                          )}
                        </details>
                      </>
                    )}
                    {!b.listed && listed.length > 0 && <p className="mt-1 text-sm text-slate-600">{plural(listed.length, 'player')} fit this group.</p>}
                  </li>
                );
              })}
            </ul>
          </Card>

          {cast > 0 && b.status !== 'closed' && (
            <Notice tone="info">Fans have voted on this ballot: you can rename its groups, but not add, remove or change them.</Notice>
          )}

          <Card>
            <CardHeader title="Delete the ballot" />
            <CardBody className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-slate-600">{cast ? `Its ${plural(cast, 'ballot')} cast are deleted with it.` : 'Nobody has voted on it yet.'}</p>
              <form action={deleteBallot.bind(null, slug, b.id)}>
                <SubmitButton size="sm" variant="danger" icon={<Trash2 className="size-4" aria-hidden />} confirm={`Delete ${b.title}${cast ? ` and its ${cast} ballots` : ''}? This can’t be undone.`}>Delete the ballot</SubmitButton>
              </form>
            </CardBody>
          </Card>
        </div>
      </div>
    </>
  );
}

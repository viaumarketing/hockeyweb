import Link from 'next/link';
import { Crown, Play, Settings2, Trophy, Undo2 } from 'lucide-react';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { SeasonSelect } from '@/components/office/client';
import { Badge } from '@/components/ui/Badge';
import { ButtonLink } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { Input, Select } from '@/components/ui/Field';
import { Notice } from '@/components/ui/Notice';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { formatDay, formatTime } from '@/lib/dates';
import { leagueTeams, type TeamRow } from '@/lib/hockey/queries';
import { BEST_OF, describeFormat, firstRound } from '@/lib/hockey/playoffs';
import { listSeasons } from '@/lib/leagues';
import { officeAdmin, officeSeason } from '@/lib/office/context';
import { playoffState, previewPlan, suggestedStart, type SeriesView } from '@/lib/office/playoffs';
import { cx } from '@/lib/cx';
import { editSeriesAction, nextRoundAction, startPlayoffsAction, undoRoundAction } from './actions';

export const metadata = { title: 'Playoffs' };

function ScheduleFields({ start, time }: { start: string; time: string }) {
  return (
    <div className="flex flex-wrap items-end gap-4">
      <label className="flex cursor-pointer items-center gap-2 self-center text-sm font-medium text-slate-800">
        <input type="checkbox" name="schedule" value="1" defaultChecked className="size-4 accent-[var(--brand)]" /> Schedule the games
      </label>
      <label className="block text-sm font-medium text-slate-800">
        First games
        <Input type="date" name="startDate" defaultValue={start} className="mt-1 h-9 !w-40" />
      </label>
      <label className="block text-sm font-medium text-slate-800">
        Days apart
        <Input type="number" name="gap" min={1} max={14} defaultValue={2} className="mt-1 h-9 !w-20" />
      </label>
      <label className="block text-sm font-medium text-slate-800">
        Start time
        <Input type="time" name="time" defaultValue={time} className="mt-1 h-9 !w-32" />
      </label>
    </div>
  );
}

export default async function PlayoffsPage({ params, searchParams }: PageProps<'/office/[league]/playoffs'>) {
  const slug = (await params).league;
  const sp = await searchParams;
  const o = await officeAdmin(slug);
  const b = o.base;
  const [season, seasons] = await Promise.all([officeSeason(o, sp.season), listSeasons(o.league.id)]);
  if (!season) {
    return (
      <>
        <PageHeader title="Playoffs" />
        <Empty icon={<Trophy />} title="No season yet" action={<ButtonLink href={`${b}/seasons`}>Seasons</ButtonLink>}>The playoffs follow a season.</Empty>
      </>
    );
  }
  const [st, tm] = await Promise.all([playoffState(o.league, season), leagueTeams(o.league.id)]);
  const defaultTime = typeof o.league.settings.defaultGameTime === 'string' ? o.league.settings.defaultGameTime : '19:30';
  const start = suggestedStart(st.lastGameDate, o.league.timezone);
  const formatLink = `${b}/seasons/${season.id}#playoffs`;

  if (!st.started) {
    const overrides: Record<string, number> = {};
    for (const [k, v] of Object.entries(sp)) {
      const m = k.match(/^o_(\d{1,2})_(\d{1,2})$/);
      if (m && Number(v) > 0) overrides[`${m[1]}:${m[2]}`] = Number(v);
    }
    const { plan, standings, error } = await previewPlan(o.league, season, st.format, overrides);
    const matchups = error ? [] : firstRound(plan);
    const qualified = plan.groups.reduce((n, g) => n + g.teams.length, 0);
    return (
      <>
        <PageHeader
          title="Playoffs"
          subtitle={`${season.name}: seed the bracket from the standings, check it, then start the first round.`}
          actions={<ButtonLink href={formatLink} variant="secondary" size="sm" icon={<Settings2 className="size-4" aria-hidden />}>Playoff format</ButtonLink>}
        />
        <div className="mb-4"><SeasonSelect seasons={seasons} value={season.id} /></div>
        <p className="mb-6 rounded-xl bg-brand-soft px-4 py-3 text-sm font-medium text-brand">{describeFormat(st.format)}.</p>
        {standings.rows.length < 2 ? (
          <Empty icon={<Trophy />} title="Not enough teams in the standings">The bracket is seeded from the standings: play some games first.</Empty>
        ) : (
          <div className="space-y-6">
            <form action={`${b}/playoffs`}>
              {!season.isCurrent && <input type="hidden" name="season" value={season.id} />}
              <Card>
                <CardHeader title="Seeds" subtitle="If the season ended today. Change a seed to place another team there." />
                <CardBody className={plan.groups.length > 1 ? 'grid gap-6 md:grid-cols-2' : 'space-y-2'}>
                  {plan.groups.map((g, gi) => (
                    <fieldset key={gi} className="space-y-2">
                      {plan.groups.length > 1 && <legend className="eyebrow mb-1">{g.name || `Group ${gi + 1}`}</legend>}
                      {g.teams.map(t => (
                        <div key={t.seed} className="flex items-center gap-2">
                          <span className="w-7 shrink-0 text-right font-display text-lg font-bold tabular-nums text-slate-400">{t.seed}</span>
                          <Select name={`o_${gi}_${t.seed}`} defaultValue={t.team.id} className="h-9 min-w-0 flex-1 sm:max-w-sm" aria-label={`Seed ${t.seed}${g.name ? ` in ${g.name}` : ''}`}>
                            {standings.rows.map(r => <option key={r.team.id} value={r.team.id}>{r.team.city} {r.team.name} ({r.pts ?? 0} pts)</option>)}
                          </Select>
                          <span className="hidden w-40 shrink-0 truncate text-xs text-slate-500 lg:block">{t.how}</span>
                        </div>
                      ))}
                    </fieldset>
                  ))}
                </CardBody>
                <div className="flex flex-wrap items-center gap-3 border-t border-slate-100 px-5 py-3">
                  <SubmitButton variant="secondary" size="sm">Update the bracket</SubmitButton>
                  {Object.keys(overrides).length > 0 && <Link href={`${b}/playoffs${season.isCurrent ? '' : `?season=${season.id}`}`} className="text-sm font-medium text-slate-600 hover:underline">Back to the standings’ seeds</Link>}
                  {plan.out.length > 0 && <span className="text-xs text-slate-500">Next out: {plan.out.slice(0, 3).map(x => x.team.abbr || x.team.name).join(', ')}</span>}
                </div>
              </Card>
            </form>

            {error && <Notice tone="danger">{error}</Notice>}

            {!error && (
              <Card>
                <CardHeader title={`First round · ${plan.rounds[0]?.name ?? 'Round 1'}`} subtitle={`${qualified} teams · ${plan.totalRounds} round${plan.totalRounds === 1 ? '' : 's'}: ${plan.rounds.map(r => `${r.name} (best of ${r.bestOf})`).join(', ')}`} />
                <CardBody className="space-y-5">
                  <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    {matchups.map(m => (
                      <li key={m.slot} className="rounded-xl border border-slate-200 p-3 text-sm">
                        {m.group && <p className="eyebrow mb-1.5">{m.group}</p>}
                        <p className="flex items-center gap-2 font-semibold"><span className="w-5 text-slate-400">{m.high.seed}</span>{m.high.team.city} {m.high.team.name}</p>
                        {m.low
                          ? <p className="mt-1 flex items-center gap-2 font-semibold"><span className="w-5 text-slate-400">{m.low.seed}</span>{m.low.team.city} {m.low.team.name}</p>
                          : <p className="mt-1 pl-7 text-slate-500">Bye to the next round</p>}
                      </li>
                    ))}
                  </ul>
                  <form action={startPlayoffsAction.bind(null, slug, season.id)} className="space-y-4 border-t border-slate-100 pt-4">
                    <input type="hidden" name="overrides" value={JSON.stringify(overrides)} />
                    <ScheduleFields start={start} time={defaultTime} />
                    <p className="text-xs text-slate-500">Every game of each series is scheduled at the higher seed’s or the lower seed’s rink by the format’s home-ice pattern. Games a series doesn’t need are cancelled by themselves.</p>
                    <SubmitButton icon={<Play className="size-4" aria-hidden />} confirm={`Start the playoffs with ${matchups.length} series?`} pendingText="Starting…">Start the playoffs</SubmitButton>
                  </form>
                </CardBody>
              </Card>
            )}
          </div>
        )}
      </>
    );
  }

  const seedOf = new Map(st.teams.map(t => [t.teamId, t.seed]));
  const last = st.rounds.at(-1)!;
  const canUndo = !last.series.some(s => s.games.some(g => g.status === 'live' || g.status === 'final'));
  const champion = st.champion ? tm.get(st.champion) : null;

  return (
    <>
      <PageHeader
        title="Playoffs"
        subtitle={`${season.name} · ${describeFormat(st.format)}`}
        actions={<ButtonLink href={`${b}/games?season=${season.id}&type=playoff`} variant="secondary" size="sm">Playoff games</ButtonLink>}
      />
      <div className="mb-4"><SeasonSelect seasons={seasons} value={season.id} /></div>

      {champion && (
        <div className="mb-6 flex items-center gap-4 rounded-2xl bg-gradient-to-r from-amber-100 to-amber-50 p-5 ring-1 ring-amber-200">
          <Crown className="size-8 text-amber-600" aria-hidden />
          <TeamLogo team={champion} size={48} />
          <div>
            <p className="eyebrow text-amber-700">Champions</p>
            <p className="font-display text-2xl font-extrabold uppercase">{champion.city} {champion.name}</p>
          </div>
        </div>
      )}

      <div className="no-scrollbar -mx-4 overflow-x-auto px-4 pb-2 sm:mx-0 sm:px-0">
        <div className="flex gap-4" style={{ minWidth: `${st.rounds.length * 17}rem` }}>
          {st.rounds.map(r => (
            <section key={r.round} className="w-72 shrink-0 space-y-3" aria-label={r.name}>
              <h2 className="font-display text-lg font-bold uppercase tracking-wide text-slate-900">{r.name}</h2>
              {r.series.map(s => <SeriesCard key={s.id} s={s} tm={tm} seedOf={seedOf} base={b} edit={editSeriesAction.bind(null, slug, season.id, s.id)} />)}
            </section>
          ))}
        </div>
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        {!st.champion && (
          <Card>
            <CardHeader title="Next round" subtitle={st.roundDone ? `Every series of the ${last.name} is decided.` : `Waiting for the ${last.name} to finish.`} />
            <CardBody>
              {st.roundDone ? (
                <form action={nextRoundAction.bind(null, slug, season.id)} className="space-y-4">
                  <ScheduleFields start={start} time={defaultTime} />
                  <SubmitButton icon={<Play className="size-4" aria-hidden />} pendingText="Creating…" confirm="Create the next round from the winners?">
                    Start the {st.format.rounds[st.lastRound]?.name ?? 'next round'}
                  </SubmitButton>
                </form>
              ) : (
                <p className="text-sm text-slate-500">The next round is drawn from the winners{st.format.reseed ? ', reseeded so the best plays the worst' : ', bracket position by position'}.</p>
              )}
            </CardBody>
          </Card>
        )}
        <Card>
          <CardHeader title={`Undo the ${last.name}`} />
          <CardBody>
            {canUndo ? (
              <form action={undoRoundAction.bind(null, slug, season.id)} className="space-y-3">
                <p className="text-sm text-slate-600">
                  {st.lastRound === 1 ? 'Removes the first round, its games and the seeds: the playoffs start over.' : `Removes the ${last.name}’s series and their games.`}
                </p>
                <SubmitButton variant="secondary" icon={<Undo2 className="size-4" aria-hidden />} confirm={`Undo the ${last.name}? Its series and unplayed games are deleted.`}>Undo the {last.name}</SubmitButton>
              </form>
            ) : <p className="text-sm text-slate-500">Games of this round have been played, so it stays. Reopen them in the scoring console to change results.</p>}
          </CardBody>
        </Card>
      </div>
    </>
  );
}

function SeriesCard({ s, tm, seedOf, base, edit }: {
  s: SeriesView;
  tm: Map<number, TeamRow>;
  seedOf: Map<number, number>;
  base: string;
  edit: (fd: FormData) => Promise<void>;
}) {
  const row = (id: number | null) => {
    if (!id) return <p className="flex h-8 items-center pl-8 text-sm text-slate-400">Bye</p>;
    const t = tm.get(id);
    const won = s.winnerTeamId === id;
    return (
      <p className={cx('flex items-center gap-2 text-sm', s.winnerTeamId && !won && 'text-slate-400')}>
        <span className="w-5 text-right text-xs font-semibold tabular-nums text-slate-400">{seedOf.get(id) ?? ''}</span>
        {t && <TeamLogo team={t} size={22} />}
        <span className={cx('min-w-0 flex-1 truncate', won ? 'font-bold' : 'font-medium')}>{t ? `${t.city} ${t.name}` : 'Team'}</span>
        <span className="score w-5 text-right text-base">{s.lowTeamId ? s.wins[id] ?? 0 : ''}</span>
      </p>
    );
  };
  const played = s.games.some(g => g.status === 'final' || g.status === 'live');
  return (
    <article id={`series-${s.id}`} className="card scroll-mt-6 p-3">
      {s.groupName && <p className="eyebrow mb-1">{s.groupName}</p>}
      <div className="space-y-1">{row(s.highTeamId)}{row(s.lowTeamId)}</div>
      <p className="mt-2 flex items-center gap-1.5 text-xs font-medium text-slate-600">
        {s.winnerTeamId && <Badge tone="green">Won</Badge>}{s.status}
      </p>
      {s.games.length > 0 && (
        <ol className="mt-2 space-y-0.5 border-t border-slate-100 pt-2 text-xs">
          {s.games.map(g => (
            <li key={g.id}>
              <Link href={`${base}/games/${g.id}`} className={cx('flex gap-2 rounded px-1 py-0.5 hover:bg-slate-50', g.status === 'cancelled' && 'text-slate-400 line-through')}>
                <span className="w-7 font-semibold">{g.gameNumber}</span>
                <span className="w-20">{formatDay(g.date, 'short')}</span>
                <span className="flex-1 truncate text-slate-500">
                  {g.status === 'final' || g.status === 'live'
                    ? `${tm.get(g.awayTeamId)?.abbr} ${g.awayScore}–${g.homeScore} ${tm.get(g.homeTeamId)?.abbr}${g.status === 'live' ? ' · live' : ''}`
                    : `${formatTime(g.time)} · at ${tm.get(g.homeTeamId)?.abbr}`}
                </span>
              </Link>
            </li>
          ))}
        </ol>
      )}
      <details className="mt-2 text-xs">
        <summary className="cursor-pointer font-medium text-slate-500 hover:text-slate-800">Edit series</summary>
        <form action={edit} className="mt-2 space-y-2">
          <label className="block font-medium text-slate-700">Round name<Input name="roundName" defaultValue={s.roundName} maxLength={40} className="mt-1 h-8 text-xs" /></label>
          <div className="flex gap-2">
            <label className="block flex-1 font-medium text-slate-700">Best of
              <Select name="bestOf" defaultValue={s.bestOf} className="mt-1 h-8 text-xs">{BEST_OF.map(n => <option key={n} value={n}>{n}</option>)}</Select>
            </label>
            <label className="block flex-1 font-medium text-slate-700">Days apart<Input type="number" name="gap" min={1} max={14} defaultValue={2} className="mt-1 h-8 text-xs" /></label>
          </div>
          {s.lowTeamId && !played && (
            <label className="flex items-center gap-2 text-slate-700"><input type="checkbox" name="swap" value="1" className="accent-[var(--brand)]" /> Give the other team home ice</label>
          )}
          <SubmitButton size="xs" variant="secondary">Save series</SubmitButton>
        </form>
      </details>
    </article>
  );
}

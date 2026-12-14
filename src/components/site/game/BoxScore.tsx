// The parts of a played game's box score: goals and shots by period, the scoring and penalty
// summaries, the goalies, each team's skaters, the team totals side by side, and the three stars.
import Link from 'next/link';
import { Star } from 'lucide-react';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { lengthIn, SuspTag } from '@/components/site/Discipline';
import { Avatar } from '@/components/ui/Avatar';
import { Card, CardHeader } from '@/components/ui/Card';
import { cx } from '@/lib/cx';
import { pct, plusMinus, toi } from '@/lib/hockey/format';
import type { GameDetail, PlayerRef, TeamLite } from '@/lib/hockey/queries';
import { num, type Translator } from '@/lib/i18n';
import { statLabel, strengthText, suspensionNote } from '@/lib/i18n/hockey';
import { periodHeading, periodWord, richText } from '@/lib/site/i18n';
import { siteText } from '@/lib/site/language';

type Href = (id: number) => string;
/** The published suspension a penalty led to (event id, player id), for the SUSP tag. */
type PenaltySusp = (eventId: number, playerId: number | null) => { lengthText: string; kind: string; games: number | null } | null;
/** Someone of a team serving a suspension in the game. */
type Sitting = { id: number; playerId: number | null; staff: boolean; name: string; role: string | null; reason: string; note: string };

const playerName = (p: PlayerRef | null | undefined) => (p ? `${p.firstName} ${p.lastName}` : '');

function Who({ p, href, count, short, t }: { p: PlayerRef | null; href: Href; count?: number; short?: boolean; t: Translator }) {
  if (!p) return <span className="text-slate-500">{t('Unknown')}</span>;
  return (
    <>
      <Link href={href(p.id)} className="font-medium text-slate-900 hover:text-brand hover:underline">{short ? p.short : playerName(p)}</Link>
      {count != null && <span className="text-slate-500"> ({count})</span>}
    </>
  );
}

const STRENGTH: Record<string, string> = { PP: 'Power play', SH: 'Short-handed', EN: 'Empty net', PS: 'Penalty shot' };

/** A period's heading over its goals or penalties: "1st period", "OT" / "1re période", "Prolongation". */
function periodTitle(t: Translator, label: string): string {
  if (label.length <= 3 && !label.includes('OT')) return t('{period} period', { period: periodWord(t, label) });
  return t.locale === 'en' ? label : periodHeading(t, label);
}

function ByPeriod({ title, caption, teams, periods, cell, total, so, t }: {
  title: string;
  caption: string;
  teams: [TeamLite, number][];
  periods: { n: number; label: string }[];
  cell: (tid: number, p: number) => number;
  total: (tid: number, score: number) => number;
  so: ((tid: number, score: number) => number) | null;
  t: Translator;
}) {
  return (
    <table className="data-table">
      <caption className="sr-only">{caption}</caption>
      <thead>
        <tr>
          <th scope="col" className="sticky-col !pl-4">{title}</th>
          {periods.map(p => <th key={p.n} scope="col" className="num">{periodWord(t, p.label)}</th>)}
          {so && <th scope="col" className="num">{t('SO')}</th>}
          <th scope="col" className="num !pr-4">{t('T|total')}</th>
        </tr>
      </thead>
      <tbody>
        {teams.map(([tm, score]) => (
          <tr key={tm.id}>
            <td className="sticky-col !pl-4">
              <span className="flex items-center gap-2 font-medium text-slate-900"><TeamLogo team={tm} size={20} />{tm.abbr || tm.name}</span>
            </td>
            {periods.map(p => <td key={p.n} className="num">{cell(tm.id, p.n)}</td>)}
            {so && <td className="num">{so(tm.id, score)}</td>}
            <td className="num !pr-4 font-bold text-slate-900">{total(tm.id, score)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Goals (and shots, when kept) by period. */
export async function PeriodTable({ d, t: given }: { d: GameDetail; t?: Translator }) {
  const t = await siteText(given);
  const { game: g, home, away } = d;
  const periods = d.summaryPeriods;
  const teams: [TeamLite, number][] = [[away, g.awayScore], [home, g.homeScore]];
  const goalsIn = (tid: number, p: number) => d.scoreByPeriod[tid]?.[p] ?? 0;
  const soGoal = (tid: number, total: number) => total - periods.reduce((n, p) => n + goalsIn(tid, p.n), 0);
  const hasShots = Object.values(d.shotTotals).some(n => n > 0);
  return (
    <Card>
      <CardHeader title={t('By period')} />
      <div className="overflow-x-auto">
        <ByPeriod title={t('Goals')} caption={t('Goals by period')} teams={teams} periods={periods} cell={goalsIn} total={(_, score) => score} so={d.hasSO ? soGoal : null} t={t} />
        {hasShots && <ByPeriod title={t('Shots')} caption={t('Shots by period')} teams={teams} periods={periods} cell={(tid, p) => d.shots[tid]?.[p] ?? 0} total={tid => d.shotTotals[tid] ?? 0} so={null} t={t} />}
      </div>
    </Card>
  );
}

/** Shots, power plays and penalty minutes, side by side. */
export async function TeamCompare({ d, t: given }: { d: GameDetail; t?: Translator }) {
  const t = await siteText(given);
  const { game: g, home, away } = d;
  const rows: { label: string; a: number; h: number; text?: (n: number, tid: number) => string }[] = [];
  if (Object.values(d.shotTotals).some(n => n > 0)) rows.push({ label: t('Shots'), a: d.shotTotals[g.awayTeamId] ?? 0, h: d.shotTotals[g.homeTeamId] ?? 0 });
  rows.push({
    label: t('Power play'),
    a: d.ppGoals[g.awayTeamId] ?? 0,
    h: d.ppGoals[g.homeTeamId] ?? 0,
    text: (n, tid) => `${n}/${d.ppOpp[tid] ?? 0}`,
  });
  rows.push({ label: t('Penalty minutes'), a: d.pim[g.awayTeamId] ?? 0, h: d.pim[g.homeTeamId] ?? 0 });
  return (
    <Card>
      <CardHeader title={t('Team stats')} />
      <div className="space-y-4 p-5">
        <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wide text-slate-500">
          <span className="flex items-center gap-1.5"><TeamLogo team={away} size={18} />{away.abbr}</span>
          <span className="flex items-center gap-1.5">{home.abbr}<TeamLogo team={home} size={18} /></span>
        </div>
        {rows.map(r => {
          const total = r.a + r.h;
          const share = total ? (r.a / total) * 100 : 50;
          return (
            <div key={r.label}>
              <div className="flex items-baseline justify-between text-sm">
                <span className="font-bold tabular-nums text-slate-900">{r.text ? r.text(r.a, g.awayTeamId) : r.a}</span>
                <span className="text-xs text-slate-500">{r.label}</span>
                <span className="font-bold tabular-nums text-slate-900">{r.text ? r.text(r.h, g.homeTeamId) : r.h}</span>
              </div>
              <div className="mt-1 flex h-1.5 gap-0.5 overflow-hidden rounded-full bg-slate-100" aria-hidden>
                <span className="rounded-l-full" style={{ width: `${share}%`, backgroundColor: away.primaryColor || '#334155' }} />
                <span className="flex-1 rounded-r-full" style={{ backgroundColor: home.primaryColor || '#94a3b8' }} />
              </div>
            </div>
          );
        })}
      </div>
    </Card>
  );
}

function PeriodGroups<T extends { period: number; periodLabel: string }>({ items, periods, empty, row, t }: {
  items: T[]; periods: { n: number; label: string }[]; empty: string; row: (x: T) => React.ReactNode; t: Translator;
}) {
  return (
    <div className="divide-y divide-slate-100">
      {periods.map(p => {
        const mine = items.filter(x => x.period === p.n);
        return (
          <div key={p.n}>
            <h3 className="bg-slate-50/80 px-5 py-1.5 text-[0.6875rem] font-semibold uppercase tracking-wider text-slate-500">
              {periodTitle(t, p.label)}
            </h3>
            {mine.length ? <ul className="divide-y divide-slate-100">{mine.map(row)}</ul> : <p className="px-5 py-3 text-sm text-slate-400">{empty}</p>}
          </div>
        );
      })}
    </div>
  );
}

export async function ScoringSummary({ d, playerHref, t: given }: { d: GameDetail; playerHref: Href; t?: Translator }) {
  const t = await siteText(given);
  const { game: g } = d;
  return (
    <Card>
      <CardHeader title={t('Scoring')} />
      {d.goals.length === 0 && g.status === 'final' && !d.hasSO ? (
        <p className="p-5 text-sm text-slate-500">{t('No goals were scored.')}</p>
      ) : (
        <PeriodGroups
          t={t}
          items={d.goals}
          periods={d.summaryPeriods}
          empty={t('No scoring')}
          row={x => (
            <li key={x.id} className="flex items-start gap-3 px-5 py-3">
              <span className="w-11 shrink-0 pt-0.5 text-sm tabular-nums text-slate-500">{x.time}</span>
              <TeamLogo team={x.team} size={28} className="mt-0.5" />
              <div className="min-w-0 flex-1 text-sm">
                <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span><Who p={x.scorer} href={playerHref} count={x.counts.g} t={t} /></span>
                  {x.strength && x.strength !== 'EV' && (
                    <abbr title={STRENGTH[x.strength] ? t(STRENGTH[x.strength]) : x.strength} className="rounded bg-accent-soft px-1.5 text-[0.6875rem] font-bold text-accent no-underline">{strengthText(t, x.strength)}</abbr>
                  )}
                  {x.emptyNet && x.strength !== 'EN' && <abbr title={t('Empty net')} className="rounded bg-slate-100 px-1.5 text-[0.6875rem] font-bold text-slate-600 no-underline">{strengthText(t, 'EN')}</abbr>}
                  {x.gwg && g.status === 'final' && <abbr title={t('Game-winning goal')} className="rounded bg-emerald-50 px-1.5 text-[0.6875rem] font-bold text-emerald-700 no-underline">{t('GWG')}</abbr>}
                </p>
                <p className="mt-0.5 text-slate-500">
                  {x.a1 ? richText(t, x.a2 ? 'Assists: {a1}, {a2}' : 'Assists: {a1}', {
                    a1: <Who p={x.a1} href={playerHref} count={x.counts.a1} short t={t} />,
                    a2: x.a2 ? <Who p={x.a2} href={playerHref} count={x.counts.a2} short t={t} /> : null,
                  }) : t('Unassisted')}
                </p>
              </div>
              <span className="shrink-0 pt-0.5 text-sm font-semibold tabular-nums text-slate-700">
                {d.away.abbr} {x.awayScore}–{x.homeScore} {d.home.abbr}
              </span>
            </li>
          )}
        />
      )}
      {d.hasSO && g.soWinnerTeamId && (
        <p className="border-t border-slate-100 px-5 py-3 text-sm text-slate-600">
          {richText(t, 'Won in a shootout by the {team}.', { team: <span className="font-semibold text-slate-900">{g.soWinnerTeamId === d.home.id ? `${d.home.city} ${d.home.name}` : `${d.away.city} ${d.away.name}`}</span> })}
        </p>
      )}
    </Card>
  );
}

export async function PenaltySummary({ d, playerHref, susp, t: given }: { d: GameDetail; playerHref: Href; susp?: PenaltySusp; t?: Translator }) {
  const t = await siteText(given);
  if (!d.penalties.length) {
    return (
      <Card>
        <CardHeader title={t('Penalties')} />
        <p className="p-5 text-sm text-slate-500">{d.game.status === 'live' ? t('No penalties so far.') : t('No penalties.')}</p>
      </Card>
    );
  }
  return (
    <Card>
      <CardHeader title={t('Penalties')} subtitle={`${d.away.abbr} ${d.pim[d.away.id] ?? 0} min · ${d.home.abbr} ${d.pim[d.home.id] ?? 0} min`} />
      <PeriodGroups
        t={t}
        items={d.penalties}
        periods={d.summaryPeriods}
        empty={t('No penalties')}
        row={x => (
          <li key={x.id} className="flex items-start gap-3 px-5 py-2.5 text-sm">
            <span className="w-11 shrink-0 tabular-nums text-slate-500">{x.time}</span>
            <TeamLogo team={x.team} size={22} />
            <div className="min-w-0 flex-1">
              <p>
                {x.player ? <Who p={x.player} href={playerHref} t={t} /> : <span className="font-medium text-slate-900">{t('Bench')}</span>}
                <span className="text-slate-600"> · {t(x.infraction || 'Penalty')}{x.lengthNote ? ` (${t(x.lengthNote)})` : ''}</span>
                {(() => {
                  const s = susp?.(x.id, x.player?.id ?? null);
                  return s ? <SuspTag className="ml-1.5" title={t('Suspended: {length}', { length: lengthIn(t, s) })} t={t}>{s.kind === 'games' && s.games ? t('SUSP {n} GP', { n: s.games }) : 'SUSP'}</SuspTag> : null;
                })()}
              </p>
              {x.servedBy && <p className="text-xs text-slate-500">{richText(t, 'Served by {player}', { player: <Who p={x.servedBy} href={playerHref} short t={t} /> })}</p>}
            </div>
            <span className="shrink-0 font-semibold tabular-nums text-slate-700">{x.pim ?? 0} min</span>
          </li>
        )}
      />
    </Card>
  );
}

export async function GoalieTable({ d, playerHref, t: given }: { d: GameDetail; playerHref: Href; t?: Translator }) {
  if (!d.goalies.length) return null;
  const t = await siteText(given);
  const order = [d.away.id, d.home.id];
  const rows = [...d.goalies].sort((a, b) => order.indexOf(a.teamId) - order.indexOf(b.teamId));
  return (
    <Card>
      <CardHeader title={t('Goalies')} />
      <div className="overflow-x-auto">
        <table className="data-table">
          <caption className="sr-only">{t('Goaltending')}</caption>
          <thead>
            <tr>
              <th scope="col" className="sticky-col !pl-4">{t('Goalie')}</th>
              <th scope="col" className="num" title={t('Shots against')}>{t('SA')}</th>
              <th scope="col" className="num" title={t('Goals against')}>{t('GA')}</th>
              <th scope="col" className="num" title={t('Saves')}>{t('SV')}</th>
              <th scope="col" className="num" title={t('Save percentage')}>{t('SV%')}</th>
              <th scope="col" className="num !pr-4" title={t('Time on ice')}>{t('TOI')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(r => (
              <tr key={`${r.teamId}:${r.playerId}`}>
                <td className="sticky-col !pl-4">
                  <span className="flex items-center gap-2">
                    <TeamLogo team={r.team} size={18} />
                    {r.player ? <Link href={playerHref(r.player.id)} className="font-medium text-slate-900 hover:underline">{r.player.short}</Link> : t('Unknown')}
                    {r.decision && <span className={cx('rounded px-1 text-[0.6875rem] font-bold', r.decision === 'W' ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600')}>{t(r.decision)}</span>}
                  </span>
                </td>
                <td className="num">{r.sa}</td>
                <td className="num">{r.ga}</td>
                <td className="num">{r.sv}</td>
                <td className="num">{num(t.locale, pct(r.svPct))}</td>
                <td className="num !pr-4">{r.toiText}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

export async function Lineup({ d, team, playerHref, sitting = [], t: given }: { d: GameDetail; team: TeamLite; playerHref: Href; sitting?: Sitting[]; t?: Translator }) {
  const rows = (d.lineups[team.id] || []).filter(r => r.position !== 'G');
  const goalies = (d.lineups[team.id] || []).filter(r => r.position === 'G');
  if (!rows.length && !goalies.length) return null;
  const t = await siteText(given);
  type Row = (typeof rows)[number];
  // the league's stats that this game has numbers for, after goals, assists and points
  const cols: { key: string; label: string; title: string; text: (r: Row) => string }[] = [
    ...(d.hasPlusMinus ? [{ key: 'pm', label: '+/-', title: 'Plus/minus', text: (r: Row) => plusMinus(r.pm) }] : []),
    ...(d.hasPim ? [{ key: 'pim', label: 'PIM', title: 'Penalty minutes', text: (r: Row) => String(r.pim) }] : []),
    ...(d.hasPlayerShots ? [{ key: 'sog', label: 'SOG', title: 'Shots on goal', text: (r: Row) => (r.sog == null ? '-' : String(r.sog)) }] : []),
    ...d.counts.map(c => ({ key: c.key, label: c.label, title: c.title, text: (r: Row) => { const v = r[c.key]; return v == null ? '-' : c.pct ? num(t.locale, (v * 100).toFixed(1)) : String(v); } })),
    ...(d.hasToi ? [{ key: 'toi', label: 'TOI', title: 'Time on ice', text: (r: Row) => toi(r.toi) }] : []),
  ].map(c => ({ ...c, label: statLabel(t, c.label), title: t(c.title) }));
  const last = (i: number) => i === cols.length - 1 && '!pr-4';
  return (
    <Card>
      <CardHeader title={<span className="flex items-center gap-2"><TeamLogo team={team} size={24} />{team.city} {team.name}</span>} />
      <div className="overflow-x-auto">
        <table className="data-table">
          <caption className="sr-only">{t('{team} skaters', { team: team.name })}</caption>
          <thead>
            <tr>
              <th scope="col" className="sticky-col !pl-4"><span className="inline-block w-8">#</span>{t('Skater')}</th>
              <th scope="col">{t('Pos')}</th>
              <th scope="col" className="num">{t('G|goals')}</th>
              <th scope="col" className="num">{t('A')}</th>
              <th scope="col" className={cx('num', !cols.length && '!pr-4')}>{t('PTS')}</th>
              {cols.map((c, i) => <th key={c.key} scope="col" className={cx('num', last(i))} title={c.title}>{c.label}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map(r => (
              <tr key={r.id}>
                <td className="sticky-col !pl-4">
                  <span className="flex items-center">
                    <span className="w-8 shrink-0 tabular-nums text-slate-400">{r.number ?? ''}</span>
                    <Link href={playerHref(r.id)} className="font-medium text-slate-900 hover:text-brand hover:underline">{r.firstName} {r.lastName}</Link>
                    {r.letter && <span className="ml-1 text-xs font-bold text-accent">{r.letter}</span>}
                  </span>
                </td>
                <td>{r.position ? t(`${r.position}|position`) : r.position}</td>
                <td className="num">{r.g}</td>
                <td className="num">{r.a}</td>
                <td className={cx('num', r.pts > 0 && 'font-semibold text-slate-900', !cols.length && '!pr-4')}>{r.pts}</td>
                {cols.map((c, i) => <td key={c.key} className={cx('num', last(i))}>{c.text(r)}</td>)}
              </tr>
            ))}
            {sitting.filter(x => x.playerId).map(x => (
              <tr key={`s${x.id}`} className="[&>td]:bg-red-50/60">
                <td className="sticky-col !pl-4">
                  <span className="flex items-center gap-1.5">
                    <span className="w-8 shrink-0" />
                    <Link href={playerHref(x.playerId!)} className="font-medium text-slate-900 hover:text-brand hover:underline">{x.name}</Link>
                    <SuspTag t={t} />
                  </span>
                </td>
                <td colSpan={20} className="text-xs text-red-800">{t('Suspended')} · {suspensionNote(t, x.note)} · {t(x.reason)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {sitting.some(x => !x.playerId) && (
        <p className="border-t border-slate-100 px-5 py-2.5 text-sm text-red-800">
          <span className="font-semibold">{t('Suspended staff:')} </span>
          {sitting.filter(x => !x.playerId).map(x => `${x.role ? `${t(x.role)} ` : ''}${x.name} (${suspensionNote(t, x.note)})`).join(' · ')}
        </p>
      )}
      {goalies.length > 0 && (
        <p className="border-t border-slate-100 px-5 py-2.5 text-sm text-slate-600">
          <span className="font-semibold text-slate-800">{t('Goalies:')} </span>
          {goalies.map((r, i) => (
            <span key={r.id}>
              {i > 0 && ', '}
              {r.number && <span className="text-slate-400">#{r.number} </span>}
              <Link href={playerHref(r.id)} className="hover:underline">{r.firstName} {r.lastName}</Link>
              {r.starter && <span className="text-slate-400"> {t('(started)')}</span>}
            </span>
          ))}
        </p>
      )}
    </Card>
  );
}

export async function ThreeStars({ d, playerHref, t: given }: { d: GameDetail; playerHref: Href; t?: Translator }) {
  const stars = d.stars.map((s, i) => (s ? { ...s, n: i + 1 } : null)).filter((s): s is NonNullable<typeof s> => !!s);
  if (!stars.length) return null;
  const t = await siteText(given);
  return (
    <Card>
      <CardHeader title={t('Three stars')} />
      <ol className="divide-y divide-slate-100">
        {stars.map(s => (
          <li key={s.n} className="flex items-center gap-3 px-5 py-3">
            <span className="flex w-8 shrink-0 items-center gap-0.5 text-accent" aria-label={t('Star {n}', { n: s.n })}>
              {Array.from({ length: 4 - s.n }, (_, i) => <Star key={i} className="size-3 fill-current" aria-hidden />)}
            </span>
            <Avatar name={`${s.firstName} ${s.lastName}`} photoKey={s.photoKey} size={40} />
            <div className="min-w-0 flex-1">
              <Link href={playerHref(s.id)} className="block truncate font-semibold text-slate-900 hover:underline">{s.firstName} {s.lastName}</Link>
              <p className="flex items-center gap-1.5 text-xs text-slate-500">
                {s.team && <TeamLogo team={s.team} size={14} />}
                {s.team?.abbr}
                {s.goalie ? ` · ${t.n(s.goalie.sa - s.goalie.ga, '{n} saves on {shots} shots|one', '{n} saves on {shots} shots', { shots: s.goalie.sa })}` : s.line ? ` · ${t('{g} G, {a} A', { g: s.line.g, a: s.line.a })}` : ''}
              </p>
            </div>
          </li>
        ))}
      </ol>
    </Card>
  );
}

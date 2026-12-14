// The official game sheet, on paper: the result, goals and shots by period, the scoring and
// penalty summaries, the goalies, both lineups with the numbers worn, the shootout, the three stars,
// the officials, the notes and the signatures. Light and plain so it prints (or saves as a PDF)
// cleanly; the numbers come from the same game detail as the public game centre.
import { ArrowLeft } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { cx } from '@/lib/cx';
import { formatDay, formatStamp, formatTime } from '@/lib/dates';
import { LETTER_LABEL, pct, plusMinus } from '@/lib/hockey/format';
import type { GameDetail } from '@/lib/hockey/queries';
import { namesFor } from '@/lib/scoring/format';
import { shootoutTally } from '@/lib/scoring/reducer';
import { mmss, periodLabel } from '@/lib/scoring/time';
import type { ConsoleState, ConsoleTeam, SignSide } from '@/lib/scoring/types';
import { PrintButton } from './PrintButton';

type Ref = { number: string | null; name: string; letter?: string | null } | null | undefined;
const who = (p: Ref) => (p ? `${p.number ? `#${p.number} ` : ''}${p.name}` : '');

const GAME_TYPE: Record<string, string> = { regular: 'Regular season', playoff: 'Playoffs', exhibition: 'Exhibition' };
const SIDE_LABEL: Record<SignSide, string> = { away: 'Visiting team', home: 'Home team', referee: 'Referee' };
const STRENGTH: Record<string, string> = { PP: 'PP', SH: 'SH', EN: 'EN', PS: 'PS' };
const roleName = (r: string) => (r ? r.charAt(0).toUpperCase() + r.slice(1).replace(/_/g, ' ') : 'Official');

const th = 'px-1.5 py-1 text-left text-[10.5px] font-bold uppercase tracking-wide text-slate-500';
const thn = cx(th, 'text-right');
const td = 'px-1.5 py-1 align-top';
const tdn = cx(td, 'text-right tabular-nums');

function Section({ title, children, className }: { title: string; children: ReactNode; className?: string }) {
  return (
    <section className={cx('break-inside-avoid', className)}>
      <h2 className="mb-1.5 border-b-2 border-slate-900 pb-0.5 font-display text-base font-bold uppercase tracking-wide">{title}</h2>
      {children}
    </section>
  );
}

function Table({ head, children, className }: { head: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className="overflow-x-auto">
      <table className={cx('w-full border-collapse text-[12.5px] [&_tbody_tr]:border-t [&_tbody_tr]:border-slate-200', className)}>
        <thead><tr>{head}</tr></thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

const Empty = ({ children }: { children: ReactNode }) => <p className="py-1 text-slate-500">{children}</p>;

function Abbr({ team }: { team: ConsoleTeam }) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap font-semibold">
      <span aria-hidden className="inline-block size-2.5 rounded-sm ring-1 ring-black/10 [print-color-adjust:exact]" style={{ background: team.primaryColor }} />
      {team.abbr}
    </span>
  );
}

/** A team's faceoff percentage from its players' faceoffs won and lost. */
function teamFoPct(rows: { fow: number | null; fol: number | null }[]): string {
  const won = rows.reduce((n, r) => n + (r.fow ?? 0), 0);
  const all = won + rows.reduce((n, r) => n + (r.fol ?? 0), 0);
  return all ? ((100 * won) / all).toFixed(1) : '';
}

export function GameSheet({ state, detail, scorer }: { state: ConsoleState; detail: GameDetail; scorer: boolean }) {
  const { sheet, home, away, league, info } = state;
  const g = sheet.game;
  const names = namesFor(sheet, state.roster);
  const teamOf = (id: number) => (id === home.id ? home : away);
  const both = [away, home];
  const tz = league.timezone;
  const final = g.status === 'final';
  const reg = state.rules.regulation;
  const periods = detail.summaryPeriods;
  const so = shootoutTally(sheet);
  // the captain's letters a team sent with its lineup, once the scorekeeper used it (else the roster's)
  const sentLetter = (teamId: number, playerId: number, roster: string | null | undefined) => {
    const sub = state.submissions?.find(x => x.teamId === teamId && x.appliedAt);
    return sub ? sub.players.find(p => p.playerId === playerId)?.letter ?? null : roster;
  };
  const showSO = detail.hasSO || sheet.shootout.length > 0;
  const result = final ? `Final${g.finalType === 'OT' ? ' (OT)' : g.finalType === 'SO' ? ' (SO)' : ''}` : g.status === 'live' ? 'In progress' : g.status === 'scheduled' ? 'Not started' : roleName(g.status);
  const changes = detail.goalieChanges.filter(c => !(c.period === 1 && (c.elapsed ?? 0) === 0));
  const timeouts = sheet.events.filter(e => e.type === 'timeout').sort((a, b) => a.period - b.period || a.elapsed - b.elapsed);
  const signed = (side: SignSide) => sheet.signoffs.find(s => s.side === side);
  const referee = signed('referee');

  return (
    <main className="min-h-dvh bg-slate-200 text-slate-900 [color-scheme:light] print:bg-white">
      <div className="mx-auto max-w-[62rem] px-3 py-4 sm:px-6 sm:py-6 print:max-w-none print:p-0">
        <nav className="mb-4 flex flex-wrap items-center gap-2 print:hidden">
          {scorer && (
            <Link href={`/score/${g.id}`} className="inline-flex h-11 items-center gap-2 rounded-xl bg-white px-4 font-semibold ring-1 ring-slate-300 hover:bg-slate-50">
              <ArrowLeft className="size-5" aria-hidden /> Back to the console
            </Link>
          )}
          <span className="flex-1" />
          <PrintButton />
        </nav>

        <article className="space-y-5 rounded-2xl bg-white p-4 text-[13px] leading-snug shadow-lift ring-1 ring-slate-300 sm:p-8 print:space-y-4 print:rounded-none print:p-0 print:shadow-none print:ring-0">
          {/* who, when and where */}
          <header className="flex flex-wrap items-start justify-between gap-4 border-b-4 border-slate-900 pb-3">
            <div className="min-w-0">
              <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-slate-500">Official game sheet</p>
              <h1 className="font-display text-3xl font-extrabold uppercase leading-none">{league.name}</h1>
              <p className="mt-1 text-sm text-slate-600">
                {[info.seasonName, GAME_TYPE[g.gameType] ?? g.gameType, info.gameNumber ? `Game ${info.gameNumber}` : null].filter(Boolean).join(' · ')}
              </p>
            </div>
            {g.officialAt ? (
              <div className="rounded-lg border-2 border-emerald-700 px-3 py-1.5 text-right text-emerald-800">
                <p className="font-display text-lg font-extrabold uppercase leading-none tracking-wider">Official</p>
                <p className="text-[11px]">{referee ? `Signed by the referee, ${formatStamp(g.officialAt, tz)}` : `Made official ${formatStamp(g.officialAt, tz)}`}</p>
              </div>
            ) : (
              <div className={cx('rounded-lg border-2 px-3 py-1.5 text-right', final ? 'border-amber-600 text-amber-800' : g.status === 'live' ? 'border-red-600 text-red-700' : 'border-slate-400 text-slate-600')}>
                <p className="font-display text-lg font-extrabold uppercase leading-none tracking-wider">{final ? 'Final' : g.status === 'live' ? 'Live' : result}</p>
                <p className="text-[11px]">{final ? 'Not signed by the referee yet' : g.status === 'live' ? `In the ${periodLabel(g.period, reg)}${g.intermission ? ' intermission' : ''}` : 'Game not played yet'}</p>
              </div>
            )}
          </header>

          <dl className="grid grid-cols-2 gap-x-6 gap-y-2 sm:grid-cols-4">
            {[
              ['Date', formatDay(info.date, 'long')],
              ['Puck drop', formatTime(info.time)],
              ['Arena', info.venueName || '—'],
              ['Attendance', g.attendance != null ? g.attendance.toLocaleString('en-CA') : '—'],
            ].map(([k, v]) => (
              <div key={k}>
                <dt className="text-[10.5px] font-bold uppercase tracking-wide text-slate-500">{k}</dt>
                <dd className="font-medium">{v}</dd>
              </div>
            ))}
          </dl>

          {/* the result */}
          <section className="grid grid-cols-[1fr_auto_1fr] items-center gap-3 rounded-xl bg-slate-50 p-4 ring-1 ring-slate-200 print:bg-transparent">
            {both.map((t, i) => (
              <div key={t.id} className={cx('flex min-w-0 items-center gap-3', i === 1 && 'order-3 flex-row-reverse text-right')}>
                <TeamLogo team={t} size={52} />
                <div className="min-w-0">
                  <p className="text-[10.5px] font-bold uppercase tracking-wide text-slate-500">{i === 0 ? 'Visitors' : 'Home'}</p>
                  <p className="font-display text-xl font-bold uppercase leading-tight">{t.city} {t.name}</p>
                </div>
              </div>
            ))}
            <div className="order-2 text-center">
              <p className="score text-5xl">
                {g.awayScore}<span className="mx-2 text-slate-300">–</span>{g.homeScore}
              </p>
              <p className="mt-1 text-[11px] font-bold uppercase tracking-wider text-slate-500">{result}</p>
            </div>
          </section>

          {/* by period */}
          <div className="grid gap-5 sm:grid-cols-[1fr_1fr_auto] print:grid-cols-[1fr_1fr_auto]">
            <Section title="Goals">
              <Table head={<><th className={th}>Team</th>{periods.map(p => <th key={p.n} className={thn}>{p.label}</th>)}{showSO && <th className={thn}>SO</th>}<th className={thn}>T</th></>}>
                {both.map(t => (
                  <tr key={t.id}>
                    <td className={td}><Abbr team={t} /></td>
                    {periods.map(p => <td key={p.n} className={tdn}>{detail.scoreByPeriod[t.id]?.[p.n] ?? 0}</td>)}
                    {showSO && <td className={tdn}>{g.soWinnerTeamId ? (g.soWinnerTeamId === t.id ? 1 : 0) : '—'}</td>}
                    <td className={cx(tdn, 'font-bold')}>{t.id === home.id ? g.homeScore : g.awayScore}</td>
                  </tr>
                ))}
              </Table>
            </Section>
            <Section title="Shots on goal">
              <Table head={<><th className={th}>Team</th>{periods.map(p => <th key={p.n} className={thn}>{p.label}</th>)}<th className={thn}>T</th></>}>
                {both.map(t => (
                  <tr key={t.id}>
                    <td className={td}><Abbr team={t} /></td>
                    {periods.map(p => <td key={p.n} className={tdn}>{detail.shots[t.id]?.[p.n] ?? 0}</td>)}
                    <td className={cx(tdn, 'font-bold')}>{detail.shotTotals[t.id] ?? 0}</td>
                  </tr>
                ))}
              </Table>
            </Section>
            <Section title="Special teams">
              <Table head={<><th className={th}>Team</th><th className={thn} title="Power-play goals / chances">PP</th><th className={thn} title="Penalty minutes">PIM</th></>}>
                {both.map(t => (
                  <tr key={t.id}>
                    <td className={td}><Abbr team={t} /></td>
                    <td className={tdn}>{detail.ppGoals[t.id] ?? 0}/{detail.ppOpp[t.id] ?? 0}</td>
                    <td className={tdn}>{detail.pim[t.id] ?? 0}</td>
                  </tr>
                ))}
              </Table>
            </Section>
          </div>

          <Section title="Scoring summary">
            {detail.goals.length ? (
              <Table head={<><th className={thn}>#</th><th className={th}>Per</th><th className={thn}>Time</th><th className={th}>Team</th><th className={th}>Goal</th><th className={th}>Assists</th><th className={th}>Str</th><th className={thn}>Score</th></>}>
                {detail.goals.map((x, i) => (
                  <tr key={x.id}>
                    <td className={cx(tdn, 'text-slate-500')}>{i + 1}</td>
                    <td className={td}>{x.periodLabel}</td>
                    <td className={tdn}>{x.time}</td>
                    <td className={td}><Abbr team={teamOf(x.teamId)} /></td>
                    <td className={cx(td, 'font-semibold')}>
                      {who(x.scorer) || <span className="font-normal text-slate-500">Scorer not recorded</span>}
                      {x.counts.g ? <span className="font-normal text-slate-500"> ({x.counts.g})</span> : null}
                    </td>
                    <td className={td}>
                      {[x.a1 && `${who(x.a1)}${x.counts.a1 ? ` (${x.counts.a1})` : ''}`, x.a2 && `${who(x.a2)}${x.counts.a2 ? ` (${x.counts.a2})` : ''}`].filter(Boolean).join(', ') || <span className="text-slate-500">Unassisted</span>}
                    </td>
                    <td className={td}>
                      {[x.strength && STRENGTH[x.strength], x.emptyNet && x.strength !== 'EN' ? 'EN' : null, x.gwg ? 'GWG' : null].filter(Boolean).join(' · ')}
                    </td>
                    <td className={cx(tdn, 'whitespace-nowrap font-semibold')}>{x.awayScore}–{x.homeScore}</td>
                  </tr>
                ))}
              </Table>
            ) : <Empty>No goals.</Empty>}
          </Section>

          <Section title="Penalty summary">
            {detail.penalties.length ? (
              <Table head={<><th className={th}>Per</th><th className={thn}>Time</th><th className={th}>Team</th><th className={th}>Player</th><th className={th}>Infraction</th><th className={thn}>Min</th></>}>
                {detail.penalties.map(x => (
                  <tr key={x.id}>
                    <td className={td}>{x.periodLabel}</td>
                    <td className={tdn}>{x.time}</td>
                    <td className={td}><Abbr team={teamOf(x.teamId)} /></td>
                    <td className={td}>
                      {x.player ? who(x.player) : 'Bench'}
                      {x.servedBy ? <span className="text-slate-500"> · served by {who(x.servedBy)}</span> : null}
                    </td>
                    <td className={td}>
                      {x.infraction}
                      {x.lengthNote ? <span className="text-slate-500"> · {x.lengthNote}</span> : null}
                      {x.review ? <span className="ml-1 rounded bg-amber-100 px-1 text-[10.5px] font-bold uppercase text-amber-800">Review</span> : null}
                    </td>
                    <td className={tdn}>{x.pim ?? 0}</td>
                  </tr>
                ))}
              </Table>
            ) : <Empty>No penalties.</Empty>}
          </Section>

          <div className="grid gap-5 lg:grid-cols-[3fr_2fr] print:grid-cols-[3fr_2fr]">
            <Section title="Goalies">
              {detail.goalies.length ? (
                <Table head={<><th className={th}>Team</th><th className={th}>Goalie</th><th className={thn} title="Time in net">Time</th><th className={thn} title="Shots against">SA</th><th className={thn} title="Goals against">GA</th><th className={thn} title="Saves">SV</th><th className={thn} title="Save percentage">SV%</th><th className={th} title="Decision">Dec</th></>}>
                  {[...detail.goalies].sort((a, b) => Number(a.teamId === home.id) - Number(b.teamId === home.id)).map(x => (
                    <tr key={`${x.teamId}-${x.playerId}`}>
                      <td className={td}><Abbr team={teamOf(x.teamId)} /></td>
                      <td className={td}>{who(x.player) || names.long(x.playerId)}</td>
                      <td className={tdn}>{x.toiText}</td>
                      <td className={tdn}>{x.sa}</td>
                      <td className={tdn}>{x.ga}</td>
                      <td className={tdn}>{x.sv}</td>
                      <td className={tdn}>{x.svPct == null ? '—' : pct(x.svPct)}</td>
                      <td className={cx(td, 'font-semibold')}>{[x.decision, x.so ? 'shutout' : null].filter(Boolean).join(', ')}</td>
                    </tr>
                  ))}
                </Table>
              ) : <Empty>No goalies recorded.</Empty>}
            </Section>
            <Section title="Goalie changes and timeouts">
              {changes.length || timeouts.length ? (
                <ul className="space-y-0.5">
                  {changes.map(c => (
                    <li key={c.id} className="flex gap-2">
                      <span className="w-16 shrink-0 tabular-nums text-slate-500">{c.periodLabel} {c.time}</span>
                      <Abbr team={teamOf(c.teamId)} />
                      <span>{c.player ? `${who(c.player)} in net` : 'Goalie pulled'}</span>
                    </li>
                  ))}
                  {timeouts.map(t => (
                    <li key={t.id} className="flex gap-2">
                      <span className="w-16 shrink-0 tabular-nums text-slate-500">{periodLabel(t.period, reg)} {mmss(t.elapsed)}</span>
                      <Abbr team={teamOf(t.teamId)} />
                      <span>Timeout</span>
                    </li>
                  ))}
                </ul>
              ) : <Empty>None.</Empty>}
            </Section>
          </div>

          {/* both lineups */}
          <div className="grid gap-5 md:grid-cols-2 print:grid-cols-2">
            {both.map(t => {
              const rows = detail.lineups[t.id] ?? [];
              const sum = (k: 'g' | 'a' | 'pts' | 'pim') => rows.reduce((n, r) => n + r[k], 0);
              return (
                <Section key={t.id} title={`${t.city} ${t.name}`}>
                  {rows.length ? (
                    <Table head={<>
                      <th className={thn}>#</th><th className={th}>Player</th><th className={th}>Pos</th>
                      <th className={thn}>G</th><th className={thn}>A</th><th className={thn}>P</th>{detail.hasPim && <th className={thn}>PIM</th>}
                      {detail.hasPlusMinus && <th className={thn}>+/-</th>}
                      {detail.hasPlayerShots && <th className={thn}>SOG</th>}
                      {detail.counts.map(c => <th key={c.key} className={thn} title={c.title}>{c.label}</th>)}
                      {detail.hasToi && <th className={thn}>TOI</th>}
                    </>}>
                      {rows.map(r => {
                        const letter = sentLetter(t.id, r.id, r.letter);
                        return (
                        <tr key={r.id}>
                          <td className={cx(tdn, 'font-semibold')}>{r.number ?? ''}</td>
                          <td className={td}>
                            {r.name}
                            {letter ? <span className="ml-1 text-[11px] font-bold text-slate-500" title={LETTER_LABEL[letter] ?? letter}>({letter})</span> : null}
                            {r.position === 'G' && r.starter ? <span className="ml-1 rounded bg-slate-100 px-1 text-[10px] font-bold uppercase text-slate-600" title="Starting goalie">Start</span> : null}
                          </td>
                          <td className={cx(td, 'text-slate-500')}>{r.position}</td>
                          <td className={tdn}>{r.g || ''}</td>
                          <td className={tdn}>{r.a || ''}</td>
                          <td className={cx(tdn, 'font-semibold')}>{r.pts || ''}</td>
                          {detail.hasPim && <td className={tdn}>{r.pim || ''}</td>}
                          {detail.hasPlusMinus && <td className={tdn}>{r.pm ? plusMinus(r.pm) : ''}</td>}
                          {detail.hasPlayerShots && <td className={tdn}>{r.sog ?? ''}</td>}
                          {detail.counts.map(c => <td key={c.key} className={tdn}>{r[c.key] == null ? '' : c.pct ? (r[c.key]! * 100).toFixed(1) : r[c.key]}</td>)}
                          {detail.hasToi && <td className={tdn}>{r.toi != null ? mmss(r.toi) : ''}</td>}
                        </tr>
                        );
                      })}
                      <tr className="border-t-2! border-slate-900! font-bold">
                        <td className={td} />
                        <td className={td}>Totals ({rows.length} dressed)</td>
                        <td className={td} />
                        <td className={tdn}>{sum('g')}</td>
                        <td className={tdn}>{sum('a')}</td>
                        <td className={tdn}>{sum('pts')}</td>
                        {detail.hasPim && <td className={tdn}>{sum('pim')}</td>}
                        {detail.hasPlusMinus && <td className={td} />}
                        {detail.hasPlayerShots && <td className={tdn}>{rows.reduce((n, r) => n + (r.sog ?? 0), 0) || ''}</td>}
                        {detail.counts.map(c => <td key={c.key} className={tdn}>{c.pct ? teamFoPct(rows) : rows.reduce((n, r) => n + (r[c.key] ?? 0), 0) || ''}</td>)}
                        {detail.hasToi && <td className={td} />}
                      </tr>
                    </Table>
                  ) : <Empty>No lineup recorded.</Empty>}
                </Section>
              );
            })}
          </div>

          {showSO && (
            <Section title="Shootout">
              <Table head={<><th className={thn}>Round</th>{both.map(t => <th key={t.id} className={th}><Abbr team={t} /></th>)}</>}>
                {Array.from({ length: Math.max(0, ...sheet.shootout.map(x => x.round)) }, (_, i) => i + 1).map(round => (
                  <tr key={round}>
                    <td className={tdn}>{round}</td>
                    {both.map(t => {
                      const a = sheet.shootout.find(x => x.teamId === t.id && x.round === round);
                      return (
                        <td key={t.id} className={td}>
                          {a ? <>{names.long(a.shooterId) || 'Shooter'} <b className={a.scored ? 'text-emerald-700' : 'text-slate-500'}>{a.scored ? 'Goal' : 'No goal'}</b></> : ''}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </Table>
              <p className="mt-1">
                <span className="tabular-nums">{away.abbr} {so.away.goals} of {so.away.shots} · {home.abbr} {so.home.goals} of {so.home.shots}.</span>
                {g.soWinnerTeamId ? <b> Won by the {teamOf(g.soWinnerTeamId).city} {teamOf(g.soWinnerTeamId).name}.</b> : null}
              </p>
            </Section>
          )}

          <div className="grid gap-5 sm:grid-cols-3 print:grid-cols-3">
            <Section title="Three stars">
              {detail.stars.some(Boolean) ? (
                <ol className="space-y-0.5">
                  {detail.stars.map((s, i) => s && (
                    <li key={i} className="flex gap-2">
                      <span className="w-4 shrink-0 font-bold">{i + 1}.</span>
                      <span>{who(s)}{s.team ? <span className="text-slate-500"> · {s.team.abbr}</span> : null}</span>
                    </li>
                  ))}
                </ol>
              ) : <Empty>Not chosen.</Empty>}
            </Section>
            <Section title="Officials">
              {state.crew.length ? (
                <ul className="space-y-0.5">
                  {state.crew.map(c => (
                    <li key={c.officialId}>
                      <span className="text-slate-500">{roleName(c.role)}:</span> {c.name}{c.number ? ` (#${c.number})` : ''}
                    </li>
                  ))}
                </ul>
              ) : g.officials ? null : <Empty>Not assigned.</Empty>}
              {g.officials ? <p className={state.crew.length ? 'mt-1 text-slate-600' : undefined}>{state.crew.length ? `On the night: ${g.officials}` : g.officials}</p> : null}
            </Section>
            <Section title="Notes">
              {g.notes ? <p className="whitespace-pre-wrap">{g.notes}</p> : <Empty>None.</Empty>}
            </Section>
          </div>

          <Section title="Signatures">
            <div className="grid gap-4 sm:grid-cols-3 print:grid-cols-3">
              {(['away', 'home', 'referee'] as SignSide[]).map(side => {
                const s = signed(side);
                const t = side === 'home' ? home : side === 'away' ? away : null;
                return (
                  <div key={side} className="flex flex-col">
                    <div className="flex h-20 items-end border-b-2 border-slate-900">
                      {s?.signature ? (
                        <svg viewBox="0 0 600 200" className="h-full w-full" role="img" aria-label={`Signature of ${s.name}`}>
                          <path d={s.signature} fill="none" stroke="#0f172a" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                      ) : s ? <p className="pb-1 font-display text-xl italic">{s.name}</p> : null}
                    </div>
                    <p className="mt-1 text-[10.5px] font-bold uppercase tracking-wide text-slate-500">{SIDE_LABEL[side]}{t ? ` · ${t.abbr}` : ''}</p>
                    {s ? (
                      <p><b>{s.name}</b>{s.title ? `, ${s.title}` : ''}<br /><span className="text-slate-500">{formatStamp(s.signedAt, tz)}</span></p>
                    ) : <p className="text-slate-500">Not signed</p>}
                  </div>
                );
              })}
            </div>
          </Section>

          <footer className="flex flex-wrap justify-between gap-2 border-t border-slate-300 pt-2 text-[11px] text-slate-500">
            <span>Times are elapsed in the period. Season totals in brackets.</span>
            <span>Game {g.id} · version {g.version} · printed {formatStamp(Date.now(), tz)}</span>
          </footer>
        </article>
      </div>
    </main>
  );
}

// A final game's printable game sheet for fans and teams: the result, scoring, penalties, goalies,
// each team's players, the officials and whether the result is official. Print hides the site's
// header and footer.
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { PrintButton } from '@/components/scoring/PrintButton';
import { formatDay, formatStamp, formatTime } from '@/lib/dates';
import { gameDetail, type GameDetail, type TeamLite } from '@/lib/hockey/queries';
import { href } from '@/lib/leagues';
import { gameDiscipline } from '@/lib/site/discipline';
import { gameCrew, gameVenue } from '@/lib/site/game';
import { gameOfficial } from '@/lib/site/game-extras';
import { intParam, siteOr404 } from '@/lib/site/params';

export async function generateMetadata({ params }: PageProps<'/[league]/games/[id]/sheet'>): Promise<Metadata> {
  const { league: seg, id } = await params;
  const site = await siteOr404(seg);
  const d = await gameDetail(site.league, intParam(id, 0));
  if (!d || d.game.status !== 'final') return {};
  return { title: `Game sheet: ${d.away.abbr} ${d.game.awayScore}, ${d.home.abbr} ${d.game.homeScore} · ${formatDay(d.game.date, 'medium')}`, robots: { index: false } };
}

const th = 'border-b border-slate-300 px-2 py-1 text-left text-[11px] font-semibold uppercase tracking-wide text-slate-600';
const td = 'border-b border-slate-100 px-2 py-1';
const name = (p: { firstName: string; lastName: string } | null | undefined) => (p ? `${p.firstName} ${p.lastName}` : '');

function Roster({ d, team }: { d: GameDetail; team: TeamLite }) {
  const rows = d.lineups[team.id] || [];
  return (
    <section className="break-inside-avoid">
      <h3 className="mb-1 font-bold text-slate-900">{team.city} {team.name}</h3>
      <table className="w-full border-collapse text-[13px]">
        <thead><tr><th className={th}>#</th><th className={th}>Player</th><th className={th}>Pos</th><th className={`${th} text-right`}>G</th><th className={`${th} text-right`}>A</th><th className={`${th} text-right`}>PIM</th></tr></thead>
        <tbody>
          {rows.map(r => (
            <tr key={r.id}>
              <td className={`${td} tabular-nums`}>{r.number ?? ''}</td>
              <td className={td}>{r.firstName} {r.lastName}{r.letter ? ` (${r.letter})` : ''}{r.position === 'G' && r.starter ? ' (started)' : ''}</td>
              <td className={td}>{r.position}</td>
              <td className={`${td} text-right tabular-nums`}>{r.g || ''}</td>
              <td className={`${td} text-right tabular-nums`}>{r.a || ''}</td>
              <td className={`${td} text-right tabular-nums`}>{r.pim || ''}</td>
            </tr>
          ))}
          {!rows.length && <tr><td className={td} colSpan={6}>No lineup was kept.</td></tr>}
        </tbody>
      </table>
    </section>
  );
}

export default async function GameSheetPage({ params }: PageProps<'/[league]/games/[id]/sheet'>) {
  const { league: seg, id } = await params;
  const site = await siteOr404(seg);
  const { league } = site;
  const d = await gameDetail(league, intParam(id, 0));
  if (!d || d.game.status !== 'final') notFound();
  const g = d.game;
  const [venue, crew, official, discipline] = await Promise.all([gameVenue(g), gameCrew(g.id), gameOfficial(g), gameDiscipline(league.id, g.id)]);
  const abbr = (tid: number) => (tid === d.home.id ? d.home.abbr : d.away.abbr);
  const result = g.finalType === 'OT' ? 'Final (overtime)' : g.finalType === 'SO' ? 'Final (shootout)' : 'Final';
  return (
    <div className="mx-auto max-w-4xl px-4 py-6 text-slate-900 print:max-w-none print:p-0">
      <style>{'@media print { div:has(> main) > :not(main) { display: none !important; } @page { margin: 12mm; } }'}</style>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 print:hidden">
        <Link href={href(site, `/games/${g.id}`)} className="link text-sm">Back to the game</Link>
        <PrintButton />
      </div>
      <header className="flex flex-wrap items-start justify-between gap-4 border-b-2 border-slate-900 pb-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-widest text-slate-500">{league.name} · Game sheet</p>
          <h1 className="mt-1 text-2xl font-extrabold">{d.away.city} {d.away.name} {g.awayScore}, {d.home.city} {d.home.name} {g.homeScore}</h1>
          <p className="text-sm text-slate-600">{result} · {formatDay(g.date, 'long')}{g.time ? ` · ${formatTime(g.time)}` : ''}{venue ? ` · ${venue.name}` : ''}{g.gameType === 'playoff' ? ' · Playoffs' : ''}</p>
        </div>
        <div className={official ? 'rounded border-2 border-emerald-700 px-3 py-1.5 text-right text-emerald-800' : 'rounded border-2 border-amber-600 px-3 py-1.5 text-right text-amber-800'}>
          <p className="text-lg font-extrabold uppercase leading-none tracking-wider">{official ? 'Official' : 'Final'}</p>
          <p className="text-[11px]">{official ? `${official.byReferee ? 'Signed by the referee' : 'Approved by the office'}, ${formatStamp(official.at, league.timezone)}` : 'Not yet official'}</p>
        </div>
      </header>

      <div className="mt-4 grid gap-5">
        <section className="break-inside-avoid">
          <h2 className="mb-1 text-sm font-bold uppercase tracking-wide">Scoring</h2>
          <table className="w-full border-collapse text-[13px]">
            <thead><tr><th className={th}>Per</th><th className={th}>Time</th><th className={th}>Team</th><th className={th}>Goal</th><th className={th}>Assists</th><th className={th}>Str</th><th className={`${th} text-right`}>Score</th></tr></thead>
            <tbody>
              {d.goals.map(x => (
                <tr key={x.id}>
                  <td className={td}>{x.periodLabel}</td><td className={`${td} tabular-nums`}>{x.time}</td><td className={td}>{x.team.abbr}</td>
                  <td className={td}>{name(x.scorer) || 'Unknown'}</td>
                  <td className={td}>{[name(x.a1), name(x.a2)].filter(Boolean).join(', ') || 'Unassisted'}</td>
                  <td className={td}>{x.strength && x.strength !== 'EV' ? x.strength : ''}{x.emptyNet && x.strength !== 'EN' ? ' EN' : ''}</td>
                  <td className={`${td} text-right tabular-nums`}>{x.awayScore}–{x.homeScore}</td>
                </tr>
              ))}
              {!d.goals.length && <tr><td className={td} colSpan={7}>No goals.</td></tr>}
            </tbody>
          </table>
        </section>

        <section className="break-inside-avoid">
          <h2 className="mb-1 text-sm font-bold uppercase tracking-wide">Penalties</h2>
          <table className="w-full border-collapse text-[13px]">
            <thead><tr><th className={th}>Per</th><th className={th}>Time</th><th className={th}>Team</th><th className={th}>Player</th><th className={th}>Infraction</th><th className={`${th} text-right`}>Min</th></tr></thead>
            <tbody>
              {d.penalties.map(x => (
                <tr key={x.id}>
                  <td className={td}>{x.periodLabel}</td><td className={`${td} tabular-nums`}>{x.time}</td><td className={td}>{x.team.abbr}</td>
                  <td className={td}>{x.player ? name(x.player) : 'Bench'}{x.servedBy ? ` (served by ${name(x.servedBy)})` : ''}</td>
                  <td className={td}>{x.infraction || 'Penalty'}{x.lengthNote ? ` (${x.lengthNote})` : ''}</td>
                  <td className={`${td} text-right tabular-nums`}>{x.pim ?? 0}</td>
                </tr>
              ))}
              {!d.penalties.length && <tr><td className={td} colSpan={6}>No penalties.</td></tr>}
            </tbody>
          </table>
        </section>

        <section className="break-inside-avoid">
          <h2 className="mb-1 text-sm font-bold uppercase tracking-wide">Goalies</h2>
          <table className="w-full border-collapse text-[13px]">
            <thead><tr><th className={th}>Team</th><th className={th}>Goalie</th><th className={`${th} text-right`}>SA</th><th className={`${th} text-right`}>GA</th><th className={`${th} text-right`}>SV</th><th className={`${th} text-right`}>TOI</th><th className={th}>Dec</th></tr></thead>
            <tbody>
              {d.goalies.map(r => (
                <tr key={`${r.teamId}:${r.playerId}`}>
                  <td className={td}>{abbr(r.teamId)}</td><td className={td}>{name(r.player)}</td>
                  <td className={`${td} text-right tabular-nums`}>{r.sa}</td><td className={`${td} text-right tabular-nums`}>{r.ga}</td>
                  <td className={`${td} text-right tabular-nums`}>{r.sv}</td><td className={`${td} text-right tabular-nums`}>{r.toiText}</td><td className={td}>{r.decision ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <div className="grid gap-5 sm:grid-cols-2 print:grid-cols-2">
          <Roster d={d} team={d.away} />
          <Roster d={d} team={d.home} />
        </div>

        {discipline.serving.length > 0 && (
          <section className="break-inside-avoid text-[13px]">
            <h2 className="mb-1 text-sm font-bold uppercase tracking-wide">Suspended (served this game)</h2>
            <p>{discipline.serving.map(x => `${abbr(x.teamId)} ${x.name}${x.staff && x.role ? ` (${x.role})` : ''}: ${x.note}`).join(' · ')}</p>
          </section>
        )}

        {crew.length > 0 && (
          <section className="break-inside-avoid text-[13px]">
            <h2 className="mb-1 text-sm font-bold uppercase tracking-wide">Officials</h2>
            <p>{crew.map(c => `${c.name}${c.number ? ` #${c.number}` : ''} (${c.role})`).join(' · ')}</p>
          </section>
        )}
      </div>
    </div>
  );
}

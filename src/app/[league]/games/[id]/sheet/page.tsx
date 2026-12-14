// A final game's printable game sheet for fans and teams: the result, scoring, penalties, goalies,
// each team's players, the officials and whether the result is official. Print hides the site's
// header and footer.
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { Translator } from '@/lib/i18n';
import { siteDay, siteStamp, siteTime } from '@/lib/i18n/format';
import { periodText, statLabel, strengthText, suspensionNote } from '@/lib/i18n/hockey';
import { siteT } from '@/lib/i18n/server';
import { gameDetail, type GameDetail, type TeamLite } from '@/lib/hockey/queries';
import { href } from '@/lib/leagues';
import { gameDiscipline } from '@/lib/site/discipline';
import { gameCrew, gameVenue } from '@/lib/site/game';
import { gameOfficial } from '@/lib/site/game-extras';
import { intParam, siteOr404 } from '@/lib/site/params';
import { PrintSheet } from './PrintSheet';

export async function generateMetadata({ params }: PageProps<'/[league]/games/[id]/sheet'>): Promise<Metadata> {
  const { league: seg, id } = await params;
  const site = await siteOr404(seg);
  const d = await gameDetail(site.league, intParam(id, 0));
  if (!d || d.game.status !== 'final') return {};
  const t = await siteT(site.league);
  const title = t('Game sheet: {away} {awayScore}, {home} {homeScore} · {date}', {
    away: d.away.abbr, awayScore: d.game.awayScore, home: d.home.abbr, homeScore: d.game.homeScore, date: siteDay(t.locale, d.game.date, 'medium'),
  });
  return { title, robots: { index: false } };
}

const th = 'border-b border-slate-300 px-2 py-1 text-left text-[11px] font-semibold uppercase tracking-wide text-slate-600';
const td = 'border-b border-slate-100 px-2 py-1';
const name = (p: { firstName: string; lastName: string } | null | undefined) => (p ? `${p.firstName} ${p.lastName}` : '');

function Roster({ d, team, t }: { d: GameDetail; team: TeamLite; t: Translator }) {
  const rows = d.lineups[team.id] || [];
  return (
    <section className="break-inside-avoid">
      <h3 className="mb-1 font-bold text-slate-900">{team.city} {team.name}</h3>
      <table className="w-full border-collapse text-[13px]">
        <thead><tr><th className={th}>#</th><th className={th}>{t('Player')}</th><th className={th}>{t('Pos')}</th><th className={`${th} text-right`}>{statLabel(t, 'G')}</th><th className={`${th} text-right`}>{t('A')}</th><th className={`${th} text-right`}>{t('PIM')}</th></tr></thead>
        <tbody>
          {rows.map(r => (
            <tr key={r.id}>
              <td className={`${td} tabular-nums`}>{r.number ?? ''}</td>
              <td className={td}>{r.firstName} {r.lastName}{r.letter ? ` (${r.letter})` : ''}{r.position === 'G' && r.starter ? ` (${t('started|goalie')})` : ''}</td>
              <td className={td}>{r.position ? t(`${r.position}|position`) : ''}</td>
              <td className={`${td} text-right tabular-nums`}>{r.g || ''}</td>
              <td className={`${td} text-right tabular-nums`}>{r.a || ''}</td>
              <td className={`${td} text-right tabular-nums`}>{r.pim || ''}</td>
            </tr>
          ))}
          {!rows.length && <tr><td className={td} colSpan={6}>{t('No lineup was kept.')}</td></tr>}
        </tbody>
      </table>
    </section>
  );
}

export default async function GameSheetPage({ params }: PageProps<'/[league]/games/[id]/sheet'>) {
  const { league: seg, id } = await params;
  const site = await siteOr404(seg);
  const { league } = site;
  const t = await siteT(league);
  const l = t.locale;
  const d = await gameDetail(league, intParam(id, 0));
  if (!d || d.game.status !== 'final') notFound();
  const g = d.game;
  const [venue, crew, official, discipline] = await Promise.all([gameVenue(g), gameCrew(g.id), gameOfficial(g), gameDiscipline(league.id, g.id)]);
  const abbr = (tid: number) => (tid === d.home.id ? d.home.abbr : d.away.abbr);
  const result = t(g.finalType === 'OT' ? 'Final (overtime)' : g.finalType === 'SO' ? 'Final (shootout)' : 'Final');
  const role = (r: string) => {
    if (l === 'en') return r;
    const k = r.toLowerCase();
    return k.startsWith('ref') ? t('referee|role') : k.startsWith('lines') ? t('linesperson|role') : r;
  };
  return (
    <div className="mx-auto max-w-4xl px-4 py-6 text-slate-900 print:max-w-none print:p-0">
      <style>{'@media print { div:has(> main) > :not(main) { display: none !important; } @page { margin: 12mm; } }'}</style>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 print:hidden">
        <Link href={href(site, `/games/${g.id}`)} className="link text-sm">{t('Back to the game')}</Link>
        <PrintSheet />
      </div>
      <header className="flex flex-wrap items-start justify-between gap-4 border-b-2 border-slate-900 pb-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-widest text-slate-500">{league.name} · {t('Game sheet')}</p>
          <h1 className="mt-1 text-2xl font-extrabold">{d.away.city} {d.away.name} {g.awayScore}, {d.home.city} {d.home.name} {g.homeScore}</h1>
          <p className="text-sm text-slate-600">{result} · {siteDay(l, g.date, 'long')}{g.time ? ` · ${siteTime(l, g.time)}` : ''}{venue ? ` · ${venue.name}` : ''}{g.gameType === 'playoff' ? ` · ${t('Playoffs')}` : ''}</p>
        </div>
        <div className={official ? 'rounded border-2 border-emerald-700 px-3 py-1.5 text-right text-emerald-800' : 'rounded border-2 border-amber-600 px-3 py-1.5 text-right text-amber-800'}>
          <p className="text-lg font-extrabold uppercase leading-none tracking-wider">{official ? t('Official|game') : t('Final')}</p>
          <p className="text-[11px]">{official ? `${official.byReferee ? t('Signed by the referee') : t('Approved by the office')}, ${siteStamp(l, official.at, league.timezone)}` : t('Not yet official')}</p>
        </div>
      </header>

      <div className="mt-4 grid gap-5">
        <section className="break-inside-avoid">
          <h2 className="mb-1 text-sm font-bold uppercase tracking-wide">{t('Scoring')}</h2>
          <table className="w-full border-collapse text-[13px]">
            <thead><tr><th className={th}>{t('Per|period')}</th><th className={th}>{t('Time')}</th><th className={th}>{t('Team')}</th><th className={th}>{t('Goal')}</th><th className={th}>{t('Assists')}</th><th className={th}>{t('Str|strength')}</th><th className={`${th} text-right`}>{t('Score')}</th></tr></thead>
            <tbody>
              {d.goals.map(x => (
                <tr key={x.id}>
                  <td className={td}>{periodText(t, x.periodLabel)}</td><td className={`${td} tabular-nums`}>{x.time}</td><td className={td}>{x.team.abbr}</td>
                  <td className={td}>{name(x.scorer) || t('Unknown')}</td>
                  <td className={td}>{[name(x.a1), name(x.a2)].filter(Boolean).join(', ') || t('Unassisted')}</td>
                  <td className={td}>{x.strength && x.strength !== 'EV' ? strengthText(t, x.strength) : ''}{x.emptyNet && x.strength !== 'EN' ? ` ${strengthText(t, 'EN')}` : ''}</td>
                  <td className={`${td} text-right tabular-nums`}>{x.awayScore}–{x.homeScore}</td>
                </tr>
              ))}
              {!d.goals.length && <tr><td className={td} colSpan={7}>{t('No goals.')}</td></tr>}
            </tbody>
          </table>
        </section>

        <section className="break-inside-avoid">
          <h2 className="mb-1 text-sm font-bold uppercase tracking-wide">{t('Penalties')}</h2>
          <table className="w-full border-collapse text-[13px]">
            <thead><tr><th className={th}>{t('Per|period')}</th><th className={th}>{t('Time')}</th><th className={th}>{t('Team')}</th><th className={th}>{t('Player')}</th><th className={th}>{t('Infraction')}</th><th className={`${th} text-right`}>{t('Min|minutes')}</th></tr></thead>
            <tbody>
              {d.penalties.map(x => (
                <tr key={x.id}>
                  <td className={td}>{periodText(t, x.periodLabel)}</td><td className={`${td} tabular-nums`}>{x.time}</td><td className={td}>{x.team.abbr}</td>
                  <td className={td}>{x.player ? name(x.player) : t('Bench')}{x.servedBy ? ` (${t('served by {name}', { name: name(x.servedBy) })})` : ''}</td>
                  <td className={td}>{x.infraction ? t(x.infraction) : t('Penalty')}{x.lengthNote ? ` (${t(x.lengthNote)})` : ''}</td>
                  <td className={`${td} text-right tabular-nums`}>{x.pim ?? 0}</td>
                </tr>
              ))}
              {!d.penalties.length && <tr><td className={td} colSpan={6}>{t('No penalties.')}</td></tr>}
            </tbody>
          </table>
        </section>

        <section className="break-inside-avoid">
          <h2 className="mb-1 text-sm font-bold uppercase tracking-wide">{t('Goalies')}</h2>
          <table className="w-full border-collapse text-[13px]">
            <thead><tr><th className={th}>{t('Team')}</th><th className={th}>{t('Goalie')}</th><th className={`${th} text-right`}>{t('SA')}</th><th className={`${th} text-right`}>{t('GA')}</th><th className={`${th} text-right`}>{t('SV')}</th><th className={`${th} text-right`}>{t('TOI')}</th><th className={th}>{t('Dec|decision')}</th></tr></thead>
            <tbody>
              {d.goalies.map(r => (
                <tr key={`${r.teamId}:${r.playerId}`}>
                  <td className={td}>{abbr(r.teamId)}</td><td className={td}>{name(r.player)}</td>
                  <td className={`${td} text-right tabular-nums`}>{r.sa}</td><td className={`${td} text-right tabular-nums`}>{r.ga}</td>
                  <td className={`${td} text-right tabular-nums`}>{r.sv}</td><td className={`${td} text-right tabular-nums`}>{r.toiText}</td><td className={td}>{r.decision ? t(r.decision) : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <div className="grid gap-5 sm:grid-cols-2 print:grid-cols-2">
          <Roster d={d} team={d.away} t={t} />
          <Roster d={d} team={d.home} t={t} />
        </div>

        {discipline.serving.length > 0 && (
          <section className="break-inside-avoid text-[13px]">
            <h2 className="mb-1 text-sm font-bold uppercase tracking-wide">{t('Suspended (served this game)')}</h2>
            <p>{discipline.serving.map(x => `${abbr(x.teamId)} ${x.name}${x.staff && x.role ? ` (${x.role})` : ''}${l === 'fr' ? ' : ' : ': '}${suspensionNote(t, x.note)}`).join(' · ')}</p>
          </section>
        )}

        {crew.length > 0 && (
          <section className="break-inside-avoid text-[13px]">
            <h2 className="mb-1 text-sm font-bold uppercase tracking-wide">{t('Officials')}</h2>
            <p>{crew.map(c => `${c.name}${c.number ? ` #${c.number}` : ''} (${role(c.role)})`).join(' · ')}</p>
          </section>
        )}
      </div>
    </div>
  );
}

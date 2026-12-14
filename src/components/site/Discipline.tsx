// The public marks of a suspension: the SUSP tag next to a name, the state badge, and the banner on
// a suspended player's page (games served as dots, the next game missed, the date back). In the
// visitor's language: suspensions are written in English by src/lib/people/suspensions.ts (the
// office reads the same), so the words are put together again here from the suspension's numbers.
import Link from 'next/link';
import { ShieldAlert } from 'lucide-react';
import { TeamLogo, type LogoTeam } from '@/components/hockey/TeamLogo';
import { Badge, type Tone } from '@/components/ui/Badge';
import { cx } from '@/lib/cx';
import type { Translator } from '@/lib/i18n';
import { suspensionNote } from '@/lib/i18n/hockey';
import { STATE_LABEL, type SuspensionState } from '@/lib/people/suspensions';
import type { GameBrief, GameDiscipline, ShownSuspension } from '@/lib/site/discipline';
import { dayText, richText } from '@/lib/site/i18n';
import { siteText } from '@/lib/site/language';

export const STATE_TONE: Record<SuspensionState, Tone> = { active: 'red', upcoming: 'amber', served: 'green', lifted: 'blue', rescinded: 'neutral', pending: 'purple' };

/** A suspension's length: "3 games", "Through Jan 4, 2027", "Indefinite" / "3 matchs", "Jusqu’au 4 janv. 2027", "Indéterminée". */
export function lengthIn(t: Translator, s: { kind: string; games: number | null; lengthText: string }): string {
  if (s.kind === 'games') return t.n(Math.max(0, s.games || 0), '{n} game|count', '{n} games|count');
  return suspensionNote(t, s.lengthText);
}

/** The small red SUSP tag. */
export async function SuspTag({ title, className, children = 'SUSP', t: given }: { title?: string; className?: string; children?: React.ReactNode; t?: Translator }) {
  const t = await siteText(given);
  return (
    <abbr title={title ?? t('Suspended')} className={cx('inline-flex items-center rounded bg-red-50 px-1.5 text-[0.6875rem] font-bold leading-5 text-red-700 no-underline ring-1 ring-inset ring-red-200', className)}>
      {children}
    </abbr>
  );
}

export async function StateBadge({ state, t: given }: { state: SuspensionState; t?: Translator }) {
  const t = await siteText(given);
  return <Badge tone={STATE_TONE[state]}>{t(`${STATE_LABEL[state]}|suspension`)}</Badge>;
}

/** Games served as a row of dots (at most 20). */
export function ServedDots({ served, games }: { served: number; games: number }) {
  return (
    <span className="flex flex-wrap gap-1" aria-hidden>
      {Array.from({ length: Math.min(games, 20) }, (_, i) => (
        <i key={i} className={cx('block size-2.5 rounded-full ring-1 ring-inset', i < served ? 'bg-red-600 ring-red-600' : 'bg-white ring-red-300')} />
      ))}
    </span>
  );
}

/** The banner at the top of a suspended player's page. */
export async function SuspensionBanner({ s, gameHref, vs, suspensionsHref, t: given }: {
  s: ShownSuspension;
  gameHref: (id: number) => string;
  /** "vs ABC" / "@ ABC" for a game and the player's team */
  vs: (g: GameBrief, teamId: number) => string;
  suspensionsHref: string;
  t?: Translator;
}) {
  const t = await siteText(given);
  const upcoming = s.state === 'upcoming';
  return (
    <div role="status" className={cx('mb-6 flex flex-wrap items-center gap-4 rounded-card border px-5 py-4',
      upcoming ? 'border-amber-200 bg-amber-50 text-amber-950' : 'border-red-200 bg-red-50 text-red-950')}>
      <ShieldAlert className={cx('size-6 shrink-0', upcoming ? 'text-amber-600' : 'text-red-600')} aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="font-semibold">
          {upcoming ? t('Suspension begins {date}', { date: dayText(t, s.startDate, 'medium') }) : t('Suspended')} · {t(s.infraction)}
        </p>
        <p className="mt-0.5 text-sm opacity-90">
          {lengthIn(t, s)}
          {s.incident && <> · {richText(t, 'Incident: {game}', { game: <Link className="underline" href={gameHref(s.incident.id)}>{dayText(t, s.incident.date, 'medium')} {vs(s.incident, s.teamId)}</Link> })}</>}
          {s.nextGame && <> · {richText(t, 'Not eligible {game}', { game: <Link className="underline" href={gameHref(s.nextGame.id)}>{dayText(t, s.nextGame.date, 'medium')} {vs(s.nextGame, s.servingTeamId)}</Link> })}</>}
          {' · '}<Link className="underline" href={suspensionsHref}>{t('League suspensions')}</Link>
        </p>
      </div>
      <div className="shrink-0 text-sm font-medium">
        {s.kind === 'games' && s.games ? (
          <div className="grid gap-1.5">
            <span>{t.n(s.games, '{served} of {n} game served', '{served} of {n} games served', { served: s.served })}</span>
            <ServedDots served={s.served} games={s.games} />
          </div>
        ) : s.eligibleDate ? t('Eligible {date}', { date: dayText(t, s.eligibleDate, 'medium') }) : t('Until the league lifts it')}
      </div>
    </div>
  );
}

/** A player's published suspensions, newest first. */
export async function DisciplineTable({ list, teamLabel, gameHref, vs, suspensionsHref, t: given }: {
  list: ShownSuspension[];
  teamLabel: (id: number) => React.ReactNode;
  gameHref: (id: number) => string;
  vs: (g: GameBrief, teamId: number) => string;
  suspensionsHref: string;
  t?: Translator;
}) {
  const t = await siteText(given);
  return (
    <section className="card" id="discipline" aria-labelledby="discipline-title">
      <header className="flex items-center justify-between gap-3 border-b border-slate-100 px-5 py-3.5">
        <h2 id="discipline-title" className="font-display text-lg font-bold uppercase tracking-wide text-slate-900">{t('Discipline')}</h2>
        <Link href={suspensionsHref} className="text-sm font-medium text-brand hover:underline">{t('League suspensions')}</Link>
      </header>
      <div className="overflow-x-auto">
        <table className="data-table">
          <caption className="sr-only">{t('Suspensions')}</caption>
          <thead>
            <tr>
              <th scope="col" className="!pl-5">{t('Date')}</th>
              <th scope="col">{t('Team')}</th>
              <th scope="col">{t('Reason')}</th>
              <th scope="col">{t('Incident')}</th>
              <th scope="col">{t('Length')}</th>
              <th scope="col" className="!pr-5">{t('Status')}</th>
            </tr>
          </thead>
          <tbody>
            {list.map(s => (
              <tr key={s.id}>
                <td className="!pl-5 text-slate-600">{dayText(t, s.startDate, 'medium')}</td>
                <td>{teamLabel(s.teamId)}</td>
                <td className="!whitespace-normal">{t(s.infraction)}</td>
                <td>{s.incident ? <Link href={gameHref(s.incident.id)} className="hover:text-brand hover:underline">{vs(s.incident, s.teamId)}</Link> : <span className="text-slate-400">—</span>}</td>
                <td>{lengthIn(t, s)}</td>
                <td className="!pr-5">
                  <StateBadge state={s.state} t={t} />
                  {s.current && s.kind === 'games' && <span className="ml-1.5 text-xs text-slate-500">{s.served}/{s.games}</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** The game page's box: who sat out on a suspension, and the suspensions that came out of the game. */
export async function GameSuspensionsCard({ d, teams, final, playerHref, suspensionsHref, t: given }: {
  d: GameDiscipline;
  teams: Map<number, LogoTeam>;
  final: boolean;
  playerHref: (id: number) => string;
  suspensionsHref: string;
  t?: Translator;
}) {
  if (!d.serving.length && !d.fromGame.length) return null;
  const t = await siteText(given);
  const logo = (id: number) => { const tm = teams.get(id); return tm ? <TeamLogo team={tm} size={22} className="mt-0.5" /> : null; };
  const name = (pid: number | null, text: string) => (pid ? <Link href={playerHref(pid)} className="font-medium text-slate-900 hover:text-brand hover:underline">{text}</Link> : <span className="font-medium text-slate-900">{text}</span>);
  return (
    <section className="card" id="suspensions" aria-labelledby="game-susp-title">
      <header className="border-b border-slate-100 px-5 py-3.5">
        <h2 id="game-susp-title" className="font-display text-lg font-bold uppercase tracking-wide text-slate-900">{t('Suspensions')}</h2>
      </header>
      {d.serving.length > 0 && (
        <>
          <p className="bg-slate-50/80 px-5 py-1.5 text-[0.6875rem] font-semibold uppercase tracking-wider text-slate-500">{final ? t('Served a suspension this game') : t('Not eligible for this game')}</p>
          <ul className="divide-y divide-slate-100">
            {d.serving.map(x => (
              <li key={x.id} className="flex items-start gap-3 px-5 py-2.5 text-sm">
                {logo(x.teamId)}
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-1.5">{name(x.playerId, x.name)} <SuspTag t={t} /></span>
                  <span className="block text-xs text-slate-500">{x.staff ? `${x.role ? t(x.role) : t('Team staff')} · ` : ''}{t(x.reason)}</span>
                </span>
                <span className="shrink-0 text-xs font-medium text-slate-600">{suspensionNote(t, x.note)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {d.fromGame.length > 0 && (
        <>
          <p className="bg-slate-50/80 px-5 py-1.5 text-[0.6875rem] font-semibold uppercase tracking-wider text-slate-500">{t('Handed out for this game')}</p>
          <ul className="divide-y divide-slate-100">
            {d.fromGame.map(s => (
              <li key={s.id} className="flex items-start gap-3 px-5 py-2.5 text-sm">
                {logo(s.teamId)}
                <span className="min-w-0 flex-1">
                  {name(s.playerId, s.who)}
                  <span className="block text-xs text-slate-500">{t(s.infraction)} · {lengthIn(t, s)}</span>
                </span>
                <StateBadge state={s.state} t={t} />
              </li>
            ))}
          </ul>
        </>
      )}
      <p className="border-t border-slate-100 px-5 py-2.5 text-sm"><Link href={suspensionsHref} className="link">{t('League suspensions')}</Link></p>
    </section>
  );
}

// The draft board, for the league site and the draft room: who is on the clock (with the pick
// clock), who is up next, the last picks, and every pick by round or by team. In the league site's
// language (`t`); the draft room is in English.
import Link from 'next/link';
import { ListOrdered } from 'lucide-react';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { Badge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { cx } from '@/lib/cx';
import type { Board, BoardPick } from '@/lib/draft/read';
import { translator, type Translator } from '@/lib/i18n';
import { ordinal } from '@/lib/i18n/format';
import { teamName } from '@/lib/text';
import { DraftClock } from './client';

export type PlayerHref = (playerId: number) => string | null;

/** Changes whenever the pick on the clock or its clock changes (the clock starts over from the server's time). */
export const clockStamp = (b: Board) =>
  `${b.current?.id ?? ''}:${b.draft.status}:${b.draft.clockStartedAt?.getTime() ?? ''}:${b.draft.pausedRemaining ?? ''}:${b.current?.teamId ?? ''}`;

const shortTeam = (t: BoardPick['team']) => (t ? t.abbr || t.name : '?');
const EN = translator('en');

function Who({ k, playerHref }: { k: BoardPick; playerHref?: PlayerHref }) {
  const to = k.playerId && playerHref ? playerHref(k.playerId) : null;
  const detail = [k.position, k.currentTeam].filter(Boolean).join(' · ');
  return (
    <>
      <p className="truncate text-sm font-semibold text-slate-900">
        {to ? <Link href={to} className="hover:text-brand hover:underline">{k.playerName}</Link> : k.playerName}
      </p>
      {detail && <p className="truncate text-xs text-slate-500">{detail}</p>}
    </>
  );
}

/** The team on the clock (or first up), the clock, and the next teams. */
export function ClockPanel({ board, mine = false, t = EN }: { board: Board; mine?: boolean; t?: Translator }) {
  const d = board.draft;
  const k = board.current;
  if (d.status === 'complete') {
    return (
      <Card className="flex items-center gap-3 p-5">
        <Badge tone="green">{t('Final')}</Badge>
        <p className="text-sm font-medium text-slate-700">{t.n(board.totals.made, 'The draft is complete. {n} player was drafted.', 'The draft is complete. {n} players were drafted.')}</p>
      </Card>
    );
  }
  if (!k) {
    return (
      <Card>
        <Empty className="py-10" icon={<ListOrdered />} title={t('Coming up')}>{t('The draft order will appear here.')}</Empty>
      </Card>
    );
  }
  const running = d.status === 'live' || d.status === 'paused';
  return (
    <Card className={cx('p-5', mine && d.status === 'live' && 'ring-2 ring-amber-400')}>
      <div className="flex flex-wrap items-center gap-5">
        <div className="flex min-w-0 flex-1 items-center gap-4">
          {k.team && <TeamLogo team={k.team} size={64} />}
          <div className="min-w-0">
            <p className="eyebrow">{running ? (mine ? t('You’re on the clock') : t('On the clock')) : t('First up')}</p>
            <p className="truncate font-display text-2xl font-bold text-slate-900">{teamName(k.team)}</p>
            <p className="text-sm text-slate-500">
              {t('Round {round}, pick {pick}', { round: k.round, pick: k.pick })} · {t('{nth} overall', { nth: ordinal(t.locale, k.overall) })}{k.from ? ` · ${t('from the {team}|draft', { team: teamName(k.from) })}` : ''}
            </p>
          </div>
        </div>
        {running && board.secondsLeft != null && <DraftClock key={clockStamp(board)} seconds={board.secondsLeft} running={d.status === 'live'} size="lg" />}
        {d.status === 'paused' && board.secondsLeft == null && <Badge tone="amber">{t('Paused')}</Badge>}
      </div>
      {board.upcoming.length > 0 && (
        <div className="mt-4 border-t border-slate-100 pt-3">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{t('Up next')}</p>
          <ol className="flex flex-wrap gap-2">
            {board.upcoming.slice(0, 6).map(u => (
              <li key={u.id} className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 py-1 pl-1 pr-3 text-sm text-slate-700">
                {u.team && <TeamLogo team={u.team} size={22} />}
                <span className="font-medium">{shortTeam(u.team)}</span>
                <span className="tabular-nums text-slate-500">#{u.overall}</span>
              </li>
            ))}
          </ol>
        </div>
      )}
    </Card>
  );
}

/** The last picks, newest first. */
export function RecentPicks({ board, playerHref, t = EN }: { board: Board; playerHref?: PlayerHref; t?: Translator }) {
  if (!board.recent.length) return null;
  return (
    <Card>
      <h2 className="border-b border-slate-100 px-4 py-2.5 font-display text-sm font-bold uppercase tracking-wide text-slate-700">{t('The pick is in')}</h2>
      <ol className="divide-y divide-slate-100">
        {board.recent.map(k => (
          <li key={k.id} className="flex items-center gap-3 px-4 py-2.5">
            <span className="w-8 shrink-0 text-right font-display text-lg font-bold tabular-nums text-slate-400">{k.overall}</span>
            {k.team && <TeamLogo team={k.team} size={28} />}
            <div className="min-w-0 flex-1">
              {k.skipped ? <p className="text-sm text-slate-500">{t('{team} passed', { team: teamName(k.team) })}</p> : <Who k={k} playerHref={playerHref} />}
            </div>
            <span className="shrink-0 text-xs text-slate-500">{shortTeam(k.team)}</span>
          </li>
        ))}
      </ol>
    </Card>
  );
}

function PickResult({ k, current, playerHref, t }: { k: BoardPick; current: boolean; playerHref?: PlayerHref; t: Translator }) {
  if (k.playerName) return <Who k={k} playerHref={playerHref} />;
  if (k.skipped) return <Badge>{t('Passed|draft')}</Badge>;
  if (current) return <Badge tone="amber">{t('On the clock|pick')}</Badge>;
  return <span className="text-sm text-slate-400">–</span>;
}

/** Every pick, round by round or team by team. */
export function DraftBoard({ board, view, playerHref, t = EN }: { board: Board; view: 'round' | 'team'; playerHref?: PlayerHref; t?: Translator }) {
  if (!board.picks.length) {
    return (
      <Card>
        <Empty className="py-10" icon={<ListOrdered />} title={t('No picks yet')}>{t('The draft order will appear here.')}</Empty>
      </Card>
    );
  }
  const live = board.draft.status === 'live' || board.draft.status === 'paused';
  const isCurrent = (k: BoardPick) => live && board.current?.id === k.id;
  if (view === 'team') {
    return (
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {board.byTeam.map(({ team, picks }) => (
          <Card key={team.id}>
            <h3 className="flex items-center gap-2 border-b border-slate-100 px-4 py-2.5">
              <TeamLogo team={team} size={28} />
              <span className="truncate text-sm font-bold text-slate-900">{teamName(team)}</span>
              <span className="ml-auto shrink-0 text-xs text-slate-500">{t.n(picks.length, '{n} pick', '{n} picks')}</span>
            </h3>
            {picks.length === 0 ? <p className="px-4 py-3 text-sm text-slate-500">{t('No picks.')}</p> : (
              <ol className="divide-y divide-slate-100">
                {picks.map(k => (
                  <li key={k.id} className={cx('flex items-center gap-3 px-4 py-2', isCurrent(k) && 'bg-amber-50')}>
                    <div className="w-20 shrink-0 text-xs text-slate-500">
                      <p className="font-semibold text-slate-700">{t('Round {n}', { n: k.round })}</p>
                      <p>#{k.overall}{k.from ? ` · ${shortTeam(k.from)}` : ''}</p>
                    </div>
                    <div className="min-w-0 flex-1"><PickResult k={k} current={isCurrent(k)} playerHref={playerHref} t={t} /></div>
                  </li>
                ))}
              </ol>
            )}
          </Card>
        ))}
      </div>
    );
  }
  return (
    <div className="space-y-5">
      {board.rounds.map(r => (
        <Card key={r.round}>
          <h3 className="border-b border-slate-100 px-4 py-2.5 font-display text-sm font-bold uppercase tracking-wide text-slate-700">{t('Round {n}', { n: r.round })}</h3>
          <ol className="divide-y divide-slate-100">
            {r.picks.map(k => (
              <li key={k.id} className={cx('flex items-center gap-3 px-4 py-2.5', isCurrent(k) && 'bg-amber-50')}>
                <span className="w-8 shrink-0 text-right font-display text-lg font-bold tabular-nums text-slate-400">{k.overall}</span>
                {k.team && <TeamLogo team={k.team} size={28} />}
                <div className="w-28 min-w-0 shrink-0 sm:w-48">
                  <p className="truncate text-sm font-medium text-slate-800"><span className="sm:hidden">{shortTeam(k.team)}</span><span className="hidden sm:inline">{teamName(k.team)}</span></p>
                  {k.from && <p className="truncate text-xs text-slate-500">{t('From {team}|draft', { team: shortTeam(k.from) })}</p>}
                </div>
                <div className="min-w-0 flex-1"><PickResult k={k} current={isCurrent(k)} playerHref={playerHref} t={t} /></div>
              </li>
            ))}
          </ol>
        </Card>
      ))}
    </div>
  );
}

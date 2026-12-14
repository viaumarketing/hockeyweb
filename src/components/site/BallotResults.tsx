// A ballot's results on the league site (when the ballot shows them): each group's players by votes,
// with their share of the ballots cast as text and a thin bar.
import Link from 'next/link';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { Avatar } from '@/components/ui/Avatar';
import { Card, CardHeader } from '@/components/ui/Card';
import type { BallotGroup } from '@/db/schema/types';
import { shareText, type Candidate, type Tallied } from '@/lib/site/ballots';
import { plural } from '@/lib/text';

const SHOWN = 10;

export function BallotResults({ groups, ranked, who, ballots, closed, playerHref }: {
  groups: BallotGroup[];
  ranked: Map<string, Tallied[]>;
  who: (id: number) => Candidate | null;
  ballots: number;
  closed: boolean;
  playerHref: (id: number) => string;
}) {
  return (
    <section aria-labelledby="results-title">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="results-title" className="font-display text-2xl font-extrabold uppercase leading-none text-slate-900">{closed ? 'Results' : 'Results so far'}</h2>
        <p className="text-sm text-slate-500">{plural(ballots, 'ballot')} cast. Shares are of the ballots cast.</p>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        {groups.map(g => {
          const rows = ranked.get(g.id) ?? [];
          return (
            <Card key={g.id} className="min-w-0">
              <CardHeader title={g.label} subtitle={closed ? `The ${g.picks === 1 ? 'winner is' : `top ${g.picks} are`} marked.` : `Fans pick ${g.picks}.`} />
              {rows.length === 0 ? <p className="px-5 py-4 text-sm text-slate-500">No votes yet.</p> : (
                <ol className="divide-y divide-slate-100">
                  {rows.slice(0, SHOWN).map((r, i) => {
                    const c = who(r.playerId);
                    const top = closed && i < g.picks;
                    return (
                      <li key={r.playerId} className="flex items-center gap-3 px-5 py-2.5">
                        <span className="w-5 shrink-0 text-right text-sm tabular-nums text-slate-500">{r.rank}</span>
                        <Avatar name={c?.name ?? 'Player'} photoKey={c?.photoKey} size={32} />
                        <div className="min-w-0 flex-1">
                          <p className="flex items-baseline justify-between gap-2 text-sm">
                            <span className="min-w-0 truncate">
                              {c ? <Link href={playerHref(r.playerId)} className="font-semibold text-slate-900 hover:underline">{c.name}</Link> : <span className="font-semibold text-slate-900">A player</span>}
                              {top && <span className="ml-1.5 rounded bg-brand-soft px-1.5 py-0.5 text-[0.6875rem] font-semibold uppercase tracking-wide text-brand">{g.picks === 1 ? 'Winner' : 'Top ' + g.picks}</span>}
                            </span>
                            <span className="shrink-0 tabular-nums"><span className="font-semibold text-slate-900">{shareText(r.share)}</span><span className="text-slate-500"> · {plural(r.votes, 'vote')}</span></span>
                          </p>
                          <div className="mt-1 flex items-center gap-2">
                            {c?.team && <span className="flex shrink-0 items-center gap-1 text-xs text-slate-500"><TeamLogo team={c.team} size={14} />{c.team.abbr || c.team.name}</span>}
                            <span aria-hidden className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-100"><span className="block h-full rounded-full bg-brand" style={{ width: `${Math.max(2, r.share * 100)}%` }} /></span>
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ol>
              )}
              {rows.length > SHOWN && <p className="border-t border-slate-100 px-5 py-2.5 text-xs text-slate-500">And {plural(rows.length - SHOWN, 'other player')} with fewer votes.</p>}
            </Card>
          );
        })}
      </div>
    </section>
  );
}

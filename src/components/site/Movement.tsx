// A player's movement on the player page: rights on published lists, then draft selections, trades
// and roster moves, newest first.
import Link from 'next/link';
import { ArrowLeftRight } from 'lucide-react';
import { Badge, type Tone } from '@/components/ui/Badge';
import { formatDay } from '@/lib/dates';
import type { TeamRow } from '@/lib/hockey/queries';
import { MOVEMENT_LABEL, type MovementKind, type PlayerMovement } from '@/lib/site/movement';

const TONE: Record<MovementKind, Tone> = { draft: 'accent', trade: 'purple', release: 'neutral', move: 'blue', roster: 'green' };

export function MovementCard({ m, teams, listHref, teamHref, transactionsHref }: {
  m: PlayerMovement;
  teams: Map<number, TeamRow>;
  listHref: (slug: string) => string;
  teamHref: (slug: string) => string;
  transactionsHref: (seasonId: number | null) => string;
}) {
  if (!m.items.length && !m.rights.length) return null;
  return (
    <section className="card" aria-labelledby="movement-title">
      <header className="flex items-center gap-2 border-b border-slate-100 px-5 py-3.5">
        <ArrowLeftRight className="size-4 text-slate-400" aria-hidden />
        <h2 id="movement-title" className="font-display text-lg font-bold uppercase tracking-wide text-slate-900">Draft, trades &amp; rights</h2>
      </header>
      <ul className="divide-y divide-slate-100 px-5 text-sm">
        {m.rights.map(r => {
          const t = teams.get(r.teamId);
          return (
            <li key={`r${r.listId}`} className="flex items-start gap-2 py-2.5">
              <Badge tone="amber">Rights</Badge>
              <span className="min-w-0 text-slate-700">
                On the {t ? <Link href={teamHref(t.slug)} className="font-medium text-slate-900 hover:underline">{t.city} {t.name}</Link> : 'team'}{' '}
                <Link href={listHref(r.listSlug)} className="link">{r.listName}</Link>
              </span>
            </li>
          );
        })}
        {m.items.map(x => (
          <li key={x.key} className="flex items-start gap-2 py-2.5">
            <Badge tone={TONE[x.kind]}>{MOVEMENT_LABEL[x.kind]}</Badge>
            <span className="min-w-0 flex-1 text-slate-700">
              {x.kind === 'draft' ? x.text : <Link href={transactionsHref(x.seasonId)} className="hover:text-brand hover:underline">{x.text}</Link>}
              {x.sub && <span className="text-slate-500"> · {x.sub}</span>}
            </span>
            {x.date && <span className="shrink-0 text-xs text-slate-500">{formatDay(x.date, 'medium')}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}

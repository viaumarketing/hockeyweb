// A player's movement on the player page: rights on published lists, then draft selections, trades
// and roster moves, newest first.
import Link from 'next/link';
import { ArrowLeftRight } from 'lucide-react';
import { Badge, type Tone } from '@/components/ui/Badge';
import type { TeamRow } from '@/lib/hockey/queries';
import type { Translator } from '@/lib/i18n';
import { dayText, richText } from '@/lib/site/i18n';
import { siteText } from '@/lib/site/language';
import { MOVEMENT_LABEL, type MovementItem, type MovementKind, type PlayerMovement } from '@/lib/site/movement';

const TONE: Record<MovementKind, Tone> = { draft: 'accent', trade: 'purple', release: 'neutral', move: 'blue', roster: 'green' };

/** An item's sentence in the page's language, the teams named as the page knows them. */
function sentence(t: Translator, x: MovementItem, teams: Map<number, TeamRow>): string {
  if (!x.say) return x.text;
  const name = (id: number | null) => { const tm = id == null ? undefined : teams.get(id); return tm ? `${tm.city} ${tm.name}`.trim() : t('a team since deleted'); };
  return t(x.say.text, { ...x.say.vars, ...Object.fromEntries(Object.entries(x.say.teams).map(([k, id]) => [k, name(id)])) });
}

export async function MovementCard({ m, teams, listHref, teamHref, transactionsHref, t: given }: {
  m: PlayerMovement;
  teams: Map<number, TeamRow>;
  listHref: (slug: string) => string;
  teamHref: (slug: string) => string;
  transactionsHref: (seasonId: number | null) => string;
  t?: Translator;
}) {
  if (!m.items.length && !m.rights.length) return null;
  const t = await siteText(given);
  return (
    <section className="card" aria-labelledby="movement-title">
      <header className="flex items-center gap-2 border-b border-slate-100 px-5 py-3.5">
        <ArrowLeftRight className="size-4 text-slate-400" aria-hidden />
        <h2 id="movement-title" className="font-display text-lg font-bold uppercase tracking-wide text-slate-900">{t('Draft, trades & rights')}</h2>
      </header>
      <ul className="divide-y divide-slate-100 px-5 text-sm">
        {m.rights.map(r => {
          const tm = teams.get(r.teamId);
          return (
            <li key={`r${r.listId}`} className="flex items-start gap-2 py-2.5">
              <Badge tone="amber">{t('Rights')}</Badge>
              <span className="min-w-0 text-slate-700">
                {richText(t, 'On the {team} {list}', {
                  team: tm ? <Link href={teamHref(tm.slug)} className="font-medium text-slate-900 hover:underline">{tm.city} {tm.name}</Link> : t('team'),
                  list: <Link href={listHref(r.listSlug)} className="link">{r.listName}</Link>,
                })}
              </span>
            </li>
          );
        })}
        {m.items.map(x => (
          <li key={x.key} className="flex items-start gap-2 py-2.5">
            <Badge tone={TONE[x.kind]}>{t(MOVEMENT_LABEL[x.kind])}</Badge>
            <span className="min-w-0 flex-1 text-slate-700">
              {x.kind === 'draft' ? sentence(t, x, teams) : <Link href={transactionsHref(x.seasonId)} className="hover:text-brand hover:underline">{sentence(t, x, teams)}</Link>}
              {x.sub && <span className="text-slate-500"> · {x.sub}</span>}
            </span>
            {x.date && <span className="shrink-0 text-xs text-slate-500">{dayText(t, x.date, 'medium')}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}

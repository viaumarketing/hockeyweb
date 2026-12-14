// Career milestones and big nights as a list: on a game page (with the time in the game), a player's
// page and the record book (with the date and a link to the game).
import Link from 'next/link';
import { Flame, Medal } from 'lucide-react';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import type { Translator } from '@/lib/i18n';
import { dayText, periodWord } from '@/lib/site/i18n';
import { siteText } from '@/lib/site/language';
import type { ShownMilestone } from '@/lib/site/milestones';

// the French words of a milestone (src/lib/hockey/milestones.ts milestoneLabel has the English)
const FR_NOUN: Record<string, { one: string; first: string }> = {
  goals: { one: 'but', first: 'Premier' }, assists: { one: 'passe', first: 'Première' }, points: { one: 'point', first: 'Premier' },
  gp: { one: 'match', first: 'Premier' }, wins: { one: 'victoire', first: 'Première' }, shutouts: { one: 'blanchissage', first: 'Premier' },
};

/** "Hat trick", "50th career point" / "Tour du chapeau", "50e point en carrière". */
function labelIn(t: Translator, m: ShownMilestone): string {
  if (t.locale !== 'fr') return m.label;
  if (m.kind === 'night') return m.stat === 'goals' && m.n === 3 ? 'Tour du chapeau' : `Match de ${m.n} ${m.stat === 'goals' ? 'buts' : 'points'}`;
  const w = FR_NOUN[m.stat];
  if (!w) return m.label;
  const where = m.type === 'playoff' ? 'en séries' : 'en carrière';
  return m.n === 1 ? `${w.first} ${w.one} ${where}` : `${m.n}e ${w.one} ${where}`;
}

/** "2nd 12:34" in the page's language. */
const timeIn = (t: Translator, time: string) => {
  const [p, ...rest] = time.split(' ');
  return rest.length ? `${periodWord(t, p)} ${rest.join(' ')}` : time;
};

export async function MilestoneList({ items, playerHref, gameHref, showPlayer = true, showGame = false, t: given }: {
  items: ShownMilestone[];
  playerHref: (id: number) => string;
  gameHref: (id: number) => string;
  showPlayer?: boolean;
  /** the date and a link to the game, instead of the time in the game */
  showGame?: boolean;
  t?: Translator;
}) {
  const t = await siteText(given);
  return (
    <ul className="divide-y divide-slate-100">
      {items.map(m => (
        <li key={`${m.gameId}:${m.playerId}:${m.kind}:${m.stat}:${m.n}`} className="flex items-start gap-3 px-5 py-2.5 text-sm">
          {m.kind === 'night' ? <Flame className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden /> : <Medal className="mt-0.5 size-4 shrink-0 text-brand" aria-hidden />}
          <span className="min-w-0 flex-1">
            <span className="block font-semibold text-slate-900">{labelIn(t, m)}</span>
            {showPlayer && (
              <span className="flex items-center gap-1.5 text-slate-600">
                {m.team && <TeamLogo team={m.team} size={16} />}
                <Link href={playerHref(m.playerId)} className="hover:text-brand hover:underline">{m.player.name}</Link>
              </span>
            )}
          </span>
          <span className="shrink-0 text-xs text-slate-500">
            {showGame ? <Link href={gameHref(m.gameId)} className="hover:underline">{dayText(t, m.date, 'medium')}</Link> : timeIn(t, m.time)}
          </span>
        </li>
      ))}
    </ul>
  );
}

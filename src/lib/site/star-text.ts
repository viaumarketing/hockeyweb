// How a player of the week (or month) reads in the site's language: the pick's title, its numbers,
// the period's name. English is exactly src/lib/people/star-rules.ts; French follows Quebec usage
// ("Attaquant de la semaine", "4 B, 3 A, 7 PTS", "7 au 13 déc. 2026"). Pure: safe anywhere.
import type { StarLine } from '@/db/schema/types';
import { addDays } from '@/lib/dates';
import { num, type Translator } from '@/lib/i18n';
import { starPeriodName } from '@/lib/i18n/format';
import { statLabel } from '@/lib/i18n/hockey';
import { isGoalieLine, PERIOD_TITLE, periodName, SLOT_LABEL, slotTitle, starShort, starStats, type StarPeriod, type StarSlot } from '@/lib/people/star-rules';

/** "Players of the week" / "Joueurs de la semaine". */
export const starsTitle = (t: Translator, period: StarPeriod) => t(PERIOD_TITLE[period]);

/** "Forward" / "Attaquant". */
export const slotLabel = (t: Translator, slot: StarSlot) => t(SLOT_LABEL[slot]);

/** "Forward of the week" / "Attaquant de la semaine". */
export const starTitle = (t: Translator, slot: StarSlot, period: StarPeriod) => t(slotTitle(slot, period));

/** The numbers a pick's card shows, labels (as the stats columns name them) and values in this language. */
export function starStatsIn(t: Translator, line: StarLine): { k: string; v: string }[] {
  return starStats(line).map(s => ({ k: statLabel(t, s.k), v: num(t.locale, s.v) }));
}

/** A few words for a small space: '4 G, 3 A, 7 PTS' / '4 B, 3 A, 7 PTS'. */
export function starShortIn(t: Translator, line: StarLine): string {
  if (t.locale !== 'fr') return starShort(line);
  if (isGoalieLine(line)) {
    const pct = line.svPct == null ? '–' : line.svPct >= 1 ? '1,000' : num('fr', line.svPct.toFixed(3).replace(/^0/, ''));
    return `${line.w ?? 0}-${line.l ?? 0}-${line.otl ?? 0}, ${t('SV%')} ${pct}${line.so ? `, ${line.so} ${t('SO|shutouts')}` : ''}`;
  }
  return `${line.g ?? 0} ${t('G|goals')}, ${line.a ?? 0} ${t('A')}, ${line.pts ?? 0} ${t('PTS')}`;
}

/** 'Dec 7–13, 2026', 'December 2026' / '7 au 13 déc. 2026', 'décembre 2026' (as src/lib/i18n/format.ts writes them on the league's pages). */
export function periodNameIn(t: Translator, period: StarPeriod, start: string, end?: string): string {
  if (t.locale !== 'fr') return periodName(period, start, end);
  return starPeriodName('fr', period, start, end ?? (period === 'week' ? addDays(start, 6) : undefined));
}

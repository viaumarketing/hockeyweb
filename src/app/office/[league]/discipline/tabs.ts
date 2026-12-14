import type { SectionTab } from '@/components/people/SectionTabs';

/** counts: penalties to review, open reports, automatic suspensions waiting for the office (pending) */
export const disciplineTabs = (base: string, counts: { review?: number; reports?: number; pending?: number } = {}): SectionTab[] => [
  { key: 'overview', href: `${base}/discipline`, label: 'Overview', count: counts.review || undefined },
  { key: 'suspensions', href: `${base}/discipline/suspensions`, label: 'All suspensions', count: counts.pending || undefined },
  { key: 'reports', href: `${base}/discipline/reports`, label: 'Incident reports', count: counts.reports || undefined },
  { key: 'rules', href: `${base}/discipline/rules`, label: 'Automatic suspensions' },
];

export const gameLabel = (g: { date: string; homeTeamId: number; awayTeamId: number }, abbr: (id: number) => string, day: (d: string) => string) =>
  `${abbr(g.awayTeamId)} at ${abbr(g.homeTeamId)}, ${day(g.date)}`;

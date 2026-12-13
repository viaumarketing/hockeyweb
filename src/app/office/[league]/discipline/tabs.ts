import type { SectionTab } from '@/components/people/SectionTabs';

export const disciplineTabs = (base: string, counts: { review?: number; reports?: number } = {}): SectionTab[] => [
  { key: 'overview', href: `${base}/discipline`, label: 'Overview', count: counts.review || undefined },
  { key: 'suspensions', href: `${base}/discipline/suspensions`, label: 'All suspensions' },
  { key: 'reports', href: `${base}/discipline/reports`, label: 'Incident reports', count: counts.reports || undefined },
];

export const gameLabel = (g: { date: string; homeTeamId: number; awayTeamId: number }, abbr: (id: number) => string, day: (d: string) => string) =>
  `${abbr(g.awayTeamId)} at ${abbr(g.homeTeamId)}, ${day(g.date)}`;

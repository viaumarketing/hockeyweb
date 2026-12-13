import type { SectionTab } from '@/components/people/SectionTabs';

export const movementTabs = (base: string, counts: { trades?: number; waivers?: number } = {}): SectionTab[] => [
  { key: 'overview', href: `${base}/movement`, label: 'Overview' },
  { key: 'trades', href: `${base}/movement/trades`, label: 'Trades', count: counts.trades || undefined },
  { key: 'waivers', href: `${base}/movement/waivers`, label: 'Waivers', count: counts.waivers || undefined },
  { key: 'lists', href: `${base}/movement/lists`, label: 'Player lists' },
];

import type { SectionTab } from '@/components/people/SectionTabs';

export const awardTabs = (base: string): SectionTab[] => [
  { key: 'winners', href: `${base}/awards`, label: 'Winners' },
  { key: 'stars', href: `${base}/awards/stars`, label: 'Players of the week' },
  { key: 'types', href: `${base}/awards/types`, label: 'The awards' },
];

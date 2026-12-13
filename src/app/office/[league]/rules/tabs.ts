import type { SectionTab } from '@/components/people/SectionTabs';

export const rulesTabs = (base: string): SectionTab[] => [
  { key: 'rules', href: `${base}/rules`, label: 'Points & standings' },
  { key: 'penalties', href: `${base}/rules/penalties`, label: 'Penalties' },
  { key: 'stats', href: `${base}/rules/stats`, label: 'Player stats' },
];

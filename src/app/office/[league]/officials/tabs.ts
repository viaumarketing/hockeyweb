import type { SectionTab } from '@/components/people/SectionTabs';

/** The officials section's tabs. Pay is the league admins' only. */
export const officialsTabs = (base: string, isAdmin: boolean): SectionTab[] => [
  { key: 'list', href: `${base}/officials`, label: 'Officials' },
  { key: 'assign', href: `${base}/officials/assign`, label: 'Assign crews' },
  { key: 'availability', href: `${base}/officials/availability`, label: 'Availability' },
  ...(isAdmin ? [{ key: 'pay', href: `${base}/officials/pay`, label: 'Pay' }] : []),
];

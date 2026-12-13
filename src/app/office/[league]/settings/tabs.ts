import type { SectionTab } from '@/components/people/SectionTabs';

export const settingsTabs = (base: string): SectionTab[] => [
  { key: 'profile', href: `${base}/settings`, label: 'Profile & visibility' },
  { key: 'branding', href: `${base}/settings/branding`, label: 'Logo & colours' },
  { key: 'domains', href: `${base}/settings/domains`, label: 'Domains' },
  { key: 'security', href: `${base}/settings/security`, label: 'Sign-in & data' },
];

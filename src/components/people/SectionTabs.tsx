// The tabs across the top of an office section (Settings: Profile · Branding · Domains).
import { TabLinks } from '@/components/ui/Tabs';

export interface SectionTab {
  key: string;
  href: string;
  label: string;
  count?: number;
}

export function SectionTabs({ tabs, active }: { tabs: SectionTab[]; active: string }) {
  return <TabLinks className="mb-6" items={tabs.map(t => ({ href: t.href, label: t.label, count: t.count, active: t.key === active }))} />;
}

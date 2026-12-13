// The schedule builder's tabs: generate a season, the teams' home dates, import a spreadsheet.
import { TabLinks } from '@/components/ui/Tabs';

export function ScheduleTabs({ base, seasonId, active }: { base: string; seasonId: number | null; active: 'generate' | 'home-dates' | 'import' }) {
  const q = seasonId ? `?season=${seasonId}` : '';
  return (
    <TabLinks
      className="mb-6"
      items={[
        { href: `${base}/schedule${q}`, label: 'Generate', active: active === 'generate' },
        { href: `${base}/schedule/home-dates${q}`, label: 'Home dates', active: active === 'home-dates' },
        { href: `${base}/schedule/import${q}`, label: 'Import a spreadsheet', active: active === 'import' },
      ]}
    />
  );
}

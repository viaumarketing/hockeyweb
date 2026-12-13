// Time zones for the profile form: every zone the runtime knows, grouped by region.
const ALL: string[] = (() => {
  try {
    return Intl.supportedValuesOf('timeZone');
  } catch {
    return ['America/St_Johns', 'America/Halifax', 'America/Toronto', 'America/Winnipeg', 'America/Regina', 'America/Edmonton', 'America/Vancouver', 'UTC'];
  }
})();
const SET = new Set(ALL);

export const isTimeZone = (tz: string) => SET.has(tz) || tz === 'UTC';

/** Canada and the US first (most leagues), then the rest by region. */
export function timeZoneGroups(): { label: string; zones: { value: string; label: string }[] }[] {
  const label = (z: string) => z.split('/').slice(1).join(' / ').replace(/_/g, ' ') || z;
  const common = ['America/St_Johns', 'America/Halifax', 'America/Toronto', 'America/Winnipeg', 'America/Regina', 'America/Edmonton', 'America/Vancouver',
    'America/New_York', 'America/Chicago', 'America/Denver', 'America/Phoenix', 'America/Los_Angeles', 'America/Anchorage'].filter(z => SET.has(z));
  const groups = new Map<string, { value: string; label: string }[]>();
  for (const z of ALL) {
    const region = z.includes('/') ? z.split('/')[0] : 'Other';
    if (!groups.has(region)) groups.set(region, []);
    groups.get(region)!.push({ value: z, label: label(z) });
  }
  return [
    { label: 'North America', zones: common.map(z => ({ value: z, label: label(z) })) },
    ...[...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([region, zones]) => ({ label: region, zones })),
  ];
}

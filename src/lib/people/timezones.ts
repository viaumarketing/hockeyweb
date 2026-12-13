// Time zones for the league settings: the common ones first, then every zone the server knows.
export const COMMON_ZONES: [string, string][] = [
  ['America/St_Johns', 'Newfoundland'],
  ['America/Halifax', 'Atlantic (Halifax)'],
  ['America/Moncton', 'Atlantic (Moncton)'],
  ['America/Toronto', 'Eastern (Toronto)'],
  ['America/New_York', 'Eastern (New York)'],
  ['America/Winnipeg', 'Central (Winnipeg)'],
  ['America/Chicago', 'Central (Chicago)'],
  ['America/Regina', 'Saskatchewan (no daylight saving)'],
  ['America/Edmonton', 'Mountain (Edmonton)'],
  ['America/Denver', 'Mountain (Denver)'],
  ['America/Phoenix', 'Arizona (no daylight saving)'],
  ['America/Vancouver', 'Pacific (Vancouver)'],
  ['America/Los_Angeles', 'Pacific (Los Angeles)'],
  ['America/Anchorage', 'Alaska'],
  ['America/Whitehorse', 'Yukon'],
  ['Pacific/Honolulu', 'Hawaii'],
  ['Europe/London', 'United Kingdom'],
  ['Europe/Stockholm', 'Central Europe (Stockholm)'],
  ['Europe/Helsinki', 'Eastern Europe (Helsinki)'],
];

export function allZones(): string[] {
  try {
    return Intl.supportedValuesOf('timeZone');
  } catch {
    return COMMON_ZONES.map(([z]) => z);
  }
}

export function isZone(tz: string): boolean {
  if (!tz || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** "Eastern (Toronto)" for a common zone, "Europe/Berlin" → "Europe/Berlin" for the rest. */
export function zoneLabel(tz: string): string {
  return COMMON_ZONES.find(([z]) => z === tz)?.[1] ?? tz.replace(/_/g, ' ');
}

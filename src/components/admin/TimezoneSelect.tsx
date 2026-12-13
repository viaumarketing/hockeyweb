// Time zones leagues play in, by the names people use.
import { Select } from '@/components/ui/Field';

export const ZONES: [string, string][] = [
  ['America/St_Johns', 'Newfoundland'],
  ['America/Halifax', 'Atlantic'],
  ['America/Moncton', 'Atlantic (New Brunswick)'],
  ['America/Toronto', 'Eastern'],
  ['America/Winnipeg', 'Central'],
  ['America/Regina', 'Saskatchewan'],
  ['America/Edmonton', 'Mountain'],
  ['America/Vancouver', 'Pacific'],
  ['America/Whitehorse', 'Yukon'],
  ['America/New_York', 'Eastern (US)'],
  ['America/Detroit', 'Eastern (Michigan)'],
  ['America/Chicago', 'Central (US)'],
  ['America/Denver', 'Mountain (US)'],
  ['America/Phoenix', 'Arizona'],
  ['America/Los_Angeles', 'Pacific (US)'],
  ['America/Anchorage', 'Alaska'],
  ['Pacific/Honolulu', 'Hawaii'],
  ['Europe/London', 'United Kingdom'],
  ['Europe/Stockholm', 'Central Europe'],
  ['Europe/Helsinki', 'Eastern Europe'],
];

export function TimezoneSelect({ name, id, defaultValue }: { name: string; id?: string; defaultValue: string }) {
  const known = ZONES.some(([z]) => z === defaultValue);
  return (
    <Select id={id ?? name} name={name} defaultValue={defaultValue}>
      {!known && <option value={defaultValue}>{defaultValue.replace(/_/g, ' ')}</option>}
      {ZONES.map(([z, label]) => <option key={z} value={z}>{label} · {z.split('/')[1].replace(/_/g, ' ')}</option>)}
    </Select>
  );
}

/** The hockey season under way on a day: "2026–27" (a season starts in the summer). */
export function seasonNameFor(day: string): string {
  const y = Number(day.slice(0, 4));
  const start = Number(day.slice(5, 7)) >= 7 ? y : y - 1;
  return `${start}–${String(start + 1).slice(2)}`;
}

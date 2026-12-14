// The dates of an officials' pay report: this month, last month, the last two weeks, or dates picked.
import { PillLinks } from '@/components/ui/Tabs';
import { RANGE_KEYS, RANGE_LABEL, rangeQuery, type PayRange } from '@/lib/people/official-pay';

export function PayRangePicker({ path, range, today }: { path: string; range: PayRange; today: string }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <PillLinks items={RANGE_KEYS.filter(k => k !== 'custom').map(k => ({ href: `${path}?range=${k}`, label: RANGE_LABEL[k], active: range.key === k }))} />
      <form action={path} className="flex flex-wrap items-center gap-2">
        <input type="hidden" name="range" value="custom" />
        <label htmlFor="pay-from" className="text-sm font-medium text-slate-600">From</label>
        <input id="pay-from" type="date" name="from" defaultValue={range.from} max={today} required className="h-9 rounded-lg border border-slate-300 px-2 text-sm" />
        <label htmlFor="pay-to" className="text-sm font-medium text-slate-600">to</label>
        <input id="pay-to" type="date" name="to" defaultValue={range.to} required className="h-9 rounded-lg border border-slate-300 px-2 text-sm" />
        <button type="submit" className="text-sm font-semibold text-brand hover:underline">Show</button>
      </form>
    </div>
  );
}

/** A link to the same report somewhere else (another page of the section, the CSV). */
export const withRange = (path: string, range: PayRange) => `${path}?${rangeQuery(range)}`;

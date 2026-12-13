// Money is kept in the currency's smallest unit (cents).

export const CURRENCIES = ['cad', 'usd', 'eur', 'gbp', 'aud'] as const;

export function formatMoney(cents: number | null | undefined, currency = 'cad', opts: { free?: string; compact?: boolean } = {}): string {
  const n = Number(cents) || 0;
  if (n === 0 && opts.free) return opts.free;
  const cur = currency.toUpperCase();
  const whole = n % 100 === 0;
  try {
    return new Intl.NumberFormat(cur === 'CAD' ? 'en-CA' : 'en-US', {
      style: 'currency',
      currency: cur,
      minimumFractionDigits: opts.compact && whole ? 0 : 2,
      maximumFractionDigits: 2,
    }).format(n / 100);
  } catch {
    return `${(n / 100).toFixed(2)} ${cur}`;
  }
}

/** Typed amount ('12.99', '$12', '12,99') → cents, or null. */
export function parseMoney(input: string | number | null | undefined): number | null {
  if (input == null || input === '') return null;
  const s = String(input).replace(/[^0-9.,-]/g, '').replace(',', '.');
  const n = Number.parseFloat(s);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100);
}

/** "/month", "/year", "every 3 months" */
export function intervalLabel(interval: string | null | undefined, count = 1): string {
  if (!interval) return '';
  if (count <= 1) return `/${interval === 'year' ? 'year' : 'month'}`;
  return ` every ${count} ${interval}s`;
}
